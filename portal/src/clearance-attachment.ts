import type { FastifyBaseLogger } from 'fastify';
import type { SignInResult } from './auth/oidc.ts';
import type { DerivedClearanceJournal } from './derived-clearance-journal.ts';
import { type Journal, journalPerson } from './journal.ts';
import { type ClearanceSource, isClearanceSource } from './pages.ts';
import type { PolicyService } from './policy-service.ts';

export interface ClearanceAttachment {
  policyService: PolicyService;
  // Shared with the policy service, which serves the directory's
  // administration to the portal only.
  administrationSecret: string;
  journal: Pick<Journal, 'record'>;
  // The clearances attached may derive others.
  derivedClearances: Pick<DerivedClearanceJournal, 'journalChanges'>;
  // How long the sign-in waits for the policy service.
  timeoutMs: number;
}

// Why a clearance keeps waiting at a sign-in: the provider says it has not
// verified the address, or the person already holds one under its policy.
const ATTACHMENT_REFUSALS = ['email-not-verified', 'already-held'] as const;
type AttachmentRefusal = (typeof ATTACHMENT_REFUSALS)[number];

// An entry of the directory, as the policy service names it in the answer to
// an attachment.
interface NamedEntry {
  id: string;
  policy: string;
  source: ClearanceSource;
}

interface AttachmentAnswer {
  attached: NamedEntry[];
  refused: { entry: NamedEntry; reason: AttachmentRefusal }[];
}

// Asks the policy service, at each sign-in, to attach to the person's subject
// the clearances granted to their issuer and e-mail address before their
// first sign-in, and journals each one it attaches, and each it leaves
// waiting, with why. When it cannot, the clearances keep waiting for the next
// sign-in, which goes on: the log says why.
export async function attachPendingClearances(deps: ClearanceAttachment, { user, emailVerified }: SignInResult, log: FastifyBaseLogger): Promise<void> {
  if (user.email === null) {
    return;
  }
  const failed = 'The clearances waiting for the person could not be attached';
  let answer: AttachmentAnswer;
  try {
    const response = await deps.policyService.call('/directory/attachments', {
      method: 'POST',
      body: { issuer: user.issuer, subject: user.id, email: user.email, emailVerified },
      user,
      routeSecret: deps.administrationSecret,
      timeoutMs: deps.timeoutMs,
    });
    if (!response.ok) {
      log.error({ status: response.status, user: user.id }, failed);
      return;
    }
    answer = attachmentAnswerOf(await response.json());
  } catch (error) {
    log.error({ err: error, user: user.id }, failed);
    return;
  }
  const holder = [journalPerson('holder', user)];
  const fieldsOf = (entry: NamedEntry): Record<string, unknown> => ({ entry: entry.id, policy: entry.policy, issuer: user.issuer, subject: user.id, source: entry.source });
  for (const entry of answer.attached) {
    deps.journal.record({ category: 'clearance', level: 'info', message: 'Clearance attached', documentId: null, fields: fieldsOf(entry), people: holder });
  }
  for (const { entry, reason } of answer.refused) {
    deps.journal.record({ category: 'clearance', level: 'warn', message: 'Clearance not attached', documentId: null, fields: { ...fieldsOf(entry), reason }, people: holder });
  }
  if (answer.attached.length > 0) {
    deps.derivedClearances.journalChanges().catch((error: unknown) => {
      log.error({ err: error, user: user.id }, 'The changes of derived clearances could not be journaled');
    });
  }
}

function attachmentAnswerOf(body: unknown): AttachmentAnswer {
  const attached = typeof body === 'object' && body !== null && 'attached' in body ? body.attached : null;
  const refused = typeof body === 'object' && body !== null && 'refused' in body ? body.refused : null;
  if (!Array.isArray(attached) || !Array.isArray(refused)) {
    throw new Error('Unexpected attachment answer');
  }
  return {
    attached: attached.map(namedEntryOf),
    refused: refused.map((item: unknown) => {
      const reason = typeof item === 'object' && item !== null && 'reason' in item ? item.reason : null;
      if (!isAttachmentRefusal(reason) || typeof item !== 'object' || item === null || !('clearance' in item)) {
        throw new Error('Unexpected attachment answer');
      }
      return { entry: namedEntryOf(item.clearance), reason };
    }),
  };
}

function namedEntryOf(value: unknown): NamedEntry {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Unexpected attachment answer');
  }
  const { id, policy, source } = value as Record<string, unknown>; // SAFETY: object checked above
  if (typeof id !== 'string' || typeof policy !== 'string' || !isClearanceSource(source)) {
    throw new Error('Unexpected attachment answer');
  }
  return { id, policy, source };
}

function isAttachmentRefusal(value: unknown): value is AttachmentRefusal {
  const refusals: readonly unknown[] = ATTACHMENT_REFUSALS;
  return refusals.includes(value);
}
