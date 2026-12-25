import { field } from './json.ts';

// Client of the policy service, reached through the portal's relay.

export interface LabelCategory {
  tagSet: string;
  type: string;
  values: string[];
}

export interface Marking {
  text: string;
  color: string | null;
}

// What stands for a marking until the policy service has said which.
export const UNKNOWN_MARKING: Marking = { text: '…', color: null };

export interface LabelView {
  code: string;
  policy: string;
  classification: string;
  categories: LabelCategory[];
  marking: Marking;
}

const RELAY = '/api/policy';

// A policy the service declares, with its default label, under which a
// document without a base label counts, null when the policy allows no label,
// and whether it governs outside missions.
export interface DeclaredPolicy {
  name: string;
  defaultLabel: LabelView | null;
  governing: boolean;
}

// The policy named, or else the one that governs outside missions (ADR 0025).
export async function fetchPolicy(named: string | null): Promise<DeclaredPolicy> {
  const policies = await getJson(`${RELAY}/policies`);
  if (!Array.isArray(policies) || !policies.every(isDeclaredPolicy)) {
    throw new Error('Unexpected policy list');
  }
  const policy = named === null ? policies.find(({ governing }) => governing) : policies.find(({ name }) => name === named);
  if (policy === undefined) {
    throw new Error(named === null ? 'The policy service declares no policy that governs outside missions' : `The policy service declares no policy ${named}`);
  }
  return policy;
}

function isDeclaredPolicy(value: unknown): value is DeclaredPolicy {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'defaultLabel' in value &&
    (value.defaultLabel === null || isLabelView(value.defaultLabel)) &&
    'governing' in value &&
    typeof value.governing === 'boolean'
  );
}

// The label that a code designates, null when it designates no valid label,
// and whether the signed-in person's clearance allows it.
export interface LabelDecision {
  granted: boolean;
  label: LabelView | null;
}

// One decision for each code, in their order.
export async function fetchLabelDecisions(codes: readonly string[]): Promise<LabelDecision[]> {
  const body = await postJson(`${RELAY}/labels/decisions`, { codes }, 'The policy service gave no decision on labels');
  const decisions = field(body, 'decisions');
  if (!Array.isArray(decisions) || decisions.length !== codes.length) {
    throw new Error('Unexpected label decisions answer');
  }
  return decisions.map((decision: unknown) => {
    const label = field(decision, 'label');
    return { granted: field(decision, 'granted') === true, label: isLabelView(label) ? label : null };
  });
}

// What a label is chosen for, step by step: the base label of a document, the
// label of a portion, or the base label of an uploaded file, which the
// person's clearance allows (ADR 0024), instead of `current` when there is
// one, in the space of a mission that the policy service checks is open to
// the person, or outside any mission when it is null (ADR 0022).
export interface LabelQuestion {
  policy: string;
  mission: string | null;
  role: 'base' | 'portion' | 'upload';
  current: string | null;
}

export interface NamedChoices {
  classification: string | null;
  categories: { tagSet: string; values: string[] }[];
}

// Why a value is not possible beside the choices so far, `as-it-is` for one
// that the label may only hold as it is. The words are those of markings.
export type Refusal =
  | { rule: 'obsolete' | 'as-it-is' | 'no-label' }
  | { rule: 'not-at' | 'only-at'; classification: string }
  | { rule: 'not-with'; values: string[] }
  | { rule: 'at-most'; count: number };

// Why the label must hold a value: another choice requires it, or the policy
// itself when `by` is null; the label may only be raised; the mission's space
// or the person's clearance requires it; it goes with a value that the label
// may only hold as it is; or the tag set `by` names takes at least `count` of
// its values.
export type Reason = { rule: 'required' | 'kept' | 'mission' | 'clearance' | 'as-it-is'; by: string | null } | { rule: 'at-least'; by: string; count: number };

export interface ClassificationChoice {
  name: string;
  marking: string;
  refusal: Refusal | null;
}

