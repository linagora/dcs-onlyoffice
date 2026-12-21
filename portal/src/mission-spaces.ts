import type { FastifyBaseLogger } from 'fastify';
import type { UserIdentity } from './auth/sessions.ts';
import type { BindingSignatures } from './binding-signature.ts';
import { fileNameOf, newDocumentId, readTemplate, type StoredDocument, storeNewDocument } from './documents.ts';
import type { LabelJournal } from './label-journal.ts';
import type { MissionSpace, UploadLabel } from './pages.ts';
import type { PolicyService } from './policy-service.ts';

// A mission's space (ADR 0022): each open mission whose context value a
// person's clearance holds is a space of the portal for them, where they
// create and upload the mission's documents. A document belongs to a
// mission through the `mission` field of its metadata, which the portal
// passes to the panel, and to the policy service at each upload and save,
// so that its labels stay within the mission's terms.

const MISSIONS_TIMEOUT_MS = 10_000;
const CHOICES_TIMEOUT_MS = 30_000;

// An open mission whose context value a person's clearance holds, as the
// policy service gives it, with the policy that governs it.
export interface OpenMission {
  id: string;
  name: string;
  policy: string;
}

// The open missions of a person; null when the policy service cannot tell.
export async function openMissionsOf(policyService: PolicyService, user: UserIdentity, log: FastifyBaseLogger): Promise<OpenMission[] | null> {
  try {
    const answer = await policyService.json('/missions', { user, timeoutMs: MISSIONS_TIMEOUT_MS });
    const missions: unknown = typeof answer === 'object' && answer !== null && 'missions' in answer ? answer.missions : null;
    if (!Array.isArray(missions)) {
      throw new Error('Unexpected list of missions');
    }
    // SAFETY: Array.isArray found an array; its elements are read as unknown.
    return (missions as unknown[]).map((mission) => {
      const read = openMissionOf(mission);
      if (read === null) {
        throw new Error('Unexpected mission');
      }
      return read;
    });
  } catch (error: unknown) {
    log.error({ err: error }, 'The open missions could not be read');
    return null;
  }
}

function openMissionOf(value: unknown): OpenMission | null {
  if (typeof value !== 'object' || value === null || !('id' in value) || !('name' in value) || !('policy' in value)) {
    return null;
  }
  const { id, name, policy } = value;
  return typeof id === 'string' && typeof name === 'string' && typeof policy === 'string' ? { id, name, policy } : null;
}

// The open mission of that identifier among a person's, null when it is not
// open to them; not ok when the policy service cannot tell.
export async function missionOpenTo(
  policyService: PolicyService,
  user: UserIdentity,
  log: FastifyBaseLogger,
  id: string,
): Promise<{ ok: true; mission: OpenMission | null } | { ok: false }> {
  const missions = await openMissionsOf(policyService, user, log);
  return missions === null ? { ok: false } : { ok: true, mission: missions.find((mission) => mission.id === id) ?? null };
}

// The spaces of a person's open missions, each with the labels its upload
// form offers; null when the policy service cannot tell which missions are
// open to them.
export async function missionSpacesOf(
  missions: readonly OpenMission[] | null,
  uploadLabelsOf: (mission: OpenMission) => Promise<UploadLabel[] | null>,
): Promise<MissionSpace[] | null> {
  return missions === null
    ? null
    : await Promise.all(missions.map(async (mission) => ({ id: mission.id, name: mission.name, uploadLabels: await uploadLabelsOf(mission) })));
}

// The codes of the base labels that a mission's space offers the person, the
// least restrictive first.
export async function spaceBaseCodesOf(policyService: PolicyService, mission: OpenMission, user: UserIdentity): Promise<string[]> {
  const labels = await policyService.json(`/policies/${encodeURIComponent(mission.policy)}/labels/base-choices?mission=${encodeURIComponent(mission.id)}`, {
    user,
    timeoutMs: CHOICES_TIMEOUT_MS,
  });
  if (!Array.isArray(labels)) {
    throw new Error('Unexpected label list');
  }
  // SAFETY: Array.isArray found an array; its elements are read as unknown.
  return (labels as unknown[]).map(codeOfLabel);
}

function codeOfLabel(label: unknown): string {
  const code: unknown = typeof label === 'object' && label !== null && 'code' in label ? label.code : null;
  if (typeof code !== 'string') {
    throw new Error('Unexpected label');
  }
  return code;
}

export interface SpaceCreation {
  policyService: PolicyService;
  signatures: BindingSignatures;
  labelJournal: LabelJournal;
  documentsDirectory: string;
  templatesDirectory: string;
}

// Creates a document from a template in a mission's space: the template's
// file gets, as an upload does, the least restrictive base label that the
// space offers, which the author raises in the panel, and is signed for the
// space and stored with its mission. Null for an unknown template; a
// message, with its status, when the document cannot be created.
export async function createDocumentInSpace(
  options: SpaceCreation,
  templateId: string,
  mission: OpenMission,
  user: UserIdentity,
  log: FastifyBaseLogger,
): Promise<{ ok: true; document: StoredDocument } | { ok: false; status: number; message: string } | null> {
  const template = await readTemplate(options.templatesDirectory, templateId);
  if (template === null) {
    return null;
  }
  const base = await leastRestrictiveBaseOf(options.policyService, mission, user, log);
  if (base === null) {
    return { ok: false, status: 503, message: 'The policy service cannot tell which labels the space offers. Try again later.' };
  }
  const prepared = await options.signatures.preparedUpload(template.content, template.format, base);
  if (!prepared.ok) {
    return { ok: false, status: prepared.status, message: prepared.message };
  }
  const documentId = newDocumentId(templateId);
  const signed = await options.signatures.signedUpload(prepared.value, documentId, mission.id);
  if (signed === null) {
    return { ok: false, status: 503, message: 'The policy service could not sign the document. Try again later.' };
  }
  if ('refused' in signed) {
    return { ok: false, status: 422, message: `${signed.refused}.` };
  }
  const document = await storeNewDocument(
    options.documentsDirectory,
    documentId,
    signed.content,
    prepared.value.format,
    fileNameOf(documentId, prepared.value.format),
    signed.signatureValue,
    mission.id,
  );
  options.labelJournal.recordCreationInSpace({ documentId, template: templateId, base, mission: mission.id }, user);
  return { ok: true, document };
}

// The least restrictive of the base labels that the space offers, which the
// policy service finds whatever the number of its policy's categories: a base
// label chosen step by step starts from it (ADR 0023). Null when the service
// cannot tell, or the space offers none.
async function leastRestrictiveBaseOf(policyService: PolicyService, mission: OpenMission, user: UserIdentity, log: FastifyBaseLogger): Promise<string | null> {
  try {
    const step = await policyService.json(`/policies/${encodeURIComponent(mission.policy)}/labels/steps?mission=${encodeURIComponent(mission.id)}`, {
      method: 'POST',
      body: { role: 'base', current: null, choices: null },
      user,
      timeoutMs: CHOICES_TIMEOUT_MS,
    });
    const label: unknown = typeof step === 'object' && step !== null && 'label' in step ? step.label : null;
    if (label === null) {
      throw new Error('The space offers no base label');
    }
    return codeOfLabel(label);
  } catch (error: unknown) {
    log.error({ err: error, mission: mission.id }, 'The base labels of a mission space could not be read');
    return null;
  }
}
