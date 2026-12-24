import multipart from '@fastify/multipart';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireSession } from './auth/routes.ts';
import type { UserIdentity } from './auth/sessions.ts';
import type { BindingSignatures, UploadReading } from './binding-signature.ts';
import { markingOfLabel } from './document-access.ts';
import { policyOfCode } from './document-labels.ts';
import { type DocumentFormat, FORMAT_NAMES, nameInFormat, newDocumentId, splitFileName, storeNewDocument } from './documents.ts';
import { isLowering, type LabelJournal } from './label-journal.ts';
import { missionOpenTo, type OpenMission } from './mission-spaces.ts';
import { renderMessagePage } from './pages.ts';
import type { PolicyService } from './policy-service.ts';

// The largest file an upload takes.
export const UPLOAD_LIMIT_MEGABYTES = 20;
const POLICY_TIMEOUT_MS = 30_000;

export interface UploadOptions {
  policyService: PolicyService;
  documentsDirectory: string;
  signatures: BindingSignatures;
  labelJournal: LabelJournal;
}

// A person brings a DOCX or an XLSX into the portal (an upload). Its base
// label is the label the file carries, unless the person chooses another
// under the base label rule; one they must choose when it carries none,
// which counts as the default label outside any mission. The upload form
// has the policy service read that label as soon as the file is chosen, and
// builds another step by step (ADR 0024); at the upload, the policy service
// reads it again, refuses what cannot become a document, writes the
// platform's parts into it and signs its binding, as at a save; the portal
// stores the result as a new document of the format its main part gives,
// named after the uploaded file, and logs it. Only these routes, and the
// import of mission profiles, read multipart bodies.
//
// A file may come in a sealed copy, which the person's browser opened for
// them: it asked the KAS for the key, so the portal never sees a copy, nor a
// key, and the form sends the file inside, as any upload, with the document
// label bound to the copy. The browser checked that label (the label
// authority's signature, the attribute values the KAS decided on); the portal
// only requires that the file carries that very document label in its own
// binding, read as any upload's, and takes the form's word that a copy had
// it. The file is then stored as any other, and the journal says that it came
// in a sealed copy.
export function registerUploads(app: FastifyInstance, options: UploadOptions): void {
  app.register(async (scope) => {
    await scope.register(multipart, { limits: { fileSize: UPLOAD_LIMIT_MEGABYTES * 1024 * 1024, files: 1 } });

    // The label the chosen file carries, with its marking, null for none, and
    // the policy whose labels the form builds another from; or why the file
    // cannot be uploaded there. Nothing is kept.
    scope.post('/documents/upload/label', async (request, reply) => {
      const received = await receivedUpload(request, options, scope.multipartErrors.RequestFileTooLargeError);
      if (!received.ok) {
        return reply.code(received.status).send({ error: received.message });
      }
      const { user, read } = received.value;
      const { reading, place } = read;
      if (reading.label === null) {
        return { policy: place.policy, label: null };
      }
      const decided = await decidedLabelOf(options.policyService, user, request.log, reading.label.code);
      if (decided === null) {
        return reply.code(503).send({ error: 'The policy service cannot tell which labels your clearance allows. Try again later.' });
      }
      if (!decided.granted) {
        return reply.code(403).send({ error: "The file's label is beyond your clearance." });
      }
      return { policy: place.policy, label: decided.label };
    });

    scope.post('/documents/upload', async (request, reply) => {
      const received = await receivedUpload(request, options, scope.multipartErrors.RequestFileTooLargeError);
      if (!received.ok) {
        return refuse(reply, received.status, received.message);
      }
      const { user, sent, read } = received.value;
      const { file, base, sealedCopyLabel } = sent;
      const { reading, place, namedFormat } = read;
      const missionId = place.mission?.id ?? null;
      const carried = reading.label;
      // An empty base label keeps the label the file carries.
      const kept = base === '' ? (carried?.code ?? null) : base;
      if (kept === null) {
        return refuse(reply, 400, 'The file carries no label: choose its base label.');
      }
      const offered = await isOfferedForUpload(options.policyService, user, request.log, place, carried?.code ?? null, kept);
      if (offered === null) {
        return refuse(reply, 503, 'The policy service cannot tell which labels your clearance allows. Try again later.');
      }
      const lowering = await uploadLowering(options.policyService, place, carried?.code ?? null, kept, request.log);
      if (!offered) {
        return refuse(reply, 403, refusalOf({ keepsCarried: kept === carried?.code, carriesNone: carried === null, lowering }));
      }
      const prepared = await options.signatures.preparedUpload(file.content, namedFormat, kept);
      if (!prepared.ok) {
        return refuse(reply, prepared.status, prepared.message);
      }
      // The document is named after the file, with its format's extension.
      const name = nameInFormat(file.fileName, prepared.value.format);
      const documentId = newDocumentId(name);
      const signed = await options.signatures.signedUpload(prepared.value, documentId, missionId);
      if (signed === null) {
        return refuse(reply, 503, 'The policy service could not sign the document. Try again later.');
      }
      if ('refused' in signed) {
        return refuse(reply, 422, `${signed.refused}.`);
      }
      await storeNewDocument(options.documentsDirectory, documentId, signed.content, prepared.value.format, name, signed.signatureValue, missionId);
      // A file whose labels have no equivalent under the policy that governs
      // its place is uploaded all the same, without alternative labels there,
      // and its entry says why (ADR 0026).
      const alternative = signed.alternatives.find(({ kind }) => kind === 'governing') ?? null;
      options.labelJournal.recordUpload({ documentId, base: kept, read: carried, signature: reading.signature, mission: missionId, alternative }, lowering, user, sealedCopyLabel);
      // The editor's page tells the uploader that another tool's signature
      // could not be validated, rather than nothing, as for one that does not
      // match.
      const notice = reading.signature === 'signed-by-another-tool' ? '?notice=signed-by-another-tool' : '';
      return reply.redirect(`/documents/${documentId}/edit${notice}`, 303);
    });
  });
}