export interface CategoryChoice {
  name: string;
  marking: string;
  chosen: boolean;
  // Why a chosen one may not be left out, null when it may.
  fixed: Reason | null;
  refusal: Refusal | null;
}

export interface TagSetChoice {
  name: string;
  // Whether choosing one of its values replaces the one chosen.
  single: boolean;
  mayBeEmpty: boolean;
  categories: CategoryChoice[];
}

// What may still be chosen beside the choices so far, and the label they form
// (ADR 0023). A value that the person may never give there is not in it.
export interface LabelStep {
  // The person's own choices that still hold, which the next step starts from.
  choices: NamedChoices;
  // The markings of those that no longer do.
  dropped: string[];
  classifications: ClassificationChoice[];
  // None before a classification is chosen.
  tagSets: TagSetChoice[];
  // What the label still has to hold: one of these values, or, for a tag
  // set's minimum, as many of them as its reason counts, those it holds
  // included; all of that tag set when it is not null.
  missing: (Reason & { tagSet: string | null; values: string[] })[];
  // The label formed, null while the choices form none, and whether the
  // person's clearance allows it.
  label: LabelView | null;
  readable: boolean;
  // Whether what would lower the current label is left out, since the person
  // may only raise it.
  raisingOnly: boolean;
}

// The step that follows the choices or, without any, the first one.
export async function fetchLabelStep({ policy, mission, role, current }: LabelQuestion, choices: NamedChoices | null): Promise<LabelStep> {
  const step = await postJson(
    `${RELAY}/policies/${encodeURIComponent(policy)}/labels/steps${placeQuery(mission)}`,
    { role, current, choices },
    'The policy service gave no label choices',
  );
  if (!isLabelStep(step)) {
    throw new Error('Unexpected label choices answer');
  }
  return step;
}

function isLabelStep(value: unknown): value is LabelStep {
  const label = field(value, 'label');
  const tagSets = field(value, 'tagSets');
  return (
    Array.isArray(field(field(value, 'choices'), 'categories')) &&
    isStringList(field(value, 'dropped')) &&
    Array.isArray(field(value, 'classifications')) &&
    Array.isArray(tagSets) &&
    tagSets.every((tagSet: unknown) => Array.isArray(field(tagSet, 'categories'))) &&
    Array.isArray(field(value, 'missing')) &&
    (label === null || isLabelView(label)) &&
    typeof field(value, 'readable') === 'boolean' &&
    typeof field(value, 'raisingOnly') === 'boolean'
  );
}

// The statement of a label assertion: a label, as text, and what names the
// syntax it is in.
export interface LabelStatement {
  format: string;
  schema: string;
  value: string;
}

// An ADatP-4774 label created now for the calling user: in clear, in XML, and
// the statement that binds it to an envelope, with the same originator and
// dates.
export interface Adatp4774Label {
  xml: string;
  statement: LabelStatement;
}

// The label of a code, for a portion of a document of a mission's space, or
// of one outside any mission when it is null: the policy service chooses the
// syntax of the statement, the one that the mission's profile names (ADR 0028).
export async function fetchAdatp4774(policy: string, code: string, mission: string | null): Promise<Adatp4774Label> {
  const url = `${RELAY}/policies/${encodeURIComponent(policy)}/labels/adatp4774${placeQuery(mission)}`;
  const body = await postJson(url, { code }, `The policy service refused label ${code}`);
  const xml = field(body, 'xml');
  const statement = labelStatementOf(field(body, 'statement'));
  if (typeof xml !== 'string' || statement === null) {
    throw new Error('Unexpected ADatP-4774 answer');
  }
  return { xml, statement };
}

// The three members of a statement, and nothing else: the label authority
// refuses to sign any other.
function labelStatementOf(statement: unknown): LabelStatement | null {
  const format = field(statement, 'format');
  const schema = field(statement, 'schema');
  const value = field(statement, 'value');
  return typeof format === 'string' && typeof schema === 'string' && typeof value === 'string' ? { format, schema, value } : null;
}

