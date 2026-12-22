import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { forbidden, NO_FRAMING } from './administration.ts';
import { isAdministrator } from './auth/administrators.ts';
import { requireSession } from './auth/routes.ts';
import type { UserIdentity } from './auth/sessions.ts';
import { type Journal, journalPerson } from './journal.ts';
import { type MissionProfileView, type MissionsView, type MissionWithoutProfileView, type PageNotice, renderMissionsPage } from './pages.ts';
import type { PolicyService } from './policy-service.ts';

// A profile is a few dozen kilobytes; its trust anchors make the most of it.
const PROFILE_LIMIT_BYTES = 1024 * 1024;

export interface MissionAdminDeps {
  policyService: PolicyService;
  portalPublicUrl: string;
  // Shared with the policy service, which imports profiles for the portal
  // only, as it serves it the clearance directory's administration.
  administrationSecret: string;
  journal: Journal;
}

interface ImportAnswer {
  mission: string | null;
  version: number | null;
  signers: Record<string, string> | null;
  error: string | null;
}

// Administrators import mission profiles, which the policy service verifies,
// and see the profile in force of each mission their clearance allows. Every
// import and every refusal goes into the journal, with the mission, the
// version, the signers or the reason.
export function registerMissionAdmin(app: FastifyInstance, deps: MissionAdminDeps): void {
  app.register(async (scope) => {
    await scope.register(multipart, { limits: { fileSize: PROFILE_LIMIT_BYTES, files: 1 } });

    scope.get<{ Querystring: { imported?: unknown } }>('/admin/missions', async (request, reply) => {
      const { user } = requireSession(request);
      if (!isAdministrator(user)) {
        return forbidden(reply);
      }
      const imported = typeof request.query.imported === 'string' ? request.query.imported : null;
      return sendPage(reply, user, deps, { saved: imported, error: null }, 200);
    });

    scope.post('/admin/missions', async (request, reply) => {
      const { user } = requireSession(request);
      // The session cookie is SameSite=Lax, which a sibling host of the same
      // domain still receives with a form: only the portal's own page may write.
      if (request.headers.origin !== deps.portalPublicUrl || !isAdministrator(user)) {
        return forbidden(reply);
      }
      let profile: Buffer | null = null;
      try {
        for await (const part of request.parts()) {
          if (part.type === 'file' && part.fieldname === 'profile') {
            profile = await part.toBuffer();
          } else if (part.type === 'file') {
            part.file.resume();
          }
        }
      } catch (error: unknown) {
        if (error instanceof scope.multipartErrors.RequestFileTooLargeError) {
          return sendPage(reply, user, deps, { saved: null, error: `The profile is larger than ${PROFILE_LIMIT_BYTES / 1024} KB.` }, 413);
        }
        throw error;
      }
      if (profile === null || profile.length === 0) {
        return sendPage(reply, user, deps, { saved: null, error: 'Choose a mission profile file.' }, 400);
      }
      const response = await deps.policyService.call('/missions/profiles', {
        method: 'POST',
        body: { profile: profile.toString('utf8') },
        user,
        routeSecret: deps.administrationSecret,
      });
      // 503: the policy service imports no profile, which the page says.
      if (response.status === 503) {
        return sendPage(reply, user, deps, { saved: null, error: 'This instance imports no mission profile.' }, 503);
      }
      // Only an import or a refusal goes into the journal; any other answer
      // is a fault, which the error handler reports.
      if (response.status !== 201 && response.status !== 422) {
        throw new Error(`The policy service answered ${response.status} to an import of a mission profile`);
      }
      const answer = importAnswerOf(await response.json());
      const fields = { mission: answer.mission, version: answer.version, signers: answer.signers };
      if (response.status === 201) {
        deps.journal.record({
          category: 'mission',
          level: 'info',
          message: 'Mission profile imported',
          documentId: null,
          fields,
          people: [journalPerson('author', user)],
        });
        return reply.redirect(`/admin/missions?imported=${encodeURIComponent(`Version ${answer.version} of the profile of mission ${answer.mission} imported.`)}`, 303);
      }
      deps.journal.record({
        category: 'mission',
        level: 'warn',
        message: 'Mission profile refused',
        documentId: null,
        fields: { ...fields, reason: answer.error },
        people: [journalPerson('author', user)],
      });
      return sendPage(reply, user, deps, { saved: null, error: `The profile was not imported: ${answer.error ?? 'the policy service gave no reason'}` }, 422);
    });
  });
}

async function sendPage(reply: FastifyReply, user: UserIdentity, deps: MissionAdminDeps, notice: PageNotice, status: number): Promise<FastifyReply> {
  const response = await deps.policyService.call('/missions/profiles', { user, routeSecret: deps.administrationSecret });
  // 503: the policy service imports no profile.
  const shown = response.status === 503 ? null : missionsOf(response.status, await response.json());
  return reply.code(status).header('Content-Security-Policy', NO_FRAMING).type('text/html; charset=utf-8').send(renderMissionsPage(user, shown, notice));
}

function missionsOf(status: number, body: unknown): MissionsView {
  if (status !== 200 || typeof body !== 'object' || body === null || !('profiles' in body) || !('withoutProfile' in body) || !('hidden' in body)) {
    throw new Error(`The policy service answered ${status} for the mission profiles`);
  }
  const { profiles, withoutProfile, hidden } = body;
  if (!Array.isArray(profiles) || !profiles.every(isProfileView) || !Array.isArray(withoutProfile) || !withoutProfile.every(isWithoutProfileView) || typeof hidden !== 'number') {
    throw new Error('Unexpected mission profiles');
  }
  return { profiles, withoutProfile, hidden };
}

function isWithoutProfileView(value: unknown): value is MissionWithoutProfileView {
  return (
    typeof value === 'object' &&
    value !== null &&
    'mission' in value &&
    typeof value.mission === 'string' &&
    'version' in value &&
    typeof value.version === 'number' &&
    'reason' in value &&
    typeof value.reason === 'string'
  );
}

function isProfileView(value: unknown): value is MissionProfileView {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const view = value as Record<string, unknown>; // SAFETY: object checked above
  const signers = signersOf(view.signers);
  return (
    ['mission', 'name', 'state'].every((field) => typeof view[field] === 'string') &&
    typeof view.version === 'number' &&
    signers !== null &&
    typeof signers['mission authority'] === 'string' &&
    typeof signers['endorsing authority'] === 'string' &&
    Array.isArray(view.fields) &&
    view.fields.every((field: unknown) => typeof field === 'object' && field !== null && 'path' in field && typeof field.path === 'string' && 'value' in field && typeof field.value === 'string')
  );
}

// The signers by role, each named as a text, null for anything else.
function signersOf(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.values(value).every((name: unknown) => typeof name === 'string')) {
    return null;
  }
  return value as Record<string, string>; // SAFETY: an object whose every value is a text, checked above
}

// What the policy service answered to an import, as the journal records it:
// for a refusal, whom the signatures say signed, unverified.
function importAnswerOf(body: unknown): ImportAnswer {
  const field = (name: string): unknown => (typeof body === 'object' && body !== null && name in body ? (body as Record<string, unknown>)[name] : null); // SAFETY: object checked
  const mission = field('mission');
  const version = field('version');
  const error = field('error');
  return {
    mission: typeof mission === 'string' ? mission : null,
    version: typeof version === 'number' ? version : null,
    signers: signersOf(field('signers')),
    error: typeof error === 'string' ? error : null,
  };
}