// What an upload's form sends: the file, its base label, empty to keep the
// label the file carries, the mission whose space it goes into, null outside
// any mission, and the document label bound to the sealed copy it came in,
// null for a file uploaded itself.
interface SentUpload {
  file: { fileName: string; content: Buffer };
  base: string;
  missionId: string | null;
  sealedCopyLabel: string | null;
}

// Why an upload stops, with the status of its answer.
interface UploadStop {
  ok: false;
  status: number;
  message: string;
}

async function readSentUpload(request: FastifyRequest, tooLarge: new (...args: never[]) => Error): Promise<{ ok: true; value: SentUpload } | UploadStop> {
  let base = '';
  let sealedCopyLabel: string | null = null;
  let missionId: string | null = null;
  let file: SentUpload['file'] | null = null;
  try {
    for await (const part of request.parts()) {
      if (part.type === 'field' && part.fieldname === 'base' && typeof part.value === 'string') {
        base = part.value;
      } else if (part.type === 'field' && part.fieldname === 'sealedCopyLabel' && typeof part.value === 'string') {
        sealedCopyLabel = part.value;
      } else if (part.type === 'field' && part.fieldname === 'mission' && typeof part.value === 'string') {
        missionId = part.value;
      } else if (part.type === 'file' && part.fieldname === 'file') {
        file = { fileName: part.filename, content: await part.toBuffer() };
      } else if (part.type === 'file') {
        part.file.resume();
      }
    }
  } catch (error: unknown) {
    if (error instanceof tooLarge) {
      return { ok: false, status: 413, message: `The file is larger than ${UPLOAD_LIMIT_MEGABYTES} MB.` };
    }
    throw error;
  }
  if (file === null || file.content.length === 0) {
    return { ok: false, status: 400, message: `Choose a ${FORMAT_NAMES} file.` };
  }
  return { ok: true, value: { file, base, missionId, sealedCopyLabel } };
}

