import { DOMImplementation, DOMParser, type Element, XMLSerializer } from '@xmldom/xmldom';
import { serializeOriginatorLabel } from '../adatp4774.ts';
import { validateLabel } from '../labels.ts';
import type { SecurityPolicy } from '../spif/model.ts';
import { ProfileError } from './errors.ts';
import { CLAIM_ROLES, type ProfileSettings } from './settings.ts';

// Assembles the unsigned mission profile that its settings describe
// (docs/specification/mission-profiles.md).

export const PROFILE_NAMESPACE = 'urn:linagora:dcs:mission-profile:1';
// The identifier of the element that the signatures reference.
export const PROFILE_ID = 'profile';

// `anchors` gives each trust anchor file the settings name as the DER of the
// certificates it holds, base64-encoded. The profile's own label is under the
// national policy, created now and to be reviewed when the mission ends.
export function assembleProfile(settings: ProfileSettings, anchors: ReadonlyMap<string, readonly string[]>, national: SecurityPolicy, now: Date): string {
  const validation = validateLabel(national, settings.label);
  if (!validation.valid) {
    throw new ProfileError(`The profile's label is not a label of ${national.name}: ${validation.errors.join('; ')}`);
  }
  const labelXml = serializeOriginatorLabel(national, validation.label, {
    creationDateTime: now,
    reviewDateTime: new Date(settings.mission.validity.notAfter),
    originator: null,
  });
  const document = new DOMImplementation().createDocument(PROFILE_NAMESPACE, 'MissionProfile', null);
  const root = document.documentElement;
  if (root === null) {
    throw new Error('The profile document has no root');
  }
  const element = (name: string, attributes: Record<string, string> = {}, text: string | null = null): Element => {
    const created = document.createElementNS(PROFILE_NAMESPACE, name);
    for (const [attribute, value] of Object.entries(attributes)) {
      created.setAttribute(attribute, value);
    }
    if (text !== null) {
      created.appendChild(document.createTextNode(text));
    }
    return created;
  };
  const profile = root.appendChild(element('Profile', { Id: PROFILE_ID }));

  const { mission } = settings;
  const missionElement = profile.appendChild(element('Mission', { id: mission.id, version: String(mission.version), state: mission.state }));
  missionElement.appendChild(element('Name', {}, mission.name));
  missionElement.appendChild(element('Validity', { notBefore: mission.validity.notBefore, notAfter: mission.validity.notAfter }));
  missionElement.appendChild(element('Context', { tagSet: mission.context.tagSet, value: mission.context.value }));
  const release = missionElement.appendChild(element('Release', { tagSet: mission.release.tagSet }));
  for (const nation of mission.release.nations) {
    release.appendChild(element('Nation', {}, nation));
  }

  const policies = profile.appendChild(element('Policies'));
  for (const policy of settings.policies) {
    policies.appendChild(element('Policy', { oid: policy.oid, version: policy.version, sha256: policy.sha256, governing: String(policy.governing) }));
  }

  const issuers = profile.appendChild(element('Issuers'));
  for (const { issuer, claims } of settings.issuers) {
    const issuerElement = issuers.appendChild(element('Issuer', { url: issuer }));
    for (const role of CLAIM_ROLES) {
      issuerElement.appendChild(element('Claim', { role, name: claims[role] }));
    }
  }

  const officers = profile.appendChild(element('SecurityOfficers'));
  for (const officer of settings.securityOfficers) {
    officers.appendChild(element('SecurityOfficer', { issuer: officer.issuer, subject: officer.subject }));
  }

  const participants = profile.appendChild(element('Participants'));
  for (const participant of settings.participants) {
    const participantElement = participants.appendChild(element('Participant', { id: participant.id, name: participant.name }));
    participantElement.appendChild(element('Participation', { entry: participant.entry, ...(participant.exit === null ? {} : { exit: participant.exit }) }));
    const trustAnchors = participantElement.appendChild(element('TrustAnchors'));
    for (const anchorFile of participant.trustAnchors) {
      const certificates = anchors.get(anchorFile);
      if (certificates === undefined) {
        throw new Error(`The trust anchor file ${anchorFile} was not read`);
      }
      for (const der of certificates) {
        trustAnchors.appendChild(element('TrustAnchor', {}, der));
      }
    }
    const status = participantElement.appendChild(element('CertificateStatus', { maxAgeHours: String(participant.certificateStatus.maxAgeHours) }));
    for (const source of participant.certificateStatus.sources) {
      status.appendChild(element('Source', {}, source));
    }
    const { identity } = participant;
    participantElement.appendChild(element('Identity', { issuer: identity.issuer, ...(identity.subjectDomain === null ? {} : { subjectDomain: identity.subjectDomain }) }));
    const groups = participantElement.appendChild(element('KeyAccessGroups'));
    for (const group of participant.keyAccessGroups) {
      const groupElement = groups.appendChild(element('KeyAccessGroup', { id: group.id, authority: group.authority }));
      for (const kas of group.kas) {
        const kasElement = groupElement.appendChild(element('Kas', { url: kas.url }));
        for (const fingerprint of kas.keyFingerprints) {
          kasElement.appendChild(element('KeyFingerprint', { sha256: fingerprint }));
        }
      }
    }
  }

  profile.appendChild(element('LabelSyntax', {}, settings.labelSyntax));
  const bindings = settings.algorithms.bindingSignatures;
  const bindingSignatures = profile.appendChild(element('Algorithms')).appendChild(element('BindingSignatures'));
  bindingSignatures.appendChild(element('SignWith', { signature: bindings.signWith.signature, digest: bindings.signWith.digest }));
  const accept = bindingSignatures.appendChild(element('Accept'));
  for (const signature of bindings.accept.signatures) {
    accept.appendChild(element('Signature', {}, signature));
  }
  for (const digest of bindings.accept.digests) {
    accept.appendChild(element('Digest', {}, digest));
  }
  profile.appendChild(element('KeyAccessMode', {}, settings.keyAccessMode));
  profile.appendChild(element('Journal', { required: String(settings.journal.required) }));
  const levels = profile.appendChild(element('AuthenticationLevels'));
  for (const level of settings.authenticationLevels) {
    levels.appendChild(element('Level', {}, level));
  }
  const label = new DOMParser().parseFromString(labelXml, 'application/xml').documentElement;
  if (label === null) {
    throw new Error("The profile's label could not be read back");
  }
  profile.appendChild(element('Label')).appendChild(document.importNode(label, true));
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(document)}\n`;
}