// How a request names the place of a document: the space of a mission, or
// outside any mission when it is null.
function placeQuery(mission: string | null): string {
  return mission === null ? '' : `?mission=${encodeURIComponent(mission)}`;
}

// The label that the text of an ADatP-4774 label designates, in XML or in
// JSON, under the policy it names; null when the policy service finds no
// valid label in it. The service takes a text in either syntax as `xml`.
export async function fetchLabelOfAdatp4774(text: string): Promise<LabelView | null> {
  const response = await post(`${RELAY}/labels/parse`, { xml: text });
  if (response.status === 400 || response.status === 422) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`The policy service could not read a label (${response.status})`);
  }
  const body: unknown = await response.json();
  const label: unknown = typeof body === 'object' && body !== null && 'label' in body ? body.label : null;
  if (!isLabelView(label)) {
    throw new Error('Unexpected label answer');
  }
  return label;
}

// The attribute values an envelope carries for a label, which OpenTDF grants
// to the clearances that allow it.
export async function fetchLabelAttributes(policy: string, code: string): Promise<string[]> {
  return attributeListOf(await postJson(labelAttributesUrl(policy), { code }, `The policy service gave no attributes for label ${code}`));
}

// The attribute values an envelope sealed for the label a code designates
// carries, under the policy the code names; null when the code designates no
// valid label, as a code a co-author wrote in clear may.
async function fetchAttributesOfLabelCode(code: string): Promise<string[] | null> {
  const policy = /^([^:]+):/.exec(code)?.[1];
  if (policy === undefined) {
    return null;
  }
  const response = await post(labelAttributesUrl(policy), { code });
  if (response.status === 400 || response.status === 404 || response.status === 422) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`The policy service gave no attributes for label ${code} (${response.status})`);
  }
  return attributeListOf(await response.json());
}

function labelAttributesUrl(policy: string): string {
  return `${RELAY}/policies/${encodeURIComponent(policy)}/labels/attributes`;
}

function attributeListOf(body: unknown): string[] {
  const attributes: unknown = typeof body === 'object' && body !== null && 'attributes' in body ? body.attributes : null;
  if (!Array.isArray(attributes) || !attributes.every((attribute: unknown): attribute is string => typeof attribute === 'string')) {
    throw new Error('Unexpected attributes answer');
  }
  return attributes;
}

// The policy service as the reading of portions asks it about their labels.
export interface PolicyService {
  // The label that the text of an ADatP-4774 label designates, in XML or in
  // JSON, null when it designates no valid label.
  readLabel(text: string): Promise<LabelView | null>;
  // The attribute values an envelope sealed for a label carries, null when
  // its code designates no valid label.
  attributesOf(code: string): Promise<string[] | null>;
}

export const policyService: PolicyService = {
  readLabel: fetchLabelOfAdatp4774,
  attributesOf: fetchAttributesOfLabelCode,
};

// The assertion that carries a portion's label in its envelope, but its
// binding.
export interface LabelAssertionFields {
  id: string;
  type: string;
  scope: string;
  appliesToState: string;
  statement: LabelStatement;
}

// The label authority's ES256 signature, R || S, of the binding of a label
// assertion, for the JWS signing input the SDK wrote: the policy service signs
// labels that name the calling user as originator and that their clearance
// allows.
export async function signLabelAssertion(assertion: LabelAssertionFields, signingInput: string): Promise<Uint8Array> {
  const body = await postJson(`${RELAY}/labels/assertion-signature`, { assertion, signingInput }, 'The policy service refused to sign the label');
  const signature: unknown = typeof body === 'object' && body !== null && 'signature' in body ? body.signature : null;
  const bytes = typeof signature === 'string' ? base64urlBytes(signature) : null;
  if (bytes === null) {
    throw new Error('Unexpected label signature answer');
  }
  return bytes;
}

