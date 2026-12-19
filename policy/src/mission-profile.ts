import type { X509Certificate } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { assembleProfile } from './mission-profile/assemble.ts';
import { ProfileError } from './mission-profile/errors.ts';
import { checkMission, type DesignatedPolicy, designatedPolicies } from './mission-profile/policies.ts';
import { readProfileSettings } from './mission-profile/settings.ts';
import { certificatesIn } from './pem.ts';

// The mission profile tool: assembles a mission profile from its settings and
// the SPIFs it designates (docs/specification/mission-profiles.md, ADR 0018).

const USAGE = 'Usage: node src/mission-profile.ts assemble <settings.json> --spif <file> [--spif <file>...] --out <profile.xml>';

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
    await Promise.all(anchorFiles.map(async (file) => [file, trustAnchorsDer(await readFile(path.resolve(path.dirname(settingsFile), file), 'utf8'), file)] as const)),
  );
  await writeFile(values.out, assembleProfile(settings, anchors, national.policy, new Date()));
}

// The certificate authorities' certificates a file holds, each as DER in
// base64.
function trustAnchorsDer(pem: string, file: string): string[] {
  let certificates: X509Certificate[];
  try {
    certificates = certificatesIn(pem);
  } catch (error: unknown) {
    throw new ProfileError(`${file} holds a certificate that cannot be read`, { cause: error });
  }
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
