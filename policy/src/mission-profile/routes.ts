import type { FastifyInstance, FastifyRequest } from 'fastify';
import { accessDecision } from '../access.ts';
import { holdsSecret } from '../bearer.ts';
import { callerEmail } from '../caller.ts';
import type { ClearanceTerms } from '../directory/clearance.ts';
import type { DesignatedLabel } from '../label-codec.ts';
import type { Label } from '../labels.ts';
import type { SecurityPolicy } from '../spif/model.ts';
import type { MissionProfiles, ProfileInForce } from './registry.ts';
import { holdsContextValue } from './spaces.ts';

// The routes through which the portal imports mission profiles and shows
// those in force, which only the portal may call, with the administration
// secret. The portal keeps the page to administrators and journals each
// import and each refusal. Beside them, the open missions that each person's
// clearance gives them, for the panel and the portal, which call with the
// client secret.

// What the routes need of the service besides the profiles.
export interface MissionProfileRoutes {
  // Shared with the portal, which alone imports profiles, as it administers
  // the clearance directory.
  administrationSecret: string | null;
  // The valid label an originator label designates, under the policy it
  // names with that identifier, as the service reads every label.
  designatedLabel: (designated: DesignatedLabel) => { ok: true; policy: SecurityPolicy; label: Label } | { ok: false; error: string };
  // What the caller may read under each policy, held or derived, looked up
  // once a request.
  callerClearances: (request: FastifyRequest) => (policy: SecurityPolicy) => Promise<ClearanceTerms | null>;
  // The clearance the caller holds under each policy, looked up once a
  // request, from which alone the missions open to them come (ADR 0025).
  callerHeldClearances: (request: FastifyRequest) => (policy: SecurityPolicy) => Promise<ClearanceTerms | null>;
}

export function registerMissionProfiles(app: FastifyInstance, profiles: MissionProfiles | null, routes: MissionProfileRoutes): void {
  // The open missions whose context value the caller's clearance holds,
  // under the policy that governs each; none while the service imports no
  // profile.
  app.get('/missions', async (request) => {
    const clearanceUnder = routes.callerHeldClearances(request);
    const missions = [];
    for (const mission of profiles?.openMissions() ?? []) {
      const { policy, terms } = mission.governing;
      if (holdsContextValue(await clearanceUnder(policy), mission)) {
        missions.push({ id: mission.id, name: mission.name, policy: policy.name, context: terms.context, release: terms.release });
      }
    }
    return { missions };
  });

  app.register(
    async (scope) => {
      scope.addHook('onRequest', async (request, reply) => {
        if (profiles === null) {
          return reply.code(503).send({ error: 'This service imports no mission profile: it needs the trust anchors of both roles and the clearance directory' });
        }
        if (routes.administrationSecret === null || !holdsSecret(request, routes.administrationSecret)) {
          return reply.code(403).send({ error: 'Mission profiles are imported through the portal only' });
        }
        return undefined;
      });

      scope.post('/profiles', async (request, reply) => {
        const profile = typeof request.body === 'object' && request.body !== null && 'profile' in request.body ? request.body.profile : null;
        if (typeof profile !== 'string') {
          return reply.code(400).send({ error: 'Expected { profile: "<the profile, as XML>" }' });
        }
        const by = callerEmail(request);
        const result = await requireProfiles(profiles).import(profile, by);
        if (!result.ok) {
          request.log.info({ by, mission: result.mission, version: result.version, signers: result.signers, reason: result.reason }, 'Mission profile refused');
          return reply.code(422).send({ error: result.reason, mission: result.mission, version: result.version, signers: result.signers });
        }
        request.log.info({ by, mission: result.mission, version: result.version, signers: result.signers }, 'Mission profile imported');
        return reply.code(201).send({ mission: result.mission, version: result.version, signers: result.signers });
      });

      // The profiles in force, and the missions without one with the reason,
      // whose label the caller's clearance allows, under its policy, which
      // the service must load; and how many others there are.
      scope.get('/profiles', async (request) => {
        const clearanceUnder = routes.callerClearances(request);
        const mayRead = async (label: DesignatedLabel | null): Promise<boolean> => {
          const designated = label === null ? null : routes.designatedLabel(label);
          return designated?.ok === true && accessDecision(designated.policy, await clearanceUnder(designated.policy), designated.label);
        };
        const shown = [];
        const withoutProfile = [];
        let hidden = 0;
        for (const inForce of requireProfiles(profiles).inForce()) {
          if (await mayRead(inForce.label)) {
            const { record, header, signers, fields } = inForce;
            shown.push({ mission: record.mission, version: record.version, name: header.name, state: header.state, signers, fields });
          } else {
            hidden += 1;
          }
        }
        for (const { record, reason, label } of requireProfiles(profiles).withoutProfile()) {
          if (await mayRead(label)) {
            withoutProfile.push({ mission: record.mission, version: record.version, reason });
          } else {
            hidden += 1;
          }
        }
        return { profiles: shown, withoutProfile, hidden };
      });
    },
    { prefix: '/missions' },
  );
}

// The hook has checked it already; the types cannot tell.
function requireProfiles(profiles: MissionProfiles | null): MissionProfiles {
  if (profiles === null) {
    throw new Error('This service imports no mission profile');
  }
  return profiles;
}