// The public keys, as PEM, with which the panel checks the label assertions
// the policy service signs: its current signing key's first, then those of
// the previous signing certificates it keeps, of those whose certificates it
// vouches for now. Keys of another algorithm, which the panel could not check
// a binding with, are left out.
export async function fetchLabelAssertionKeys(): Promise<string[]> {
  const body = await getJson(`${RELAY}/labels/assertion-keys`);
  const keys: unknown = typeof body === 'object' && body !== null && 'keys' in body ? body.keys : null;
  // None is an answer: the policy service publishes no key whose certificate
  // status it does not know.
  if (!Array.isArray(keys)) {
    throw new Error('Unexpected label assertion keys answer');
  }
  return keys.map(es256PublicKeyOf).filter((publicKey) => publicKey !== null);
}

// The public key of an ES256 key the policy service publishes, null for
// anything else.
function es256PublicKeyOf(key: unknown): string | null {
  const publicKey: unknown = typeof key === 'object' && key !== null && 'alg' in key && key.alg === 'ES256' && 'publicKey' in key ? key.publicKey : null;
  return typeof publicKey === 'string' ? publicKey : null;
}

// The bytes of base64url text without padding, null for any other text.
export function base64urlBytes(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    return null;
  }
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(text.length / 4) * 4, '='));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export interface DocumentLabel {
  label: LabelView;
  moreRestrictivePortions: boolean;
  // Which of the portion label codes it was computed from are more
  // restrictive than the base label, each once.
  moreRestrictiveLabels: string[];
  xml: string;
}

// What a document label is computed from.
export interface DocumentLabelRequest {
  policy: string;
  baseLabelCode: string;
  portionLabelCodes: string[];
}

// The format of a document, whose parts its binding references.
export type PackageKind = 'text-document' | 'workbook';

