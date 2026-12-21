import multipart from '@fastify/multipart';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { requireSession } from './auth/routes.ts';
import type { UserIdentity } from './auth/sessions.ts';
import type { BindingSignatures } from './binding-signature.ts';
import { markingOfLabel } from './document-access.ts';
import { FORMAT_NAMES, nameInFormat, newDocumentId, splitFileName, storeNewDocument } from './documents.ts';
import { isLowering, type LabelJournal } from './label-journal.ts';
import { missionOpenTo, type OpenMission } from './mission-spaces.ts';
import { renderMessagePage, type UploadLabel } from './pages.ts';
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
// under the base label rule; one they must choose when it carries none. The
// policy service reads that label, refuses what cannot become a document,
// writes the platform's parts into it and signs its binding, as at a save;
// the portal stores the result as a new document of the format its main part
// gives, named after the uploaded file, and logs it. Only this route, and
// the import of mission profiles, read multipart bodies.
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

    scope.post('/documents/upload', async (request, reply) => {
      const { user } = requireSession(request);
      let base = '';
      let sealedCopyLabel: string | null = null;
      let missionId: string | null = null;
      let upload: { fileName: string; content: Buffer } | null = null;
      try {
        for await (const part of request.parts()) {
          if (part.type === 'field' && part.fieldname === 'base' && typeof part.value === 'string') {
            base = part.value;
          } else if (part.type === 'field' && part.fieldname === 'sealedCopyLabel' && typeof part.value === 'string') {
            sealedCopyLabel = part.value;
          } else if (part.type === 'field' && part.fieldname === 'mission' && typeof part.value === 'string') {
            missionId = part.value;
          } else if (part.type === 'file' && part.fieldname === 'file') {
            upload = { fileName: part.filename, content: await part.toBuffer() };
          } else if (part.type === 'file') {
            part.file.resume();
          }
        }
      } catch (error: unknown) {
        if (error instanceof scope.multipartErrors.RequestFileTooLargeError) {
          return refuse(reply, 413, `The file is larger than ${UPLOAD_LIMIT_MEGABYTES} MB.`);
        }
        throw error;
      }
      if (upload === null || upload.content.length === 0) {
        return refuse(reply, 400, `Choose a ${FORMAT_NAMES} file.`);
      }
      // Into a mission's space, which must be open to the person.
      const mission = missionId === null ? null : await missionOpenTo(options.policyService, user, request.log, missionId);
      if (mission === undefined) {
        return refuse(reply, 503, 'The policy service cannot tell which missions are open to you. Try again later.');
      }
      if (missionId !== null && mission === null) {
        return refuse(reply, 403, `The mission ${missionId} is not open to you.`);
      }
      // The name only says how to send the file: its main part decides.
      const namedFormat = splitFileName(upload.fileName).format ?? 'docx';
      const reading = await options.signatures.readUpload(upload.content, namedFormat, mission?.id ?? null);
      if (!reading.ok) {
        return refuse(reply, reading.status, reading.message);
      }
      // A sealed copy bound a document label to the file inside it: the file
      // must carry that label, whole, which a copy of a stored document does,
      // or it is not what the copy sealed.
      if (sealedCopyLabel !== null && reading.value.documentLabel !== sealedCopyLabel) {
        return refuse(reply, 422, 'The file inside the sealed copy does not carry the document label bound to the copy.');
      }
      const carried = reading.value.label;
      // The form's first option, empty, keeps the label the file carries.
      const kept = base === '' ? (carried?.code ?? null) : base;
      if (kept === null) {
        return refuse(reply, 400, 'The file carries no label: choose its base label.');
      }
      const offered = await labelsForUpload(options.policyService, user, request.log, carried?.code ?? null, mission);
      if (offered === null) {
        return refuse(reply, 503, 'The policy service cannot tell which labels your clearance allows. Try again later.');
      }
      const lowering = carried === null ? false : await isLowering(options.policyService, carried.code, kept, request.log);
      if (!offered.some((label) => label.code === kept)) {
        if (kept === carried?.code) {
          return refuse(reply, 403, "The file's label is beyond your clearance.");
        }
        return refuse(
          reply,
          403,
          lowering === true ? "Only an administrator whose clearance allows the file's label may lower it." : 'The base label is not among those your clearance allows.',
        );
      }
      const prepared = await options.signatures.preparedUpload(upload.content, namedFormat, kept);
      if (!prepared.ok) {
        return refuse(reply, prepared.status, prepared.message);
      }
      // The document is named after the file, with its format's extension.
      const name = nameInFormat(upload.fileName, prepared.value.format);
      const documentId = newDocumentId(name);
      const signed = await options.signatures.signedUpload(prepared.value, documentId, mission?.id ?? null);
      if (signed === null) {
        return refuse(reply, 503, 'The policy service could not sign the document. Try again later.');
      }
      if ('refused' in signed) {
        return refuse(reply, 422, `${signed.refused}.`);
      }
      await storeNewDocument(options.documentsDirectory, documentId, signed.content, prepared.value.format, name, signed.signatureValue, mission?.id ?? null);
      options.labelJournal.recordUpload(
        { documentId, base: kept, read: carried, signature: reading.value.signature, mission: mission?.id ?? null },
        lowering,
        user,
        sealedCopyLabel,
      );
      // The editor's page tells the uploader that another tool's signature
      // could not be validated, rather than nothing, as for one that does not
      // match.
      const notice = reading.value.signature === 'signed-by-another-tool' ? '?notice=signed-by-another-tool' : '';
      return reply.redirect(`/documents/${documentId}/edit${notice}`, 303);
    });
  });
}