// Where an upload goes: the space of an open mission, which its policy
// governs, or outside any mission, under the policy of the label the file
// carries, or else the policy that governs outside missions, as in the panel
// (ADR 0025).
interface UploadPlace {
  mission: OpenMission | null;
  policy: string;
}

// The uploaded file as the policy service reads it, where it goes, and the
// format its name gives.
interface ReadUpload {
  reading: UploadReading;
  place: UploadPlace;
  namedFormat: DocumentFormat;
}

// Reads the label an uploaded file carries, into the mission's space that
// must be open to the person, or outside any mission; a file that came in a
// sealed copy must carry the document label bound to the copy.
async function readUploadedFile(options: UploadOptions, user: UserIdentity, log: FastifyBaseLogger, sent: SentUpload): Promise<{ ok: true; value: ReadUpload } | UploadStop> {
  let mission: OpenMission | null = null;
  if (sent.missionId !== null) {
    const open = await missionOpenTo(options.policyService, user, log, sent.missionId);
    if (!open.ok) {
      return { ok: false, status: 503, message: 'The policy service cannot tell which missions are open to you. Try again later.' };
    }
    if (open.mission === null) {
      return { ok: false, status: 403, message: `The mission ${sent.missionId} is not open to you.` };
    }
    mission = open.mission;
  }
  // The name only says how to send the file: its main part decides.
  const namedFormat = splitFileName(sent.file.fileName).format ?? 'docx';
  const reading = await options.signatures.readUpload(sent.file.content, namedFormat, sent.missionId);
  if (!reading.ok) {
    return reading;
  }
  // The policy service reads no label of a policy it does not load.
  const policy = mission?.policy ?? policyOfCode(reading.value.label?.code ?? null) ?? (await governingPolicyName(options.policyService, log));
  if (policy === null) {
    return { ok: false, status: 503, message: 'The policy service cannot tell which policy applies. Try again later.' };
  }
  // A sealed copy bound a document label to the file inside it: the file
  // must carry that label, whole, which a copy of a stored document does,
  // or it is not what the copy sealed.
  if (sent.sealedCopyLabel !== null && reading.value.documentLabel !== sent.sealedCopyLabel) {
    return { ok: false, status: 422, message: 'The file inside the sealed copy does not carry the document label bound to the copy.' };
  }
  return { ok: true, value: { reading: reading.value, place: { mission, policy }, namedFormat } };
}

// What an upload's form sent, from whom, and the file as the policy service
// reads it where it goes; or why the upload stops there.
async function receivedUpload(
  request: FastifyRequest,
  options: UploadOptions,
  tooLarge: new (...args: never[]) => Error,
): Promise<{ ok: true; value: { user: UserIdentity; sent: SentUpload; read: ReadUpload } } | UploadStop> {
  const { user } = requireSession(request);
  const sent = await readSentUpload(request, tooLarge);
  if (!sent.ok) {
    return sent;
  }
  const read = await readUploadedFile(options, user, request.log, sent.value);
  if (!read.ok) {
    return read;
  }
  return { ok: true, value: { user, sent: sent.value, read: read.value } };
}

// Whether the base label of an upload lowers the label the file carries, or
// the default label, under which a file that carries none counts outside any
// mission; a mission's space has no default label. Null when the policy
// service cannot tell.
async function uploadLowering(policyService: PolicyService, place: UploadPlace, carried: string | null, base: string, log: FastifyBaseLogger): Promise<boolean | null> {
  if (carried === null && place.mission !== null) {
    return false;
  }
  return isLowering(policyService, carried, base, log);
}

// Why the base label of an upload is refused: the label the file carries,
// kept, that the person's clearance does not allow; a lower one, of the file
// or of the default label for a file that carries none, which only an
// administrator whose clearance allows it may give; or another that the
// clearance does not allow.
function refusalOf({ keepsCarried, carriesNone, lowering }: { keepsCarried: boolean; carriesNone: boolean; lowering: boolean | null }): string {
  if (keepsCarried) {
    return "The file's label is beyond your clearance.";
  }
  if (lowering === true) {
    return carriesNone ? 'Only an administrator whose clearance allows the default label may give a lower one.' : "Only an administrator whose clearance allows the file's label may lower it.";
  }
  return 'The base label is not among those your clearance allows.';
}

