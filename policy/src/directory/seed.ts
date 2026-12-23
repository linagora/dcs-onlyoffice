import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SecurityPolicy } from '../spif/model.ts';
import { type Clearance, type ClearanceRequest, checkClearance } from './clearance.ts';
import { clearanceDerivation } from './derived-clearance.ts';
import { fieldOf } from './record.ts';
import type { ClearanceStore } from './store.ts';

// The clearance directory, the folder of JSON files that seed it, and the
// deployment's issuer: that of its identity provider, exactly as its tokens
// name it, to which belong the people of seed entries that name no issuer.
export interface ClearanceDirectoryOptions {
  store: ClearanceStore;
  seedFolder: string | null;
  issuer: string;
}

export interface SeedOutcome {
  seeded: number;
  added: number;
}

// Readies the store, which derives clearances through the equivalences
// between the policies loaded, and adds the seed's clearances it does not hold
// yet. A single invalid entry stops the service, as a broken SPIF does.
export async function prepareClearanceDirectory(options: ClearanceDirectoryOptions, policies: SecurityPolicy[]): Promise<SeedOutcome> {
  await options.store.prepare(options.issuer, clearanceDerivation(policies));
  const seed = options.seedFolder === null ? [] : await readSeedClearances(options.seedFolder, options.issuer, policies);
  return { seeded: seed.length, added: await options.store.addMissing(seed) };
}

// Every JSON file of the folder holds {"clearances": [...]}.
async function readSeedClearances(folder: string, issuer: string, policies: SecurityPolicy[]): Promise<Clearance[]> {
  const files = (await readdir(folder)).filter((file) => file.endsWith('.json')).sort();
  const clearances: Clearance[] = [];
  for (const file of files) {
    const source = path.join(folder, file);
    const document: unknown = JSON.parse(await readFile(source, 'utf8'));
    for (const request of seedRequests(document, source, issuer)) {
      const check = checkClearance(request, policies);
      if (!check.ok) {
        throw new Error(`${source}: ${check.error}`);
      }
      clearances.push(check.clearance);
    }
  }
  return clearances;
}

function seedRequests(document: unknown, source: string, issuer: string): ClearanceRequest[] {
  if (typeof document !== 'object' || document === null || !('clearances' in document) || !Array.isArray(document.clearances)) {
    throw new Error(`${source} holds no "clearances" list`);
  }
  const entries: unknown[] = document.clearances;
  return entries.map((entry, index) => {
    const request = seedRequest(entry, issuer);
    if (request === null) {
      throw new Error(`${source}: clearance ${index + 1} is incomplete`);
    }
    return request;
  });
}

// A seed entry gives its validity period as ISO 8601 dates. It may name the
// issuer of its person, when another than the deployment's, and their subject,
// when known: without one, the entry waits for the person's first sign-in.
function seedRequest(entry: unknown, deploymentIssuer: string): ClearanceRequest | null {
  if (typeof entry !== 'object' || entry === null) {
    return null;
  }
  const field = (name: string): unknown => fieldOf(entry, name);
  const issuer = field('issuer') ?? deploymentIssuer;
  const subject = field('subject');
  const email = field('email');
  const name = field('name');
  const nationality = field('nationality');
  const policy = field('policy');
  const classification = field('classification');
  const categories = field('categories');
  const validFrom = dateOf(field('validFrom'));
  const validUntil = dateOf(field('validUntil'));
  if (
    typeof issuer !== 'string' ||
    (subject !== null && typeof subject !== 'string') ||
    typeof email !== 'string' ||
    typeof name !== 'string' ||
    (nationality !== null && typeof nationality !== 'string') ||
    typeof policy !== 'string' ||
    typeof classification !== 'string' ||
    !Array.isArray(categories) ||
    !categories.every((category: unknown): category is string => typeof category === 'string') ||
    validFrom === null ||
    validUntil === null
  ) {
    return null;
  }
  return { issuer, subject, email, name, nationality, policy, classification, categories, validFrom, validUntil, source: 'seed' };
}

function dateOf(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
