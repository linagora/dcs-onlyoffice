import { X509Certificate } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { carriedCertificatesOf } from '../binding-signature.ts';
import { LABEL_SYNTAXES, type LabelSyntax } from '../bound-labels.ts';
import { type CertificateStatuses, distinguishedName } from '../certification-paths.ts';
import { FetchedStatuses } from '../fetched-statuses.ts';
import type { DesignatedLabel } from '../label-codec.ts';
import { certificatesIn, expectedPemBlocks, pemBlocks } from '../pem.ts';
import { readRevocationList, revocationListsFrom } from '../revocation-lists.ts';
import { sameName } from '../spif/lookup.ts';
import type { SecurityPolicy } from '../spif/model.ts';
import { type PolicyAuthorityTrust, spifSignatureProblem } from '../spif/signature.ts';
import { childrenNamed } from '../xml.ts';
import { PROFILE_NAMESPACE } from './assemble.ts';
import { checkedPolicies, designationsOf, type GoverningPolicy, missionTermsOf, profileLabelOf } from './designated-policies.ts';
import { profileDocument } from './document.ts';
import { ProfileError } from './errors.ts';
import { type Field, profileFields } from './listing.ts';
import type { MissionState } from './settings.ts';
import { type ProfileRole, ROLE_SIGNATURES } from './signatures.ts';
import { carriedAuthorities, type ProfileVerification, profileVerification } from './verification.ts';

// The mission profiles that the service imports: it verifies both
// signatures of each from the anchors of its role, refuses a version that is
// not newer than the newest it holds for the mission, keeps every version,
// and knows the profile in force of each mission, the newest, once its
// signatures verify again when the service starts (ADR 0018).

// A version of a mission's profile, as the service keeps it.
export interface MissionProfileRecord {
  mission: string;
  version: number;
  profile: string;
  importedAt: Date;
  importedBy: string | null;
}

// Where the service keeps every version imported.
export interface MissionProfileStore {
  prepare(): Promise<void>;
  // False when the store holds that version of the mission already.
  add(record: MissionProfileRecord): Promise<boolean>;
  list(): Promise<MissionProfileRecord[]>;
  close(): Promise<void>;
}

// The certificates of the trust anchors of each role and the revocation
// lists given, as PEM, one after the other. A revocation list counts for a
// profile when an anchor signed it, or an authority whose certificate one of
// the profile's signatures carries. A list is trusted up to its next update,
// and up to `statusMaxAgeMs` after it was issued when given; unless
// `fetchStatuses` is false, the status of a certificate is also fetched from
// the sources it names.
//
// The certificates of the trust anchors of the policy authorities verify
// the signatures of the SPIFs a profile designates: without them, a profile
// that designates a signed SPIF is refused. A revocation list counts for a
// SPIF's signature when one of them signed it, or an authority whose
// certificate that signature carries.
export interface MissionProfileOptions {
  store: MissionProfileStore;
  missionAuthorityAnchors: string;
  endorsingAuthorityAnchors: string;
  policyAuthorityAnchors?: string;
  revocationLists?: string;
  statusMaxAgeMs?: number | null;
  fetchStatuses?: boolean;
}

export type Signers = Record<ProfileRole, string>;

export type ImportResult =
  | { ok: true; mission: string; version: number; signers: Signers }
  // `signers` names whom a refused profile's signatures say signed it, as
  // their certificates name them, unverified.
  | { ok: false; mission: string | null; version: number | null; signers: Partial<Signers>; reason: string };

export interface MissionHeader {
  id: string;
  version: number;
  name: string;
  state: MissionState;
}

// The profile in force of a mission, read once, with the policy that
// governs the mission, as the service loads it.
export interface ProfileInForce {
  record: MissionProfileRecord;
  signers: Signers;
  header: MissionHeader;
  governing: GoverningPolicy;
  // The policies under which the mission's documents may be released.
  releasePolicies: SecurityPolicy[];
  // The syntax of the labels that the mission's envelopes bind.
  labelSyntax: LabelSyntax;
  label: DesignatedLabel | null;
  fields: Field[];
}

// A mission whose newest profile no longer verifies, or no longer designates
// the policies as the service loads them, since the service started: it has
// no profile in force until its authorities issue a new version.
export interface MissionWithoutProfile {
  record: MissionProfileRecord;
  reason: string;
  label: DesignatedLabel | null;
}

