import type { FastifyInstance } from 'fastify';
import { holdsSecret } from '../bearer.ts';
import { callerEmail } from '../caller.ts';
import { isStringList } from '../guards.ts';
import type { SecurityPolicy } from '../spif/model.ts';
import {
  type ClearanceTermsRequest,
  checkClearance,
  clearanceHolder,
  clearanceView,
  type DirectoryEntry,
  normalizedEmail,
  type SubjectIdentifier,
} from './clearance.ts';
import { derivedChangeView, derivedEntryView } from './derived-clearance.ts';
import { fieldOf } from './record.ts';
import type { ClearanceStore } from './store.ts';

// The directory's administration, which only the portal may call: every
// container of the stack can reach the service, but only the portal holds
// the secret. The portal keeps the page to administrators.
export interface DirectoryAdministration {
  store: ClearanceStore;
  secret: string;
}

interface EntryParams {
  id: string;
}

interface TermsUpdate extends ClearanceTermsRequest {
  validFrom: Date;
  validUntil: Date;
}

// A clearance an administrator grants the person of an entry.
interface Addition extends TermsUpdate {
  entry: string;
  policy: string;
}

// How many changes of derived clearances the portal reads at once.
const DERIVED_CHANGES_PAGE = 100;

// A sign-in at the portal, as its ID token gave it: whether the provider
// verified the e-mail address is null when the token does not say.
interface SignIn {
  person: SubjectIdentifier;
  email: string;
  emailVerified: boolean | null;
}

// Why a pending entry stays pending at a sign-in.
type AttachmentRefusal = 'email-not-verified' | 'already-held';

export function registerDirectoryAdministration(app: FastifyInstance, administration: DirectoryAdministration | null, policies: SecurityPolicy[]): void {
  app.register(
    async (directory) => {
      directory.addHook('onRequest', async (request, reply) => {
        if (administration === null) {
          return reply.code(503).send({ error: 'The clearance directory is not administered by this service' });
        }
        if (!holdsSecret(request, administration.secret)) {
          return reply.code(403).send({ error: 'The clearance directory is administered through the portal only' });
        }
        return undefined;
      });

      // The entries, with the clearances derived for their people, which no
      // administrator changes: they follow those the people hold.
      directory.get<{ Querystring: { search?: string } }>('/clearances', async (request) => {
        const { store } = requireAdministration(administration);
        const trimmed = request.query.search?.trim() ?? '';
        const search = trimmed === '' ? null : trimmed;
        const views = (await store.list(search)).map(clearanceView);
        return {
          clearances: views.sort(
            (left, right) => left.email.localeCompare(right.email) || left.policy.localeCompare(right.policy) || left.issuer.localeCompare(right.issuer),
          ),
          derived: (await store.listDerived(search)).map(derivedEntryView),
        };
      });

      // Grants a person the directory knows, by the identifier of one of
      // their entries, a clearance under another policy, which the SPIF
      // checks as it checks the seed, and answers with the entry added, which
      // the portal journals.
      directory.post('/clearances', async (request, reply) => {
        const { store } = requireAdministration(administration);
        const addition = readAddition(request.body);
        if (addition === null) {
          return reply.code(400).send({ error: 'Expected { entry, policy, classification, categories: ["<tag set>:<category>"], validFrom, validUntil }' });
        }
        const { entry: id, policy, ...terms } = addition;
        const known = await store.entry(id);
        if (known === null) {
          return reply.code(404).send({ error: `The directory holds no entry ${id}` });
        }
        const check = checkClearance({ ...clearanceHolder(known), policy, ...terms, source: 'administrator' }, policies);
        if (!check.ok) {
          return reply.code(422).send({ error: check.error });
        }
        const added = await store.add(check.clearance);
        if (added === null) {
          return reply.code(409).send({ error: `${known.email} already holds a clearance under ${check.clearance.policy}` });
        }
        request.log.info({ by: callerEmail(request), added: clearanceView(added) }, 'Clearance added');
        return reply.code(201).send({ added: clearanceView(added) });
      });

      // Removes an entry, by its identifier, and answers with it, which the
      // portal journals; the seed does not add it again. A person's last
      // entry stays: the directory knows them by their entries.
      directory.delete<{ Params: EntryParams }>('/clearances/:id', async (request, reply) => {
        const removal = await requireAdministration(administration).store.remove(request.params.id);
        if ('removed' in removal) {
          request.log.info({ by: callerEmail(request), removed: clearanceView(removal.removed) }, 'Clearance removed');
          return { removed: clearanceView(removal.removed) };
        }
        if (removal.refused === 'missing') {
          return reply.code(404).send({ error: `The directory holds no entry ${request.params.id}` });
        }
        return reply.code(409).send({ error: `${removal.entry.email} holds no other clearance, by which the directory knows them` });
      });

      // The changes of derived clearances that the portal has not journaled
      // yet, oldest first; it says which it has journaled, which the
      // directory then forgets.
      directory.get('/derived-changes', async () => ({
        changes: (await requireAdministration(administration).store.derivedChanges(DERIVED_CHANGES_PAGE)).map(derivedChangeView),
      }));

      directory.delete<{ Querystring: { ids?: string } }>('/derived-changes', async (request, reply) => {
        const ids = (request.query.ids ?? '').split(',').filter((id) => id !== '');
        if (ids.length === 0) {
          return reply.code(400).send({ error: 'Expected ?ids=<the changes journaled, separated by commas>' });
        }
        await requireAdministration(administration).store.forgetDerivedChanges(ids);
        return reply.code(204).send();
      });

      // Changes the terms and the validity period of an entry, by its
      // identifier, which the SPIF checks as it checks the seed, and answers
      // with the entry before and after the change, which the portal
      // journals: the entry is now an administrator's. OpenTDF reads the
      // change at the next key request.
      directory.put<{ Params: EntryParams }>('/clearances/:id', async (request, reply) => {
        const { store } = requireAdministration(administration);
        const terms = readTermsUpdate(request.body);
        if (terms === null) {
          return reply.code(400).send({ error: 'Expected { classification, categories: ["<tag set>:<category>"], validFrom, validUntil }' });
        }
        const noEntry = `The directory holds no entry ${request.params.id}`;
        const entry = await store.entry(request.params.id);
        if (entry === null) {
          return reply.code(404).send({ error: noEntry });
        }
        const check = checkClearance({ ...clearanceHolder(entry), policy: entry.policy, ...terms, source: 'administrator' }, policies);
        if (!check.ok) {
          return reply.code(422).send({ error: check.error });
        }
        const changed = { ...check.clearance, id: entry.id };
        // An entry removed meanwhile is not created again.
        if (!(await store.update(changed))) {
          return reply.code(404).send({ error: noEntry });
        }
        const change = { before: clearanceView(entry), after: clearanceView(changed) };
        request.log.info({ by: callerEmail(request), ...change }, 'Clearance changed');
        return change;
      });

      // Attaches to the subject of a person who signs in the entries granted
      // to their issuer and e-mail address before their first sign-in, and
      // answers with those it attached and those it left waiting, which the
      // portal journals. The issuer vouches for the address: one whose
      // provider says it has not verified it attaches nothing (ADR 0019).
      directory.post('/attachments', async (request, reply) => {
        const { store } = requireAdministration(administration);
        const signIn = readSignIn(request.body);
        if (signIn === null) {
          return reply.code(400).send({ error: 'Expected { issuer, subject, email, emailVerified: true | false | null }' });
        }
        const refused = (entries: DirectoryEntry[], reason: AttachmentRefusal) => entries.map((entry) => ({ clearance: clearanceView(entry), reason }));
        if (signIn.emailVerified === false) {
          return { attached: [], refused: refused(await store.pendingOf(signIn.person.issuer, signIn.email), 'email-not-verified') };
        }
        const { attached, alreadyHeld } = await store.attach(signIn.person, signIn.email);
        const answer = { attached: attached.map(clearanceView), refused: refused(alreadyHeld, 'already-held') };
        if (attached.length > 0 || alreadyHeld.length > 0) {
          request.log.info({ ...signIn.person, ...answer }, 'Pending clearances attached');
        }
        return answer;
      });
    },
    { prefix: '/directory' },
  );
}