// The labels a person may give an uploaded file, as the panel offers them for
// a portion: those their clearance allows, and, instead of a label the file
// carries, none lower unless they are an administrator whose clearance
// allows it; under the first policy outside any mission, and those of the
// space under the policy that governs its mission. Null when the policy
// service cannot tell.
export async function labelsForUpload(
  policyService: PolicyService,
  user: UserIdentity,
  log: FastifyBaseLogger,
  carried: string | null = null,
  mission: OpenMission | null = null,
): Promise<UploadLabel[] | null> {
  try {
    const name = mission?.policy ?? (await firstPolicyName(policyService));
    const policy = `/policies/${encodeURIComponent(name)}`;
    const place = mission === null ? [] : [`mission=${encodeURIComponent(mission.id)}`];
    const route = carried === null ? 'labels/allowed' : 'labels/portion-choices';
    const query = [...(carried === null ? [] : [`current=${encodeURIComponent(carried)}`]), ...place];
    const search = query.length === 0 ? '' : `?${query.join('&')}`;
    const labels = uploadLabelsOf(await policyService.json(`${policy}/${route}${search}`, { user, timeoutMs: POLICY_TIMEOUT_MS }));
    if (mission === null) {
      return labels;
    }
    // A portion of a space may take the national context, but a base label
    // holds the mission's context value (ADR 0022): of those labels, the
    // space keeps the base labels it offers.
    const bases = uploadLabelsOf(await policyService.json(`${policy}/labels/base-choices?${place.join('&')}`, { user, timeoutMs: POLICY_TIMEOUT_MS }));
    return labels.filter((label) => bases.some((base) => base.code === label.code));
  } catch (error: unknown) {
    log.error({ err: error }, 'The labels allowed for an upload could not be read');
    return null;
  }
}

function uploadLabelsOf(labels: unknown): UploadLabel[] {
  if (!Array.isArray(labels)) {
    throw new Error('Unexpected label list');
  }
  return labels.flatMap((label: unknown) => {
    const code: unknown = typeof label === 'object' && label !== null && 'code' in label ? label.code : null;
    const marking = markingOfLabel(label);
    return typeof code === 'string' && marking !== null ? [{ code, marking }] : [];
  });
}

async function firstPolicyName(policyService: PolicyService): Promise<string> {
  const policies = await policyService.json('/policies', { timeoutMs: POLICY_TIMEOUT_MS });
  const first: unknown = Array.isArray(policies) ? policies[0] : null;
  const name: unknown = typeof first === 'object' && first !== null && 'name' in first ? first.name : null;
  if (typeof name !== 'string') {
    throw new Error('The policy service declares no policy');
  }
  return name;
}

function refuse(reply: FastifyReply, status: number, message: string): FastifyReply {
  return reply.code(status).type('text/html; charset=utf-8').send(renderMessagePage('Upload refused', message));
}