// A mission that is open: its profile in force says so, and the time is
// within its validity.
export interface OpenMission {
  id: string;
  name: string;
  governing: GoverningPolicy;
  releasePolicies: SecurityPolicy[];
}

export class MissionProfiles {
  readonly #options: MissionProfileOptions;
  readonly #policies: readonly SecurityPolicy[];
  readonly #anchors: Readonly<Record<ProfileRole, readonly X509Certificate[]>>;
  readonly #policyAnchors: readonly X509Certificate[];
  readonly #lists: readonly Uint8Array[];
  readonly #now: () => Date;
  readonly #log: FastifyBaseLogger;
  readonly #inForce = new Map<string, ProfileInForce>();
  readonly #withoutProfile = new Map<string, MissionWithoutProfile>();
  // The newest version the service holds of each mission, in force or not,
  // with the context value it claims.
  readonly #newest = new Map<string, { record: MissionProfileRecord; claim: ContextClaim | null }>();
  // Imports run one after the other, so that each compares its version with
  // the newest that those before it stored.
  #imports: Promise<unknown> = Promise.resolve();

  // `policies` are those the service loads, against which the policies a
  // profile designates are checked.
  constructor(options: MissionProfileOptions, policies: readonly SecurityPolicy[], now: () => Date, log: FastifyBaseLogger) {
    this.#options = options;
    this.#policies = policies;
    this.#anchors = { 'mission authority': certificatesIn(options.missionAuthorityAnchors), 'endorsing authority': certificatesIn(options.endorsingAuthorityAnchors) };
    if (this.#anchors['mission authority'].length === 0 || this.#anchors['endorsing authority'].length === 0) {
      throw new Error('Mission profiles are imported with the trust anchors of both roles, the mission authorities and the endorsing authorities');
    }
    this.#policyAnchors = expectedPemBlocks(options.policyAuthorityAnchors ?? '', 'CERTIFICATE', 'The trust anchors of the policy authorities hold no certificate').map(
      (der) => new X509Certificate(der),
    );
    // A list that cannot be read stops the service, as a binding list does.
    this.#lists = pemBlocks(options.revocationLists ?? '', 'X509 CRL');
    for (const der of this.#lists) {
      readRevocationList(der);
    }
    this.#now = now;
    this.#log = log;
  }

  // Readies the store, and knows the profile in force of each mission.
  async prepare(): Promise<void> {
    await this.#options.store.prepare();
    const newestRecords = new Map<string, MissionProfileRecord>();
    for (const record of await this.#options.store.list()) {
      const known = newestRecords.get(record.mission);
      if (known === undefined || known.version < record.version) {
        newestRecords.set(record.mission, record);
      }
    }
    for (const record of newestRecords.values()) {
      this.#newest.set(record.mission, { record, claim: contextClaimOf(record.profile) });
      const read = await this.#read(record);
      if (read.ok) {
        this.#inForce.set(record.mission, read.inForce);
      } else {
        // Fails closed: an older version does not come back into force.
        this.#withoutProfile.set(record.mission, { record, reason: read.reason, label: readableLabelOf(record.profile) });
        this.#log.warn(
          { mission: record.mission, version: record.version, reason: read.reason },
          'The newest profile of a mission no longer verifies, or no longer designates the policies as the service loads them: the mission has no profile in force',
        );
      }
    }
  }

  import(xml: string, importedBy: string | null): Promise<ImportResult> {
    const result = this.#imports.then(() => this.#importNow(xml, importedBy));
    this.#imports = result.catch(() => undefined);
    return result;
  }

  // The profile in force of each mission, by mission.
  inForce(): ProfileInForce[] {
    return [...this.#inForce.values()].sort((left, right) => left.record.mission.localeCompare(right.record.mission));
  }

  // The syntax of the labels that a mission's envelopes bind, whether the
  // mission is open or not; null for one without a profile in force.
  labelSyntaxOf(mission: string): LabelSyntax | null {
    return this.#inForce.get(mission)?.labelSyntax ?? null;
  }

  // The missions without a profile in force, by mission.
  withoutProfile(): MissionWithoutProfile[] {
    return [...this.#withoutProfile.values()].sort((left, right) => left.record.mission.localeCompare(right.record.mission));
  }

  // The missions open now, by mission.
  openMissions(): OpenMission[] {
    const now = this.#now().getTime();
    return this.inForce()
      .filter(({ header, governing: { terms } }) => header.state === 'open' && terms.validity.notBefore.getTime() <= now && now <= terms.validity.notAfter.getTime())
      .map(({ header, governing, releasePolicies }) => ({ id: header.id, name: header.name, governing, releasePolicies }));
  }

  async close(): Promise<void> {
    await this.#options.store.close();
  }

  async #importNow(xml: string, importedBy: string | null): Promise<ImportResult> {
    let header: MissionHeader;
    try {
      header = missionHeaderOf(xml);
    } catch (error: unknown) {
      if (error instanceof ProfileError) {
        return { ok: false, mission: null, version: null, signers: {}, reason: error.message };
      }
      throw error;
    }
    const refused = (reason: string): ImportResult => ({ ok: false, mission: header.id, version: header.version, signers: claimedSigners(xml), reason });
    const newest = this.#newest.get(header.id)?.record.version ?? 0;
    if (header.version <= newest) {
      return refused(`Version ${header.version} of mission ${header.id} is not newer than version ${newest}, the newest the service holds`);
    }
    const record = { mission: header.id, version: header.version, profile: xml, importedAt: this.#now(), importedBy };
    const read = await this.#read(record);
    if (!read.ok) {
      return refused(read.reason);
    }
    // The reason names the context value alone: who may import a profile
    // may not read every other.
    const { policy, terms } = read.inForce.governing;
    if (this.#contextValueTaken(header.id, read.inForce.governing)) {
      return refused(`Another mission that is not closed has the context value ${terms.context.value} of ${terms.context.tagSet} in the governing policy ${policy.name}`);
    }
    if (!(await this.#options.store.add(record))) {
      return refused(`The service holds version ${header.version} of mission ${header.id} already`);
    }
    this.#newest.set(header.id, { record, claim: header.state === 'closed' ? null : { oid: policy.oid, ...terms.context } });
    this.#inForce.set(header.id, read.inForce);
    this.#withoutProfile.delete(header.id);
    return { ok: true, mission: header.id, version: header.version, signers: read.inForce.signers };
  }

  // Whether another mission has the context value of the policy that
  // governs this one: a mission keeps its value, whatever its dates, until
  // the newest version the service holds of it closes it, in force or not.
  #contextValueTaken(mission: string, { policy, terms: { context } }: GoverningPolicy): boolean {
    return [...this.#newest.values()].some(
      ({ record, claim }) =>
        record.mission !== mission && claim !== null && claim.oid === policy.oid && sameName(claim.tagSet, context.tagSet) && sameName(claim.value, context.value),
    );
  }

  // A version of a profile, once its signatures verify and its fields read
  // as the format has them.
  async #read(record: MissionProfileRecord): Promise<{ ok: true; inForce: ProfileInForce } | { ok: false; reason: string }> {
    try {
      const issuers = [...this.#anchors['mission authority'], ...this.#anchors['endorsing authority'], ...carriedAuthorities(record.profile)];
      const verification: ProfileVerification = await profileVerification(record.profile, this.#anchors, this.#statuses(issuers), this.#now());
      if (!verification.ok) {
        return verification;
      }
      const policies = await checkedPolicies(record.profile, this.#policies, (policy) => spifSignatureProblem(policy, this.#policyAuthorityTrust()));
      if (!policies.ok) {
        return policies;
      }
      return {
        ok: true,
        inForce: {
          record,
          signers: verification.signers,
          header: missionHeaderOf(record.profile),
          governing: policies.governing,
          releasePolicies: policies.releasePolicies,
          labelSyntax: labelSyntaxIn(record.profile),
          label: profileLabelOf(record.profile),
          fields: profileFields(record.profile),
        },
      };
    } catch (error: unknown) {
      if (error instanceof ProfileError) {
        return { ok: false, reason: error.message };
      }
      throw error;
    }
  }

  // What verifies the signature of a SPIF, null without the anchors of the
  // policy authorities.
  #policyAuthorityTrust(): PolicyAuthorityTrust | null {
    const anchors = this.#policyAnchors;
    return anchors.length === 0
      ? null
      : { anchors, statusesFor: (carried) => this.#statuses([...anchors, ...carried.filter((certificate) => certificate.ca)]), now: this.#now };
  }

  // The status of certificates: from the lists that one of the `issuers`
  // signed, the anchors of a role or the authorities a signature carries,
  // and from the sources the certificates name unless the deployment
  // forbids it.
  #statuses(issuers: readonly X509Certificate[]): CertificateStatuses {
    const signedByIssuers = this.#lists.filter((der) => {
      const list = readRevocationList(der);
      return issuers.some((issuer) => list.signedBy(issuer));
    });
    const maxAgeMs = this.#options.statusMaxAgeMs ?? null;
    const handLists = revocationListsFrom(signedByIssuers.map(pemOfList).join(''), issuers, maxAgeMs);
    if (this.#options.fetchStatuses === false) {
      return handLists;
    }
    return new FetchedStatuses(handLists, issuers, maxAgeMs, this.#now, (failure) => {
      this.#log.warn({ failure }, 'A certificate status source failed for a mission profile');
    });
  }
}