// Document label computed from the base label and the portions' labels, with
// its ADatP-4778.2 binding part, over the parts of the document's format.
export async function fetchDocumentLabel(request: DocumentLabelRequest, packageKind: PackageKind): Promise<DocumentLabel> {
  const body = await postJson(
    `${RELAY}/policies/${encodeURIComponent(request.policy)}/document-label`,
    { base: request.baseLabelCode, portions: request.portionLabelCodes, packageKind },
    'The policy service could not compute the document label',
  );
  if (typeof body !== 'object' || body === null) {
    throw new Error('Unexpected document label answer');
  }
  // A policy service older than the panel, as during an upgrade, names no
  // label: the document label stands, and the panel looks for no copy in clear.
  const moreRestrictiveLabels = 'moreRestrictiveLabels' in body ? body.moreRestrictiveLabels : [];
  if (
    !('label' in body) ||
    !isLabelView(body.label) ||
    !('xml' in body) ||
    typeof body.xml !== 'string' ||
    !('moreRestrictivePortions' in body) ||
    typeof body.moreRestrictivePortions !== 'boolean' ||
    !isStringList(moreRestrictiveLabels)
  ) {
    throw new Error('Unexpected document label answer');
  }
  return {
    label: body.label,
    moreRestrictivePortions: body.moreRestrictivePortions,
    moreRestrictiveLabels,
    xml: body.xml,
  };
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

export interface LockHolder {
  id: string;
  name: string;
}

// A held lock comes with its lease and the last portion version a released
// lock reported; a taken one with its holder, unknown when the lock lapsed.
export type LockOutcome =
  | { status: 'held'; leaseMs: number; version: number | null }
  | { status: 'taken'; holder: LockHolder | null }
  | { status: 'refused' };

// Takes the lock of a portion for the signed-in person or, with `renewal`,
// renews the one they still hold. The policy service gives it only when their
// clearance allows the portion's label.
export async function takePortionLock(documentId: string, portionId: string, labelCode: string, renewal: boolean): Promise<LockOutcome> {
  const response = await post(lockUrl(documentId, portionId), { code: labelCode, renewal });
  const body: unknown = response.status === 200 || response.status === 409 ? await response.json() : null;
  if (response.status === 200 && typeof body === 'object' && body !== null && 'leaseMs' in body && typeof body.leaseMs === 'number') {
    const version = 'version' in body && typeof body.version === 'number' ? body.version : null;
    return { status: 'held', leaseMs: body.leaseMs, version };
  }
  if (response.status === 409 && typeof body === 'object' && body !== null && 'holder' in body && (body.holder === null || isLockHolder(body.holder))) {
    return { status: 'taken', holder: body.holder };
  }
  if (response.status === 403) {
    return { status: 'refused' };
  }
  throw new Error(`Taking the portion lock answered ${response.status}`);
}

// Releases a lock; after a change, with the version the change wrote.
export async function releasePortionLock(documentId: string, portionId: string, version: number | null): Promise<void> {
  const response = await post(`${lockUrl(documentId, portionId)}/release`, version === null ? {} : { version });
  if (!response.ok && response.status !== 409) {
    throw new Error(`Releasing the portion lock answered ${response.status}`);
  }
}

// Releases a lock as the panel goes away, when an ordinary request could be
// cut short.
export function releasePortionLockOnLeave(documentId: string, portionId: string): void {
  navigator.sendBeacon(`${lockUrl(documentId, portionId)}/release`, new Blob(['{}'], { type: 'application/json' }));
}

// Who holds each locked portion of a document, by portion id, and the labels
// among those asked that the signed-in person may read now, as the policy
// service decides from their clearance in the clearance directory.
export interface PortionLocksAnswer {
  locks: ReadonlyMap<string, LockHolder>;
  readable: ReadonlySet<string>;
}

export async function fetchPortionLocks(documentId: string, labelCodes: string[]): Promise<PortionLocksAnswer> {
  const query = new URLSearchParams(labelCodes.map((code): [string, string] => ['label', code])).toString();
  const body = await getJson(`${RELAY}/documents/${encodeURIComponent(documentId)}/locks${query === '' ? '' : `?${query}`}`);
  const entries: unknown = typeof body === 'object' && body !== null && 'locks' in body ? body.locks : null;
  const readable: unknown = typeof body === 'object' && body !== null && 'readable' in body ? body.readable : null;
  if (!Array.isArray(entries) || !Array.isArray(readable)) {
    throw new Error('Unexpected lock list');
  }
  const locks = new Map<string, LockHolder>();
  for (const entry of entries) {
    if (typeof entry === 'object' && entry !== null && 'portion' in entry && typeof entry.portion === 'string' && 'holder' in entry && isLockHolder(entry.holder)) {
      locks.set(entry.portion, entry.holder);
    }
  }
  return { locks, readable: new Set(readable.filter((code: unknown): code is string => typeof code === 'string')) };
}

function lockUrl(documentId: string, portionId: string): string {
  return `${RELAY}/documents/${encodeURIComponent(documentId)}/portions/${encodeURIComponent(portionId)}/lock`;
}

function isLockHolder(value: unknown): value is LockHolder {
  return typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string' && 'name' in value && typeof value.name === 'string';
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return response.json();
}

async function post(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// A refused call fails with the given message and the answer's status.
async function postJson(url: string, body: unknown, refusal: string): Promise<unknown> {
  const response = await post(url, body);
  if (!response.ok) {
    throw new Error(`${refusal} (${response.status})`);
  }
  return response.json();
}

export function isLabelView(value: unknown): value is LabelView {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>; // SAFETY: object checked above
  const marking = candidate.marking;
  return (
    typeof candidate.code === 'string' &&
    typeof candidate.policy === 'string' &&
    typeof candidate.classification === 'string' &&
    Array.isArray(candidate.categories) &&
    typeof marking === 'object' &&
    marking !== null &&
    'text' in marking &&
    typeof marking.text === 'string'
  );
}
