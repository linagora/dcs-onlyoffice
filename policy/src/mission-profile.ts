import type { X509Certificate } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { tokenSettingsFrom, tokenSigner } from '@dcs/pkcs11';
import type { CertificateStatuses } from './certification-paths.ts';
import { FetchedStatuses } from './fetched-statuses.ts';
import { assembleProfile } from './mission-profile/assemble.ts';
import { ProfileError } from './mission-profile/errors.ts';
import { profileDifferences, profileListing } from './mission-profile/listing.ts';
import { checkMission, type DesignatedPolicy, designatedPolicies } from './mission-profile/policies.ts';
import { readProfileSettings } from './mission-profile/settings.ts';
import { type ProfileRole, signedProfile } from './mission-profile/signatures.ts';
import { carriedAuthorities, profileVerification } from './mission-profile/verification.ts';
import { certificatesIn, pemBlocks } from './pem.ts';
import { type RevocationList, readRevocationList, revocationListsFrom } from './revocation-lists.ts';

// The mission profile tool: assembles a mission profile from its settings and
// the SPIFs it designates, signs it as mission authority and endorses it,
// both through PKCS#11, verifies both signatures, shows what a version
// changes and prints a profile for review (docs/specification/
// mission-profiles.md, ADR 0018). The token comes from PKCS11_MODULE,
// PKCS11_TOKEN_LABEL and PKCS11_PIN.

const USAGE = [
  'Usage: node src/mission-profile.ts assemble <settings.json> --spif <file> [--spif <file>...] --out <profile.xml>',
  '       node src/mission-profile.ts sign|endorse <profile.xml> --key-label <label> [--chain <certificates.pem>] --out <signed.xml>',
  '       node src/mission-profile.ts verify <profile.xml> --mission-anchors <certificates.pem> --endorsing-anchors <certificates.pem> [--revocation-lists <lists.pem>] [--fetch-status]',
  '       node src/mission-profile.ts diff <before.xml> <after.xml>',
  '       node src/mission-profile.ts print <profile.xml>',
].join('\n');

async function assemble(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { spif: { type: 'string', multiple: true }, out: { type: 'string' } } });
  const [settingsFile] = positionals;
  if (settingsFile === undefined || values.out === undefined) {
    throw new ProfileError(USAGE);
  }
  const settings = readProfileSettings(JSON.parse(await readFile(settingsFile, 'utf8')));
  const spifs = await Promise.all((values.spif ?? []).map(async (file) => ({ file, bytes: await readFile(file) })));
  const policies = designatedPolicies(settings.policies, spifs);
  const national = policies.find(({ designation }) => designation.governing) as DesignatedPolicy; // SAFETY: the settings designate exactly one governing policy, checked when read
  checkMission(settings.mission, national.policy);
  const anchorFiles = [...new Set(settings.participants.flatMap((participant) => participant.trustAnchors))];
  const anchors = new Map(
    await Promise.all(anchorFiles.map(async (file) => [file, trustAnchorsDer(await certificatesOf(path.resolve(path.dirname(settingsFile), file)), file)] as const)),
  );
  await writeFile(values.out, assembleProfile(settings, anchors, national.policy, new Date()));
}

// Signs as mission authority, or endorses, with the key of the token that the
// environment names, under its label there.
async function sign(args: string[], role: ProfileRole): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'key-label': { type: 'string' }, chain: { type: 'string' }, out: { type: 'string' } },
  });
  const [profileFile] = positionals;
  const keyLabel = values['key-label'];
  if (profileFile === undefined || keyLabel === undefined || values.out === undefined) {
    throw new ProfileError(USAGE);
  }
  const chain = values.chain === undefined ? [] : (await certificatesOf(values.chain)).map((certificate) => certificate.toString());
  let token: ReturnType<typeof tokenSettingsFrom>;
  try {
    token = tokenSettingsFrom(process.env, role);
  } catch (error: unknown) {
    throw new ProfileError(error instanceof Error ? error.message : String(error), { cause: error });
  }
  await writeFile(values.out, signedProfile(await readFile(profileFile, 'utf8'), role, tokenSigner(token, keyLabel), chain));
}