// What a profile says of its mission.
function missionHeaderOf(xml: string): MissionHeader {
  const { profile } = profileDocument(xml);
  const [mission] = childrenNamed(profile, PROFILE_NAMESPACE, 'Mission');
  const id = mission?.getAttribute('id') ?? '';
  const version = Number(mission?.getAttribute('version') ?? '');
  const state = mission?.getAttribute('state');
  if (mission === undefined || id === '' || !Number.isSafeInteger(version) || version < 1 || (state !== 'open' && state !== 'closed')) {
    throw new ProfileError('The profile names no mission with a version and a state');
  }
  return { id, version, name: childrenNamed(mission, PROFILE_NAMESPACE, 'Name')[0]?.textContent ?? '', state };
}

// The syntax in which a profile has its mission's envelopes bind their labels.
function labelSyntaxIn(xml: string): LabelSyntax {
  const { profile } = profileDocument(xml);
  const [element] = childrenNamed(profile, PROFILE_NAMESPACE, 'LabelSyntax');
  const syntax = LABEL_SYNTAXES.find((known) => known === element?.textContent);
  if (syntax === undefined) {
    throw new ProfileError(`The profile must name the syntax of its labels, ${LABEL_SYNTAXES.join(' or ')}`);
  }
  return syntax;
}