// Whether the person may give an uploaded file that base label instead of the
// label it carries, null for none, as the policy service checks a complete
// label (ADR 0024); false for a label that its policy does not have. Null
// when the policy service cannot tell.
async function isOfferedForUpload(
  policyService: PolicyService,
  user: UserIdentity,
  log: FastifyBaseLogger,
  { mission, policy }: UploadPlace,
  carried: string | null,
  base: string,
): Promise<boolean | null> {
  try {
    const search = mission === null ? '' : `?mission=${encodeURIComponent(mission.id)}`;
    const response = await policyService.call(`/policies/${encodeURIComponent(policy)}/labels/offered${search}`, {
      method: 'POST',
      body: { role: 'upload', current: carried, codes: [base] },
      user,
      timeoutMs: POLICY_TIMEOUT_MS,
    });
    if (response.status === 422) {
      return false;
    }
    if (!response.ok) {
      throw new Error(`The policy service answered ${response.status}`);
    }
    const body: unknown = await response.json();
    const offered: unknown = typeof body === 'object' && body !== null && 'offered' in body ? body.offered : null;
    const [decision]: unknown[] = Array.isArray(offered) ? offered : [];
    if (typeof decision !== 'boolean') {
      throw new Error('Unexpected answer on the labels offered');
    }
    return decision;
  } catch (error: unknown) {
    log.error({ err: error }, 'Whether the base label of an upload is offered could not be told');
    return null;
  }
}

// The label a code designates, as the policy service shows it, and whether
// the person's clearance allows it; null when the policy service cannot
// tell.
async function decidedLabelOf(
  policyService: PolicyService,
  user: UserIdentity,
  log: FastifyBaseLogger,
  code: string,
): Promise<{ granted: boolean; label: Record<string, unknown> } | null> {
  try {
    const body = await policyService.json('/labels/decisions', { method: 'POST', body: { codes: [code] }, user, timeoutMs: POLICY_TIMEOUT_MS });
    const decisions: unknown = typeof body === 'object' && body !== null && 'decisions' in body ? body.decisions : null;
    const [decision]: unknown[] = Array.isArray(decisions) ? decisions : [];
    const granted: unknown = typeof decision === 'object' && decision !== null && 'granted' in decision ? decision.granted : null;
    const label: unknown = typeof decision === 'object' && decision !== null && 'label' in decision ? decision.label : null;
    if (typeof granted !== 'boolean' || typeof label !== 'object' || label === null || markingOfLabel(label) === null) {
      throw new Error('Unexpected label decision');
    }
    // SAFETY: an object, as the policy service shows a label, with its marking.
    return { granted, label: label as Record<string, unknown> };
  } catch (error: unknown) {
    log.error({ err: error }, 'The label an uploaded file carries could not be decided');
    return null;
  }
}

// The policy that the policy service says governs outside missions, null
// when it cannot tell.
async function governingPolicyName(policyService: PolicyService, log: FastifyBaseLogger): Promise<string | null> {
  try {
    const policies = await policyService.json('/policies', { timeoutMs: POLICY_TIMEOUT_MS });
    const governing: unknown = Array.isArray(policies)
      ? policies.find((policy: unknown) => typeof policy === 'object' && policy !== null && 'governing' in policy && policy.governing === true)
      : null;
    const name: unknown = typeof governing === 'object' && governing !== null && 'name' in governing ? governing.name : null;
    if (typeof name !== 'string') {
      throw new Error('The policy service declares no policy that governs outside missions');
    }
    return name;
  } catch (error: unknown) {
    log.error({ err: error }, 'The policy of an upload outside any mission could not be read');
    return null;
  }
}

function refuse(reply: FastifyReply, status: number, message: string): FastifyReply {
  return reply.code(status).type('text/html; charset=utf-8').send(renderMessagePage('Upload refused', message));
}