// Verifies both signatures by path validation from the anchors of each role,
// with the status that the revocation lists given, or those fetched from
// the sources the certificates name, give the certificates.
async function verify(args: string[]): Promise<boolean> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'mission-anchors': { type: 'string' },
      'endorsing-anchors': { type: 'string' },
      'revocation-lists': { type: 'string' },
      'fetch-status': { type: 'boolean', default: false },
    },
  });
  const [profileFile] = positionals;
  const missionAnchorsFile = values['mission-anchors'];
  const endorsingAnchorsFile = values['endorsing-anchors'];
  if (profileFile === undefined || missionAnchorsFile === undefined || endorsingAnchorsFile === undefined) {
    throw new ProfileError(USAGE);
  }
  const anchors = {
    'mission authority': await certificatesOf(missionAnchorsFile),
    'endorsing authority': await certificatesOf(endorsingAnchorsFile),
  };
  const xml = await readFile(profileFile, 'utf8');
  const issuers = [...anchors['mission authority'], ...anchors['endorsing authority'], ...carriedAuthorities(xml)];
  const listsFile = values['revocation-lists'];
  const handLists = listsFile === undefined ? revocationListsFrom('', issuers, null) : revocationListsOf(await readFile(listsFile, 'utf8'), listsFile, issuers);
  const statuses = values['fetch-status']
    ? new FetchedStatuses(handLists, issuers, null, () => new Date(), (failure) => process.stderr.write(`A certificate status source failed: ${JSON.stringify(failure)}\n`))
    : handLists;
  const verification = await profileVerification(xml, anchors, statuses, new Date());
  if (!verification.ok) {
    process.stderr.write(`${verification.reason}\n`);
    return false;
  }
  for (const [role, signer] of Object.entries(verification.signers)) {
    process.stdout.write(`The ${role}'s signature holds: ${signer}\n`);
  }
  return true;
}

// The revocation lists a file holds, each signed by an anchor or by an
// authority whose certificate a signature carries.
function revocationListsOf(text: string, file: string, issuers: readonly X509Certificate[]): CertificateStatuses {
  for (const der of pemBlocks(text, 'X509 CRL')) {
    let list: RevocationList;
    try {
      list = readRevocationList(der);
    } catch (error: unknown) {
      throw new ProfileError(`${file} holds a revocation list that the tool cannot use: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (!issuers.some((issuer) => list.signedBy(issuer))) {
      throw new ProfileError(`${file} holds a revocation list that no anchor, and no authority whose certificate a signature carries, signed`);
    }
  }
  try {
    return revocationListsFrom(text, issuers, null);
  } catch (error: unknown) {
    throw new ProfileError(`${file} holds revocation lists that the tool cannot use: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

// The certificates of a PEM file, in their order.
async function certificatesOf(file: string): Promise<X509Certificate[]> {
  const text = await readFile(file, 'utf8');
  try {
    return certificatesIn(text);
  } catch (error: unknown) {
    throw new ProfileError(`${file} holds a certificate that cannot be read`, { cause: error });
  }
}

// The certificate authorities' certificates a trust anchor file holds, each
// as DER in base64.
function trustAnchorsDer(certificates: readonly X509Certificate[], file: string): string[] {
  if (certificates.length === 0) {
    throw new ProfileError(`${file} holds no certificate`);
  }
  return certificates.map((certificate) => {
    if (!certificate.ca) {
      throw new ProfileError(`${file} holds a certificate that is not a certificate authority's`);
    }
    return certificate.raw.toString('base64');
  });
}

async function main([command, ...args]: string[]): Promise<number> {
  try {
    switch (command) {
      case 'assemble':
        await assemble(args);
        return 0;
      case 'sign':
        await sign(args, 'mission authority');
        return 0;
      case 'endorse':
        await sign(args, 'endorsing authority');
        return 0;
      case 'verify':
        return (await verify(args)) ? 0 : 1;
      case 'diff': {
        const [before, after] = args;
        if (before === undefined || after === undefined) {
          throw new ProfileError(USAGE);
        }
        process.stdout.write(`${profileDifferences(await readFile(before, 'utf8'), await readFile(after, 'utf8')).join('\n')}\n`);
        return 0;
      }
      case 'print': {
        const [profile] = args;
        if (profile === undefined) {
          throw new ProfileError(USAGE);
        }
        process.stdout.write(`${profileListing(await readFile(profile, 'utf8')).join('\n')}\n`);
        return 0;
      }
      default:
        process.stderr.write(`${USAGE}\n`);
        return 2;
    }
  } catch (error: unknown) {
    if (error instanceof ProfileError || error instanceof SyntaxError) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

process.exitCode = await main(process.argv.slice(2));