// The label of a profile that the service holds, null when it does not read.
function readableLabelOf(xml: string): DesignatedLabel | null {
  try {
    return profileLabelOf(xml);
  } catch (error: unknown) {
    if (error instanceof ProfileError) {
      return null;
    }
    throw error;
  }
}

// The context value that a version of a profile gives its mission, with the
// OID of its governing policy.
interface ContextClaim {
  oid: string;
  tagSet: string;
  value: string;
}

// The context value that a version of a profile, which the service holds,
// claims; null when that version closes the mission, or does not say which
// value it gives it, as a version stored before the service read the
// mission's terms may not.
function contextClaimOf(xml: string): ContextClaim | null {
  try {
    const governing = designationsOf(xml).find((designation) => designation.governing);
    return missionHeaderOf(xml).state === 'closed' || governing === undefined ? null : { oid: governing.oid, ...missionTermsOf(xml).context };
  } catch (error: unknown) {
    if (error instanceof ProfileError) {
      return null;
    }
    throw error;
  }
}

// Whom the signatures a profile holds say signed it, as the first
// certificate each carries names them, whether they hold or not.
function claimedSigners(xml: string): Partial<Signers> {
  const roles = Object.entries(ROLE_SIGNATURES) as [ProfileRole, { id: string }][]; // SAFETY: the entries of a record keyed by role
  const claimed: Partial<Signers> = {};
  for (const signature of profileDocument(xml).signatures) {
    const role = roles.find(([, { id }]) => id === signature.getAttribute('Id'))?.[0];
    const [certificate] = carriedCertificatesOf(signature) ?? [];
    if (role !== undefined && certificate !== undefined) {
      claimed[role] = distinguishedName(certificate.subject);
    }
  }
  return claimed;
}

function pemOfList(der: Uint8Array): string {
  const base64 = Buffer.from(der).toString('base64');
  return `-----BEGIN X509 CRL-----\n${base64.replace(/(.{64})/g, '$1\n')}\n-----END X509 CRL-----\n`;
}
