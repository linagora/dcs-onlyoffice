import type { FastifyInstance, FastifyRequest } from 'fastify';
import { accessDecision } from '../access.ts';
import type { DesignatedLabel } from '../adatp4774.ts';
import { holdsSecret } from '../bearer.ts';
import { callerEmail } from '../caller.ts';
import type { ClearanceTerms } from '../directory/clearance.ts';
import type { Label } from '../labels.ts';
import type { SecurityPolicy } from '../spif/model.ts';
import type { MissionProfiles, ProfileInForce } from './registry.ts';

// The routes through which the portal imports mission profiles and shows
// those in force, which only the portal may call, with the administration
// secret. The portal keeps the page to administrators and journals each
// import and each refusal.

// What the routes need of the service besides the profiles.
export interface MissionProfileRoutes {
  // Shared with the portal, which alone imports profiles, as it administers
  // the clearance directory.
  administrationSecret: string | null;
  // The valid label an originator label designates, under the policy it
  // names with that identifier, as the service reads every label.
  designatedLabel: (designated: DesignatedLabel) => { ok: true; policy: SecurityPolicy; label: Label } | { ok: false; error: string };
  callerClearance: (request: FastifyRequest, policy: SecurityPolicy) => Promise<ClearanceTerms | null>;
}

export function registerMissionProfiles(app: FastifyInstance, profiles: MissionProfiles | null, routes: MissionProfileRoutes): void {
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

      // The profiles in force whose label the caller's clearance allows,
      // and how many others there are.
      scope.get('/profiles', async (request) => {
        const shown = [];
        let hidden = 0;
        for (const inForce of requireProfiles(profiles).inForce()) {
          if (await mayRead(request, inForce, routes)) {
            const { record, header, signers, fields } = inForce;
            shown.push({ mission: record.mission, version: record.version, name: header.name, state: header.state, signers, fields });
          } else {
            hidden += 1;
          }
        }
        return { profiles: shown, hidden };
      });
    },
    { prefix: '/missions' },
  );
}

// Whether the caller's clearance allows the profile's label, under its
// policy, which the service must hold.
async function mayRead(request: FastifyRequest, { label }: ProfileInForce, routes: MissionProfileRoutes): Promise<boolean> {
  if (label === null) {
    return false;
  }
  const designated = routes.designatedLabel(label);
  return designated.ok && accessDecision(designated.policy, await routes.callerClearance(request, designated.policy), designated.label);
}

// The hook has checked it already; the types cannot tell.
function requireProfiles(profiles: MissionProfiles | null): MissionProfiles {
  if (profiles === null) {
    throw new Error('This service imports no mission profile');
  }
  return profiles;
}