// The hook has checked it already; the types cannot tell.
function requireAdministration(administration: DirectoryAdministration | null): DirectoryAdministration {
  if (administration === null) {
    throw new Error('The clearance directory is not administered by this service');
  }
  return administration;
}

function readSignIn(body: unknown): SignIn | null {
  const issuer = fieldOf(body, 'issuer');
  const subject = fieldOf(body, 'subject');
  const email = fieldOf(body, 'email');
  const emailVerified = fieldOf(body, 'emailVerified');
  if (
    typeof issuer !== 'string' ||
    issuer === '' ||
    typeof subject !== 'string' ||
    subject === '' ||
    typeof email !== 'string' ||
    email === '' ||
    (emailVerified !== null && typeof emailVerified !== 'boolean')
  ) {
    return null;
  }
  return { person: { issuer, subject }, email: normalizedEmail(email), emailVerified };
}

function readAddition(body: unknown): Addition | null {
  const entry = fieldOf(body, 'entry');
  const policy = fieldOf(body, 'policy');
  const terms = readTermsUpdate(body);
  if (typeof entry !== 'string' || entry === '' || typeof policy !== 'string' || policy === '' || terms === null) {
    return null;
  }
  return { entry, policy, ...terms };
}

function readTermsUpdate(body: unknown): TermsUpdate | null {
  if (typeof body !== 'object' || body === null || !('classification' in body) || typeof body.classification !== 'string') {
    return null;
  }
  const categories = 'categories' in body ? body.categories : null;
  const dateOf = (value: unknown): Date | null => {
    const date = typeof value === 'string' ? new Date(value) : null;
    return date === null || Number.isNaN(date.getTime()) ? null : date;
  };
  const validFrom = dateOf('validFrom' in body ? body.validFrom : null);
  const validUntil = dateOf('validUntil' in body ? body.validUntil : null);
  if (!isStringList(categories) || validFrom === null || validUntil === null) {
    return null;
  }
  return { classification: body.classification, categories, validFrom, validUntil };
}
