import { randomUUID } from 'node:crypto';
import type { KeySigner } from '@dcs/pkcs11';
import { fastify, type FastifyInstance, type FastifyRequest } from 'fastify';
import { accessDecision, clearanceBounds } from './access.ts';
import { readAlternativeLabel, writeAlternativeLabel, xmlLabelCodec } from './adatp4774.ts';
import { alternativesOf, type DocumentLabels, type ReleasePlace, releaseTargets } from './alternative-labels.ts';
import { DEFAULT_DOCUMENT_PARTS, serializeDocumentBinding } from './adatp4778.ts';
import { registerErrorHandler } from './errors.ts';
import { algorithmSettingFrom } from './algorithms.ts';
import { type BindingSigner, type BindingTrust, certificateNameOf } from './binding-signature.ts';
import { DEFAULT_LABEL_SYNTAX, labelStatement, type LabelSyntax, readBoundLabel, statementsOfElement } from './bound-labels.ts';
import { callerEmail, callerIsAdministrator, callerSubjectIdentifier } from './caller.ts';
import { HEALTH_ROUTE, registerCallerCheck } from './callers.ts';
import { registerDirectoryAdministration } from './directory/administration.ts';
import { type ClearanceTerms, type ClearanceTermsRequest, clearanceChoicesOf, readClearanceTerms } from './directory/clearance.ts';
import { currentClearanceOf, currentHeldClearanceOf } from './directory/lookup.ts';
import { type ClearanceDirectoryOptions, prepareClearanceDirectory } from './directory/seed.ts';
import {
  defaultLabelOf,
  enumerateValidLabels,
  type Label,
  type LabelCategory,
  labelCode,
  type LabelRequest,
  namedParts,
  parseLabelCode,
  policyNameOfCode,
  validateLabel,
} from './labels.ts';
import { loadLabelMapping, mappedSensitivityLabel } from './label-mapping.ts';
import { allBounds, type LabelParts, labelRulesOf } from './label-rules.ts';
import { type LabelOffer, labelStep, type NamedChoices, partsOf } from './label-steps.ts';
import { type Marking, renderMarking } from './marking.ts';
import { isStringList, readField, readTextField, unknownArray } from './guards.ts';
import { registerLabelAssertions } from './label-assertion.ts';
import { type DesignatedLabel, type LabelDates, type LabelMetadata, type Originator, reviewDateFor } from './label-codec.ts';
import { type MissionProfileOptions, MissionProfiles, type OpenMission } from './mission-profile/registry.ts';
import { registerMissionProfiles } from './mission-profile/routes.ts';
import {
  holdsContextValue,
  type LabelRole,
  offeredFor,
  openMissionOf,
  placeBounds,
  type PlaceRefusal,
  type PolicyLabel,
  placeRefusal,
  requestedMission,
} from './mission-profile/spaces.ts';
import type { PackageKind } from './opc.ts';
import { deriveOpentdfState, labelAttributes } from './opentdf.ts';
import { acceptPackages, type AlternativesOf, type DocumentLabelOf, registerPackageSignatures } from './package-signing.ts';
import {
  computeDocumentLabel,
  type DocumentLabelResult,
  isMoreRestrictive,
  raisingBounds,
  requireClearPartsForNationalContexts,
  requireRollupIndicators,
  type RollupRule,
} from './rollup.ts';
import type { SecurityPolicy } from './spif/model.ts';
import { governingPolicyOf } from './governing-policy.ts';
import { policyNamed } from './spif/lookup.ts';
import { PortionLocks, registerPortionLocks } from './portion-locks.ts';
import type { MappedSensitivityLabel } from './sensitivity-label.ts';
import { distinguishedNameOf, labelAuthorityTrust } from './signature-trust.ts';
import { loadPolicies } from './spif/reader.ts';
import { registerReleases } from './releases.ts';
import { registerSealedCopies } from './sealed-copies.ts';
import { type ReadLabel, registerUploads } from './uploads.ts';

const DEFAULT_PORTION_LOCK_LEASE_MS = 5 * 60 * 1000;
// How often the certificate statuses fetched are checked for those due to be
// fetched again.
const STATUS_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export interface PolicyServerOptions {
  spifDirectory: string;
  // The secret that the service's clients, the portal and the provisioning
  // job, send with every call but the health check's.
  clientSecret: string;
  clearanceDirectory?: ClearanceDirectoryOptions;
  // Shared with the portal, which alone administers the clearance directory
  // and imports mission profiles.
  directoryAdministrationSecret?: string;
  // Where mission profiles are kept, and the anchors and revocation lists
  // their signatures are verified with; imported only with the clearance
  // directory, which decides who sees the profile in force.
  missionProfiles?: MissionProfileOptions;
  // The label authority's two keys, with their certificates: the P-384 key
  // that signs document label bindings, and the P-256 key that signs bound
  // labels, of portions and sealed copies (ADR 0013); and every certificate
  // their token keeps, as PEM, through which certification paths go. With
  // them, the secret the portal holds to ask for signatures; the
  // certificates of the trust anchors, and the revocation lists of the
  // anchors and of the authorities the token keeps, as PEM, one after the
  // other. Without trust anchors, the binding signing certificate alone is
  // trusted. The previous certificates of the key that signs bound labels,
  // as PEM, one after the other, still check the bound labels they signed.
  // A revocation list is trusted up to its next update, and up to
  // `statusMaxAgeMs` after it was issued when given. Unless `fetchStatuses`
  // is false, the status of a certificate is also fetched from the
  // distribution points and the OCSP responders it names.
  bindingSignature?: {
    signer: KeySigner;
    boundLabelSigner: KeySigner;
    tokenCertificates?: readonly string[];
    secret: string;
    trustAnchors?: string;
    revocationLists?: string;
    previousCertificates?: string;
    statusMaxAgeMs?: number | null;
    fetchStatuses?: boolean;
  };
  // The algorithm setting, as JSON, which narrows the algorithms that sign
  // bindings and those accepted in them; without it, Version 2's tables
  // hold. One it refuses stops the service from starting, whether it signs
  // or not.
  algorithms?: string;
  markingLanguage?: string;
  reviewPeriodYears?: number;
  rollupRule?: RollupRule;
  // How long a portion lock lasts unless its holder renews it.
  portionLockLeaseMs?: number;
  // The label mapping of a Microsoft 365 tenant, which gives each stored
  // document its sensitivity label; without it, none is written.
  labelMappingFile?: string;
  // The IdP group of administrators, which the portal and OpenTDF's
  // authorization also name: dcs-maquette-admin, the standalone IdP's, unless
  // the deployment registers another.
  administratorsGroup?: string;
  // The policy that governs outside missions (ADR 0025), which a service that
  // loads several policies needs; the only one loaded otherwise.
  governingPolicy?: string;
  now?: () => Date;
  // Whether the service logs, or where it writes its log lines, as JSON.
  logger?: boolean | { stream: { write(line: string): void } };
}

export interface LabelView {
  code: string;
  policy: string;
  classification: string;
  categories: LabelCategory[];
  marking: Marking;
}

type LabelViews = { ok: true; views: LabelView[] } | { ok: false; error: string };

type PolicyLabelLookup = ({ ok: true } & PolicyLabel) | { ok: false; error: string };

// The labels a caller may give, whether those that would lower the one in
// force are left out of them, and which labels their clearance allows.
interface CallerOffer extends LabelOffer {
  raisingOnly: boolean;
  readable: (label: Label) => boolean;
}

// What a label is chosen for: its role in a document, or the base label of
// an uploaded file, which plays that role, but which the uploader's clearance
// must allow, as a portion's label, and which nothing chooses in advance for
// a file that carries no label. A question names it `role`, as the panel's
// questions always did.
type LabelPurpose = LabelRole | 'upload';

interface PolicyParams {
  policy: string;
}

interface LanguageQuery {
  lang?: string;
}

// Unchecked input: a repeated parameter arrives as an array.
interface MissionQuery {
  mission?: unknown;
}

export async function buildPolicyServer(options: PolicyServerOptions): Promise<FastifyInstance> {
  const algorithms = algorithmSettingFrom(options.algorithms ?? '').bindingSignatures;
  const policies = await loadPolicies(options.spifDirectory);
  const governing = governingPolicyOf(policies, options.governingPolicy ?? null);
  const defaultLanguage = options.markingLanguage ?? 'en';
  const reviewPeriodYears = options.reviewPeriodYears ?? 5;
  const now = options.now ?? ((): Date => new Date());
  const rollupRule = options.rollupRule ?? 'clear-parts';
  requireRollupIndicators(policies, rollupRule);
  requireClearPartsForNationalContexts(policies, rollupRule);
  const defaultLabels = new Map(policies.map((policy) => [policy, defaultLabelOf(policy)]));
  const administratorsGroup = options.administratorsGroup ?? 'dcs-maquette-admin';
  // Each request is known by a random identifier, which an error's answer
  // gives and the log holds.
  const app = fastify({ logger: options.logger ?? false, genReqId: () => randomUUID() });
  registerErrorHandler(app);
  registerCallerCheck(app, {
    client: options.clientSecret,
    signing: options.bindingSignature?.secret ?? null,
    administration: options.directoryAdministrationSecret ?? null,
  });
  const { clearanceDirectory } = options;
  if (clearanceDirectory !== undefined) {
    app.log.info(await prepareClearanceDirectory(clearanceDirectory, policies), 'Clearance directory ready');
    app.addHook('onClose', async () => {
      await clearanceDirectory.store.close();
    });
  }
  // Profiles are kept beside the clearance directory, which decides who may
  // read the profile in force.
  const missionProfiles = options.missionProfiles === undefined || clearanceDirectory === undefined ? null : new MissionProfiles(options.missionProfiles, policies, now, app.log);
  if (missionProfiles !== null) {
    await missionProfiles.prepare();
    app.addHook('onClose', async () => {
      await missionProfiles.close();
    });
  }

  const findPolicy = (name: string): SecurityPolicy | null => policyNamed(policies, name);

  // The label a code designates, under the policy the code names.
  const labelOfCode = (code: string): { policy: SecurityPolicy; label: Label } | null => {
    for (const policy of policies) {
      const label = labelFromCode(policy, code);
      if (label !== null) {
        return { policy, label };
      }
    }
    return null;
  };

  // A mapping pairs labels of the security policy without informative
  // categories, which no sensitivity label reflects (ADR 0005).
  const labelMapping =
    options.labelMappingFile === undefined
      ? null
      : await loadLabelMapping(options.labelMappingFile, (code) => {
          const found = labelOfCode(code);
          if (found === null) {
            return { ok: false, problem: 'is no label of the security policy' };
          }
          return found.label.categories.some(isInformative)
            ? { ok: false, problem: 'has an informative category, which sensitivity labels leave out' }
            : { ok: true, code: labelCode(found.policy, found.label) };
        });

  // What the label mapping gives a document label, null without a mapping.
  const sensitivityLabelOf = (code: string | null): MappedSensitivityLabel | null => {
    if (labelMapping === null) {
      return null;
    }
    const found = code === null ? null : labelOfCode(code);
    if (found === null) {
      return { tenant: labelMapping.tenant, label: null };
    }
    return mappedSensitivityLabel(labelMapping, labelCode(found.policy, withoutInformativeCategories(found.label)));
  };

  // The default label of a policy, null when it allows no label.
  const defaultLabelUnder = (policy: SecurityPolicy): Label | null => defaultLabels.get(policy) ?? null;

  // The label under which a document without a base label counts, as the panel
  // shows it: the default label of the policy that governs outside missions.
  const defaultLabelOfGoverningPolicy = (): PolicyLabel | null => {
    const label = defaultLabelUnder(governing);
    return label === null ? null : { policy: governing, label };
  };

  // The views of a policy's valid labels.
  const labelViews = (policy: SecurityPolicy, language: string): LabelViews => {
    const enumeration = enumerateValidLabels(policy);
    return enumeration.ok ? { ok: true, views: enumeration.labels.map((label) => toView(policy, label, language)) } : enumeration;
  };

  // The originator of a label and its dates: those it keeps, or created now.
  const labelMetadata = (originator: Originator | null, keptDates: LabelDates | null = null): LabelMetadata => {
    const creationDateTime = now();
    return { ...(keptDates ?? { creationDateTime, reviewDateTime: reviewDateFor(creationDateTime, reviewPeriodYears) }), originator };
  };

  // The caller, as the originator of a label they ask for.
  const callerAsOriginator = (request: FastifyRequest): Originator | null => {
    const email = callerEmail(request);
    return email === null ? null : { idType: 'rfc822Name', name: email };
  };

  // The policy a label names, with that identifier when it gives one; null
  // for another policy, one with the same name among them.
  const namedPolicy = (name: string, uri: string | null): SecurityPolicy | null => {
    const policy = findPolicy(name);
    return policy !== null && (uri === null || uri === `urn:oid:${policy.oid}`) ? policy : null;
  };

  // The valid label an originator label designates, under the policy it names
  // with that identifier.
  const designatedLabel = (designated: DesignatedLabel): PolicyLabelLookup => {
    const policy = namedPolicy(designated.policy, designated.policyUri);
    if (policy === null) {
      return { ok: false, error: `No policy ${designated.policy} with that identifier` };
    }
    const validation = validateLabel(policy, designated.request);
    return validation.valid ? { ok: true, policy, label: validation.label } : { ok: false, error: validation.errors.join('; ') };
  };

  // The document label that a base label and portion labels give under a
  // policy, as the panel computes it; the base label is null when its code
  // designates no valid label.
  const documentLabelUnder = (policy: SecurityPolicy, base: Label | null, portionCodes: readonly string[]): DocumentLabelResult => {
    const portions = portionCodes.map((code) => labelFromCode(policy, code));
    if (base === null || portions.some((portion) => portion === null)) {
      return { ok: false, error: 'Every label code must designate a valid label' };
    }
    return computeDocumentLabel(policy, base, portions.filter((portion): portion is Label => portion !== null), rollupRule);
  };

  app.get(HEALTH_ROUTE, async () => ({ status: 'ok' }));

  // What the caller may read now under a policy, null for nothing: the
  // clearance they hold under it, or else those derived for them under it
  // (ADR 0025). The directory knows the caller by the issuer and subject of
  // their identity.
  const callerClearance = async (request: FastifyRequest, policy: SecurityPolicy): Promise<ClearanceTerms | null> => {
    const caller = callerSubjectIdentifier(request);
    return clearanceDirectory === undefined || caller === null ? null : currentClearanceOf(clearanceDirectory.store, caller, policy, now());
  };

  // The clearance the caller holds now under a policy, from which alone the
  // missions open to them come: a derived clearance never holds a mission's
  // context value (ADR 0025).
  const callerHeldClearance = async (request: FastifyRequest, policy: SecurityPolicy): Promise<ClearanceTerms | null> => {
    const caller = callerSubjectIdentifier(request);
    return clearanceDirectory === undefined || caller === null ? null : currentHeldClearanceOf(clearanceDirectory.store, caller, policy.name, now());
  };

  // A lookup of the caller's clearance under each policy, read from the
  // directory once per policy however many labels are decided.
  const onceEach =
    (lookup: (request: FastifyRequest, policy: SecurityPolicy) => Promise<ClearanceTerms | null>) =>
    (request: FastifyRequest): ((policy: SecurityPolicy) => Promise<ClearanceTerms | null>) => {
      const known = new Map<string, Promise<ClearanceTerms | null>>();
      return async (policy) => {
        const clearance = known.get(policy.name) ?? lookup(request, policy);
        known.set(policy.name, clearance);
        return clearance;
      };
    };
  const callerClearances = onceEach(callerClearance);
  const callerHeldClearances = onceEach(callerHeldClearance);

  registerPortionLocks(
    app,
    new PortionLocks(options.portionLockLeaseMs ?? DEFAULT_PORTION_LOCK_LEASE_MS),
    async (request, codes) => {
      const clearanceUnder = callerClearances(request);
      return Promise.all(
        codes.map(async (code) => {
          const decided = labelOfCode(code);
          return decided === null ? null : accessDecision(decided.policy, await clearanceUnder(decided.policy), decided.label);
        }),
      );
    },
    now,
  );

  // The policies, each with its default label, and whether it governs
  // outside missions.
  app.get<{ Querystring: LanguageQuery }>('/policies', async (request) =>
    policies.map((policy) => {
      const label = defaultLabelUnder(policy);
      return {
        name: policy.name,
        oid: policy.oid,
        defaultLabel: label === null ? null : toView(policy, label, request.query.lang ?? defaultLanguage),
        governing: policy === governing,
      };
    }),
  );

  // What the provisioning job applies to OpenTDF.
  app.get<{ Params: PolicyParams }>('/policies/:policy/opentdf', async (request, reply) => {
    const policy = findPolicy(request.params.policy);
    if (policy === null) {
      return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
    }
    const derivation = deriveOpentdfState(policy, policies);
    return derivation.ok ? derivation.state : reply.code(422).send({ error: derivation.error });
  });

  app.get<{ Params: PolicyParams; Querystring: LanguageQuery }>('/policies/:policy/labels', async (request, reply) => {
    const policy = findPolicy(request.params.policy);
    if (policy === null) {
      return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
    }
    const views = labelViews(policy, request.query.lang ?? defaultLanguage);
    return views.ok ? views.views : reply.code(422).send({ error: views.error });
  });

  // The open mission for whose space the caller asks for labels of a policy,
  // to choose one or to bind it, with `?mission=`; null outside any mission.
  // The mission must be open to the caller, whose clearance holds its context
  // value, and the policy must govern it.
  const missionAskedFor = async (
    request: FastifyRequest<{ Querystring: MissionQuery }>,
    policy: SecurityPolicy,
  ): Promise<{ ok: true; mission: OpenMission | null } | { ok: false; status: 400 | 403 | 422; error: string }> => {
    const requested = requestedMission(request.query.mission);
    if (!requested.ok) {
      return { ok: false, status: 400, error: requested.error };
    }
    const { id } = requested;
    if (id === null) {
      return { ok: true, mission: null };
    }
    const mission = openMissionOf(missionProfiles?.openMissions() ?? [], id);
    if (mission === null || !holdsContextValue(await callerHeldClearance(request, mission.governing.policy), mission)) {
      return { ok: false, status: 403, error: `The mission ${id} is not open to you` };
    }
    if (mission.governing.policy !== policy) {
      return { ok: false, status: 422, error: `The mission ${id} is governed by ${mission.governing.policy.name}, not ${policy.name}` };
    }
    return { ok: true, mission };
  };

  // The syntax of the labels bound in the envelopes of a mission, open or
  // not, or in those of a document outside any mission when it is null: the
  // one that the mission's profile in force names (ADR 0028).
  const labelSyntaxOf = (mission: string | null): LabelSyntax => (mission === null ? null : missionProfiles?.labelSyntaxOf(mission)) ?? DEFAULT_LABEL_SYNTAX;

  // Why a document's labels cannot be those of a document of that mission's
  // space, or outside any mission when it is null (ADR 0022): its base label
  // when given, and its portion labels, by their codes. A code that
  // designates no valid label is left to the checks that refuse it.
  const placeRefusalOf = (mission: string | null, base: PolicyLabel | null, portionCodes: readonly string[]): PlaceRefusal | null =>
    placeRefusal(missionProfiles?.openMissions() ?? [], mission, base, portionCodes.flatMap((code) => labelOfCode(code) ?? []));

  // What the caller may give for that purpose in a document of the mission's
  // space, or outside any mission, instead of `current`, the label in force,
  // null when there is none: raising it only, since lowering it shows what it
  // covers to more readers, unless the caller is an administrator whose
  // clearance allows it; and, for a portion or an upload, only what the
  // caller's clearance allows.
  const offerFor = async (request: FastifyRequest, policy: SecurityPolicy, purpose: LabelPurpose, mission: OpenMission | null, current: Label | null): Promise<CallerOffer> => {
    const role: LabelRole = purpose === 'portion' ? 'portion' : 'base';
    const withinClearance = purpose !== 'base';
    const clearance = await callerClearance(request, policy);
    const readable = (label: Label): boolean => accessDecision(policy, clearance, label);
    const mayLower = current === null || (callerIsAdministrator(request, administratorsGroup) && readable(current));
    const raising = mayLower ? null : raisingBounds(policy, current);
    const rules = labelRulesOf(policy);
    // An author chooses no obsolete value, nor the rollup indicator, which
    // only a document label holds.
    const choosable = (label: Label): boolean => [...partsOf(policy, label).categories].every((category) => rules.categories.includes(category));
    const allows = (label: Label): boolean =>
      choosable(label) && (mayLower || !isMoreRestrictive(policy, current, label)) && (!withinClearance || readable(label)) && offeredFor(policy, mission, role, label, current);
    return {
      rules,
      bounds: allBounds([placeBounds(policy, mission, role), ...(withinClearance ? [clearanceBounds(policy, clearance)] : []), ...(raising === null ? [] : [raising])]),
      asItIs: current === null || !allows(current) ? null : partsOf(policy, current),
      allows,
      raisingOnly: raising !== null,
      readable,
    };
  };

  // The label in force for that purpose instead of `current`: the default
  // label, outside any mission, for a document without a base label or a
  // file that carries no label; a mission's space has none.
  const labelInForce = (policy: SecurityPolicy, purpose: LabelPurpose, mission: OpenMission | null, current: Label | null): Label | null =>
    purpose !== 'portion' && mission === null && current === null ? defaultLabelUnder(policy) : current;

  // What answers a question, a step's or one on whole labels: what the caller
  // may give for that purpose, in the place the request names, instead of the
  // label in force, which it gives too; or why the policy service cannot
  // answer.
  const offerOfQuestion = async (
    request: FastifyRequest<{ Querystring: MissionQuery }>,
    policy: SecurityPolicy,
    purpose: LabelPurpose,
    current: Label | null,
  ): Promise<{ ok: true; offer: CallerOffer; inForce: Label | null } | { ok: false; status: number; error: string }> => {
    if (purpose !== 'base' && clearanceDirectory === undefined) {
      return { ok: false, status: 503, error: 'The policy service keeps no clearance directory' };
    }
    const place = await missionAskedFor(request, policy);
    if (!place.ok) {
      return place;
    }
    const inForce = labelInForce(policy, purpose, place.mission, current);
    return { ok: true, offer: await offerFor(request, policy, purpose, place.mission, inForce), inForce };
  };

  // A label chosen step by step, whatever the number of categories (ADR
  // 0023): what the caller may still choose beside the choices so far, and
  // the label they form. Without choices, it starts from the label in force,
  // the default label for a document without a base label; from the label
  // an uploaded file carries; from the least restrictive one of its mission's
  // space, for a new document there; or from nothing, for a new portion and
  // a file that carries no label, whose label is chosen explicitly (ADR 0024).
  app.post<{ Params: PolicyParams; Querystring: LanguageQuery & MissionQuery }>('/policies/:policy/labels/steps', async (request, reply) => {
    const policy = findPolicy(request.params.policy);
    if (policy === null) {
      return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
    }
    const asked = readStepRequest(request.body);
    if (asked === null) {
      return reply.code(400).send({ error: `Expected { ${QUESTION_FIELDS}, choices: { classification: name or null, categories: [{ tagSet, values }] } or null }` });
    }
    const current = asked.current === null ? null : labelFromCode(policy, asked.current);
    if (asked.current !== null && current === null) {
      return reply.code(422).send({ error: `${asked.current} is not a valid label of ${policy.name}` });
    }
    const named = asked.choices === null ? null : namedParts(policy, asked.choices);
    if (named !== null && named.errors.length > 0) {
      return reply.code(422).send({ error: named.errors.join('; ') });
    }
    const answered = await offerOfQuestion(request, policy, asked.role, current);
    if (!answered.ok) {
      return reply.code(answered.status).send({ error: answered.error });
    }
    const { offer, inForce } = answered;
    const start = (): LabelParts | null => {
      if (asked.role === 'upload' && current === null) {
        return null;
      }
      if (inForce !== null) {
        return partsOf(policy, inForce);
      }
      return asked.role === 'base' ? offer.rules.leastRestrictive(offer.bounds) : null;
    };
    const chosen = named === null ? start() : { classification: named.classification, categories: new Set(named.selected.map(({ category }) => category)) };
    const language = request.query.lang ?? defaultLanguage;
    const step = labelStep(policy, offer, chosen ?? { classification: null, categories: new Set() }, language);
    return {
      ...step,
      label: step.label === null ? null : toView(policy, step.label, language),
      readable: step.label !== null && offer.readable(step.label),
      raisingOnly: offer.raisingOnly,
    };
  });

  // Whether the caller may give each of these whole labels, for the same
  // question as a step's, whatever the number of categories: the rules on
  // whole labels, which have the last word on the label a step forms. The
  // portal checks with it the base label of an upload (ADR 0024).
  app.post<{ Params: PolicyParams; Querystring: MissionQuery }>('/policies/:policy/labels/offered', async (request, reply) => {
    const policy = findPolicy(request.params.policy);
    if (policy === null) {
      return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
    }
    const asked = readOfferRequest(request.body);
    if (asked === null) {
      return reply.code(400).send({ error: `Expected { ${QUESTION_FIELDS}, codes: [label code] }` });
    }
    const current = asked.current === null ? null : labelFromCode(policy, asked.current);
    const invalid = [...(asked.current !== null && current === null ? [asked.current] : []), ...asked.codes.filter((code) => labelFromCode(policy, code) === null)];
    if (invalid.length > 0) {
      return reply.code(422).send({ error: invalid.map((code) => `${code} is not a valid label of ${policy.name}`).join('; ') });
    }
    const answered = await offerOfQuestion(request, policy, asked.role, current);
    if (!answered.ok) {
      return reply.code(answered.status).send({ error: answered.error });
    }
    return {
      offered: asked.codes.map((code) => {
        const label = labelFromCode(policy, code);
        return label !== null && answered.offer.allows(label);
      }),
    };
  });

  // Whether a new label, of a document's base label or of a portion, lowers
  // the previous one: a reader it allows may be refused the previous one. The
  // previous one is null for a document that had no base label, and counted
  // as the default label.
  app.post('/labels/lowering', async (request, reply) => {
    const toCode = readTextField(request.body, 'to');
    const fromCode = readField(request.body, 'from');
    if (toCode === null || (fromCode !== null && typeof fromCode !== 'string')) {
      return reply.code(400).send({ error: 'Expected { from: label code or null, to: label code }' });
    }
    const to = labelOfCode(toCode);
    if (to === null) {
      return reply.code(422).send({ error: `${toCode} is not a valid label` });
    }
    const from = fromCode === null ? defaultLabelUnder(to.policy) : labelFromCode(to.policy, fromCode);
    if (from === null) {
      return reply.code(422).send({ error: `${fromCode ?? 'The default label'} is not a valid label of ${to.policy.name}` });
    }
    return { lowering: isMoreRestrictive(to.policy, from, to.label) };
  });

  // Whether the caller may open documents with these base labels, which cover
  // their content in clear, and the labels decided; an invalid label is
  // refused.
  app.post<{ Querystring: LanguageQuery }>('/labels/decisions', async (request, reply) => {
    const codes = readCodeList(request.body);
    if (codes === null) {
      return reply.code(400).send({ error: 'Expected { codes: [label code or null] }' });
    }
    const language = request.query.lang ?? defaultLanguage;
    const clearanceUnder = callerClearances(request);
    const decisions = [];
    for (const code of codes) {
      const decided = code === null ? defaultLabelOfGoverningPolicy() : labelOfCode(code);
      if (decided === null) {
        decisions.push({ granted: false, label: null });
        continue;
      }
      const clearance = await clearanceUnder(decided.policy);
      decisions.push({ granted: accessDecision(decided.policy, clearance, decided.label), label: toView(decided.policy, decided.label, language) });
    }
    return { decisions };
  });

  app.post<{ Params: PolicyParams; Querystring: LanguageQuery }>(
    '/policies/:policy/labels/validate',
    async (request, reply) => {
      const policy = findPolicy(request.params.policy);
      if (policy === null) {
        return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
      }
      const labelRequest = parseLabelRequest(request.body);
      if (labelRequest === null) {
        return reply.code(400).send({ error: 'Expected { classification, categories: [{ tagSet, values }] }' });
      }
      const validation = validateLabel(policy, labelRequest);
      if (!validation.valid) {
        return validation;
      }
      return { valid: true, label: toView(policy, validation.label, request.query.lang ?? defaultLanguage) };
    },
  );

  // The label of a portion, which names the caller as its originator: in XML,
  // as the file holds it in clear, and as the statement that binds it to the
  // portion's envelope, in the syntax of the mission that `?mission=` names,
  // with the same dates (ADR 0028).
  app.post<{ Params: PolicyParams; Querystring: LanguageQuery & MissionQuery }>(
    '/policies/:policy/labels/adatp4774',
    async (request, reply) => {
      const policy = findPolicy(request.params.policy);
      if (policy === null) {
        return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
      }
      const code = readCode(request.body);
      if (code === null) {
        return reply.code(400).send({ error: 'Expected { code }' });
      }
      const labelRequest = parseLabelCode(policy, code);
      const validation = labelRequest === null ? null : validateLabel(policy, labelRequest);
      if (validation === null || !validation.valid) {
        return reply.code(422).send({ error: `${code} is not a valid label of ${policy.name}` });
      }
      const place = await missionAskedFor(request, policy);
      if (!place.ok) {
        return reply.code(place.status).send({ error: place.error });
      }
      const { label } = validation;
      const metadata = labelMetadata(callerAsOriginator(request));
      return {
        xml: xmlLabelCodec.write(policy, label, metadata),
        statement: labelStatement(labelSyntaxOf(place.mission?.id ?? null), policy, label, metadata),
        label: toView(policy, label, request.query.lang ?? defaultLanguage),
      };
    },
  );

  // The label that an originator label designates, under the policy it names,
  // such as the label bound to an envelope, which the panel compares with the
  // label in clear. It may be in any syntax of a bound label: `xml` is the
  // name that the panels opened before there was a second one send it under.
  app.post<{ Querystring: LanguageQuery }>('/labels/parse', async (request, reply) => {
    const xml = readTextField(request.body, 'xml');
    const designated = xml === null ? null : readBoundLabel(xml);
    if (designated === null) {
      return reply.code(400).send({ error: 'Expected { xml } holding an ADatP-4774 originator label' });
    }
    const found = designatedLabel(designated);
    if (!found.ok) {
      return reply.code(422).send({ error: found.error });
    }
    return { label: toView(found.policy, found.label, request.query.lang ?? defaultLanguage) };
  });

  // The attribute values an envelope carries for a label.
  app.post<{ Params: PolicyParams }>('/policies/:policy/labels/attributes', async (request, reply) => {
    const policy = findPolicy(request.params.policy);
    if (policy === null) {
      return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
    }
    const code = readCode(request.body);
    if (code === null) {
      return reply.code(400).send({ error: 'Expected { code }' });
    }
    const label = labelFromCode(policy, code);
    if (label === null) {
      return reply.code(422).send({ error: `${code} is not a valid label of ${policy.name}` });
    }
    const attributes = labelAttributes(policy, policies, label);
    return attributes.ok ? { attributes: attributes.attributes } : reply.code(422).send({ error: attributes.error });
  });

  // Whether a clearance lets its holder read a label.
  app.post<{ Params: PolicyParams }>('/policies/:policy/access-decision', async (request, reply) => {
    const policy = findPolicy(request.params.policy);
    if (policy === null) {
      return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
    }
    const body = readDecisionRequest(request.body);
    if (body === null) {
      return reply.code(400).send({ error: 'Expected { code, clearance: { classification, categories: ["<tag set>:<category>"] } or null }' });
    }
    const label = labelFromCode(policy, body.code);
    if (label === null) {
      return reply.code(422).send({ error: `${body.code} is not a valid label of ${policy.name}` });
    }
    let terms: ClearanceTerms | null = null;
    if (body.clearance !== null) {
      const read = readClearanceTerms(policy, body.clearance);
      if (!read.ok) {
        return reply.code(422).send({ error: read.error });
      }
      terms = read.terms;
    }
    return { granted: accessDecision(policy, terms, label) };
  });

  // What a clearance under the policy can hold, for the administration page.
  app.get<{ Params: PolicyParams; Querystring: LanguageQuery }>('/policies/:policy/clearance-choices', async (request, reply) => {
    const policy = findPolicy(request.params.policy);
    return policy === null
      ? reply.code(404).send({ error: `Unknown policy ${request.params.policy}` })
      : clearanceChoicesOf(policy, request.query.lang ?? defaultLanguage);
  });

  // The code of the label an ADatP-4774 originator label element designates,
  // or why it designates none: it names another policy, or no valid label of
  // the policy it names.
  const labelOfXml = (xml: string): ReadLabel => {
    const designated = xmlLabelCodec.read(xml);
    if (designated !== null && namedPolicy(designated.policy, designated.policyUri) === null) {
      return { ok: false, refusal: 'foreign-label' };
    }
    const found = designated === null ? null : designatedLabel(designated);
    return found?.ok === true ? { ok: true, code: labelCode(found.policy, found.label) } : { ok: false, refusal: 'invalid-label' };
  };

  // The place of a document of that mission's space, or outside missions when
  // it is null, as its releases see it; null for a mission that is not open.
  const releasePlaceOf = (mission: string | null): ReleasePlace | null => {
    if (mission === null) {
      return { governing, missionReleasePolicies: null };
    }
    const open = openMissionOf(missionProfiles?.openMissions() ?? [], mission);
    return open === null ? null : { governing: open.governing.policy, missionReleasePolicies: open.releasePolicies };
  };

  // The labels of a document, from its base label, as the panel counts one
  // without, its portion labels and its originator label; null when one
  // designates no valid label of the base label's policy.
  const documentLabelsOf = (baseCode: string | null, portionCodes: readonly string[], documentLabelXml: string): DocumentLabels | null => {
    const base = baseCode === null ? defaultLabelOfGoverningPolicy() : labelOfCode(baseCode);
    const designated = xmlLabelCodec.read(documentLabelXml);
    const document = designated === null ? null : designatedLabel(designated);
    const portions = base === null ? [] : portionCodes.map((code) => labelFromCode(base.policy, code));
    if (base === null || document === null || !document.ok || document.policy !== base.policy || portions.some((portion) => portion === null)) {
      return null;
    }
    return { policy: base.policy, document: document.label, base: base.label, portions: portions.filter((portion): portion is Label => portion !== null) };
  };

  // The dates of a stored document label, while the document label stays the
  // one it designates: CreationDateTime records when the label was set, and
  // the review it plans can come (ADatP-4774 Appendix 1).
  const storedDates = (storedLabelXml: string | null, code: string): LabelDates | null => {
    if (storedLabelXml === null) {
      return null;
    }
    const stored = labelOfXml(storedLabelXml);
    return stored.ok && stored.code === code ? (xmlLabelCodec.read(storedLabelXml)?.dates ?? null) : null;
  };

  const { bindingSignature } = options;
  if (bindingSignature !== undefined) {
    // A document without a base label counts as the default label of the
    // policy that governs outside missions, as the panel shows it. The policy
    // service computed the signed label: it names the label authority as its
    // originator, as the subject of its certificate names it, if that subject
    // is not empty.
    const authorityName = distinguishedNameOf(bindingSignature.signer.certificate);
    const labelAuthority: Originator | null = authorityName === '' ? null : { idType: 'directoryName', name: authorityName };
    const documentLabelOf: DocumentLabelOf = (baseCode, portionCodes, storedLabelXml) => {
      const base = baseCode === null ? defaultLabelOfGoverningPolicy() : labelOfCode(baseCode);
      if (base === null) {
        return { ok: false, error: 'The base label designates no valid label' };
      }
      const result = documentLabelUnder(base.policy, base.label, portionCodes);
      if (!result.ok) {
        return result;
      }
      const code = labelCode(base.policy, result.label);
      return { ok: true, code, labelXml: xmlLabelCodec.write(base.policy, result.label, labelMetadata(labelAuthority, storedDates(storedLabelXml, code))) };
    };
    // The alternative labels a save gets name the label authority as their
    // originator, which generates them now from the originator labels, and
    // keep the review date of the document's (ADatP-4774.4 §2.2).
    const alternativesOfSave: AlternativesOf = ({ mission, releases, baseCode, portionCodes, documentLabelXml }) => {
      const place = releasePlaceOf(mission);
      const labels = documentLabelsOf(baseCode, portionCodes, documentLabelXml);
      if (place === null || labels === null) {
        return { issued: [], report: [] };
      }
      const creationDateTime = now();
      const metadata = {
        originator: labelAuthority,
        creationDateTime,
        reviewDateTime: xmlLabelCodec.read(documentLabelXml)?.dates?.reviewDateTime ?? reviewDateFor(creationDateTime, reviewPeriodYears),
      };
      const outcomes = alternativesOf(policies, labels, place, releases);
      return {
        issued: outcomes.flatMap((outcome) => {
          if (!('issued' in outcome)) {
            return [];
          }
          const { policy, document, base, portions } = outcome.issued;
          const xml = (label: Label): string => writeAlternativeLabel(policy, label, metadata);
          return [{ policy: outcome.policy, kind: outcome.kind, document: xml(document), base: xml(base), portions: portions.map(xml) }];
        }),
        report: outcomes.map((outcome) =>
          'issued' in outcome ? { policy: outcome.policy, kind: outcome.kind, issued: true } : { policy: outcome.policy, kind: outcome.kind, issued: false, refusal: outcome.refusal },
        ),
      };
    };
    const { trust, bindingChain, previous, vouchedBoundLabelCertificates, unknownStatuses, refreshStatuses } = await labelAuthorityTrust(
      {
        binding: bindingSignature.signer.certificate,
        boundLabel: bindingSignature.boundLabelSigner.certificate,
        tokenCertificates: bindingSignature.tokenCertificates ?? [],
      },
      {
        trustAnchors: bindingSignature.trustAnchors ?? '',
        revocationLists: bindingSignature.revocationLists ?? '',
        previousCertificates: bindingSignature.previousCertificates ?? '',
        statusMaxAgeMs: bindingSignature.statusMaxAgeMs ?? null,
        fetchStatuses: bindingSignature.fetchStatuses ?? true,
      },
      now,
      ({ address, reason, error }) => {
        app.log.warn({ source: address, reason, err: error }, 'Certificate status could not be fetched');
      },
    );
    // The statuses fetched stay fresh while their sources answer, whether
    // or not a verification asks for them meanwhile.
    if (refreshStatuses !== null) {
      const refresher = setInterval(() => {
        refreshStatuses().catch((error: unknown) => {
          app.log.warn({ err: error }, 'The certificate statuses could not be fetched again');
        });
      }, STATUS_REFRESH_INTERVAL_MS);
      refresher.unref();
      app.addHook('onClose', () => {
        clearInterval(refresher);
      });
    }
    // The service starts without the status of its own certificates, which
    // may come back: its signatures read as not verified meanwhile.
    for (const { key, certificate, reason } of unknownStatuses) {
      app.log.warn({ key, ...certificateNameOf(certificate), reason }, 'The certificate status of a label authority key is unknown');
    }
    // The bindings it signs carry the binding signing certificate's chain up
    // to and excluding the trust anchor, as Annex B.8 recommends.
    const { signer } = bindingSignature;
    const bindingSigner: BindingSigner = { certificate: signer.certificate, chain: bindingChain, sign: (data) => signer.sign(data) };
    const bindingTrust: BindingTrust = { certificates: trust, algorithms: algorithms.accept };
    acceptPackages(app);
    registerPackageSignatures(app, {
      secret: bindingSignature.secret,
      signer: bindingSigner,
      signWith: algorithms.signWith,
      trust: bindingTrust,
      now,
      sensitivityLabelOf,
      codeOfLabelXml: (xml) => {
        const read = labelOfXml(xml);
        return read.ok ? read.code : null;
      },
      documentLabelOf,
      placeRefusalOf: (mission, baseCode, portionCodes) => placeRefusalOf(mission, baseCode === null ? defaultLabelOfGoverningPolicy() : labelOfCode(baseCode), portionCodes),
      alternativesOf: alternativesOfSave,
    });
    // Uploads share the portal's secret, and end signed as a save.
    registerUploads(app, {
      secret: bindingSignature.secret,
      trust: bindingTrust,
      documentLabelOf,
      readLabelCode: (code) => {
        const found = labelOfCode(code);
        if (found !== null) {
          return { ok: true, code: labelCode(found.policy, found.label) };
        }
        return { ok: false, refusal: namedPolicy(policyNameOfCode(code) ?? '', null) === null ? 'foreign-label' : 'invalid-label' };
      },
      readLabelXml: labelOfXml,
      baseLabelOf: (code) => {
        const found = labelOfCode(code);
        return found === null ? code : labelCode(found.policy, withoutInformativeCategories(found.label));
      },
      labelMapping,
      placeRefusalOf: (mission, baseCode, portionCodes) => placeRefusalOf(mission, baseCode === null ? null : labelOfCode(baseCode), portionCodes),
      now,
    });
    // Who may release a document, or end a release, needs a clearance, held
    // or derived, that allows its document label and each portion label: a
    // refusal names those it does not allow, by their markings.
    const unallowedLabelsOf = async (request: FastifyRequest, labels: DocumentLabels): Promise<string[]> => {
      const clearance = await callerClearance(request, labels.policy);
      const unallowed = [labels.document, ...labels.portions].filter((label) => !accessDecision(labels.policy, clearance, label));
      return [...new Set(unallowed.map((label) => renderMarking(labels.policy, label, defaultLanguage).text))];
    };
    registerReleases(app, {
      secret: bindingSignature.secret,
      signer: bindingSigner,
      signWith: algorithms.signWith,
      trust: bindingTrust,
      now,
      releaseOf: async (request, release) => {
        const place = releasePlaceOf(release.mission);
        const labels = documentLabelsOf(release.baseCode, release.portionCodes, release.documentLabelXml);
        if (place === null || labels === null || !releaseTargets(policies, labels.policy, place).some((policy) => policy.name === release.policy)) {
          return { ok: false, refusal: { reason: 'not-a-target' } };
        }
        const unallowed = await unallowedLabelsOf(request, labels);
        if (unallowed.length > 0) {
          return { ok: false, refusal: { reason: 'clearance', labels: unallowed } };
        }
        const { issued, report } = alternativesOfSave({ ...release, releases: [release.policy] });
        const found = issued.find(({ kind, policy }) => kind === 'release' && policy === release.policy);
        const outcome = report.find(({ kind, policy }) => kind === 'release' && policy === release.policy);
        if (found !== undefined) {
          return { ok: true, issued: found };
        }
        return { ok: false, refusal: outcome !== undefined && !outcome.issued ? outcome.refusal : { reason: 'not-a-target' } };
      },
      endRefusalOf: async (request, release) => {
        const labels = documentLabelsOf(release.baseCode, release.portionCodes, release.documentLabelXml);
        const unallowed = labels === null ? [] : await unallowedLabelsOf(request, labels);
        return unallowed.length > 0 ? { reason: 'clearance', labels: unallowed } : null;
      },
      releaseTargetsOf: (mission, baseCode) => {
        const place = releasePlaceOf(mission);
        const base = baseCode === null ? defaultLabelOfGoverningPolicy() : labelOfCode(baseCode);
        return place === null || base === null ? [] : releaseTargets(policies, base.policy, place).map(({ name }) => name);
      },
      codeOfLabelXml: (xml) => {
        const designated = xmlLabelCodec.read(xml) ?? readAlternativeLabel(xml);
        const found = designated === null ? null : designatedLabel(designated);
        return found?.ok === true ? labelCode(found.policy, found.label) : null;
      },
    });
    // The previous signing certificates the trust keeps still check the
    // bindings of the portions sealed before a change of key; each one set
    // aside is logged, with what names it and why.
    for (const { position, certificate, reason } of previous.setAside) {
      app.log.warn({ position, subject: certificate?.subject ?? null, serialNumber: certificate?.serialNumber ?? null, reason }, 'A previous signing certificate is set aside');
    }
    // A portion's label is bound to its envelope for an originator who names
    // themselves in it and whose clearance lets them read it. The label
    // authority binds nothing in it that it does not read.
    registerLabelAssertions(app, {
      signer: bindingSignature.boundLabelSigner,
      vouchedCertificates: vouchedBoundLabelCertificates,
      refusalOf: async (request, codec, text) => {
        const designated = codec.read(text);
        const found = designated === null ? null : designatedLabel(designated);
        if (designated === null || found === null || !found.ok) {
          return { status: 422, error: 'The statement must be an ADatP-4774 originator label of a valid label' };
        }
        const unsigned = codec.signatureRefusal(text, found.policy, found.label);
        if (unsigned !== null) {
          return { status: 422, error: unsigned };
        }
        const email = callerEmail(request);
        if (email === null || designated.originator?.idType !== 'rfc822Name' || designated.originator.name !== email) {
          return { status: 403, error: 'The label must name the caller as its originator' };
        }
        return accessDecision(found.policy, await callerClearance(request, found.policy), found.label)
          ? null
          : { status: 403, error: "The caller's clearance does not allow the label" };
      },
    });
    // The portal seals a stored document whole, for whoever may download it:
    // the label authority vouches for the label of a binding it verified.
    registerSealedCopies(app, {
      secret: bindingSignature.secret,
      signer: bindingSignature.boundLabelSigner,
      trust: bindingTrust,
      syntaxOf: labelSyntaxOf,
      labelOf: (xml) => {
        const designated = xmlLabelCodec.read(xml);
        const found = designated === null ? null : designatedLabel(designated);
        if (designated === null || found === null) {
          return { ok: false, error: 'It is no ADatP-4774 originator label' };
        }
        if (!found.ok) {
          return { ok: false, error: found.error };
        }
        // The service writes both dates in every label that it signs.
        const { dates, originator } = designated;
        if (dates === null) {
          return { ok: false, error: 'It gives no creation date or no review date' };
        }
        const { policy, label } = found;
        const attributes = labelAttributes(policy, policies, label);
        return attributes.ok
          ? { ok: true, code: labelCode(policy, label), statements: statementsOfElement(xml, policy, label, { ...dates, originator }), attributes: attributes.attributes }
          : { ok: false, error: attributes.error };
      },
    });
  }

  const { directoryAdministrationSecret } = options;
  registerDirectoryAdministration(
    app,
    clearanceDirectory === undefined || directoryAdministrationSecret === undefined ? null : { store: clearanceDirectory.store, secret: directoryAdministrationSecret },
    policies,
  );

  registerMissionProfiles(app, missionProfiles, { administrationSecret: directoryAdministrationSecret ?? null, designatedLabel, callerClearances, callerHeldClearances });

  app.post<{ Params: PolicyParams; Querystring: LanguageQuery }>(
    '/policies/:policy/document-label',
    async (request, reply) => {
      const policy = findPolicy(request.params.policy);
      if (policy === null) {
        return reply.code(404).send({ error: `Unknown policy ${request.params.policy}` });
      }
      const body = readDocumentLabelRequest(request.body);
      if (body === null) {
        return reply.code(400).send({ error: 'Expected { base, portions: [codes], parts?: [part names], packageKind?: "text-document" | "workbook" }' });
      }
      const base = labelFromCode(policy, body.base);
      const result = documentLabelUnder(policy, base, body.portions);
      if (!result.ok) {
        return reply.code(422).send({ error: result.error });
      }
      const labelXml = xmlLabelCodec.write(policy, result.label, labelMetadata(callerAsOriginator(request)));
      return {
        label: toView(policy, result.label, request.query.lang ?? defaultLanguage),
        moreRestrictivePortions: result.moreRestrictivePortions,
        moreRestrictiveLabels: base === null ? [] : moreRestrictiveCodes(policy, base, body.portions),
        rule: rollupRule,
        xml: serializeDocumentBinding(labelXml, body.parts ?? DEFAULT_DOCUMENT_PARTS[body.packageKind]),
      };
    },
  );

  return app;
}

// A label without its informative categories, which a base label and a
// sensitivity label leave to the document label.
function withoutInformativeCategories(label: Label): Label {
  return { ...label, categories: label.categories.filter((category) => !isInformative(category)) };
}

// An informative category restricts nothing: no access rule reads it.
function isInformative(category: LabelCategory): boolean {
  return category.type === 'INFORMATIVE';
}

function labelFromCode(policy: SecurityPolicy, code: string): Label | null {
  const request = parseLabelCode(policy, code);
  const validation = request === null ? null : validateLabel(policy, request);
  return validation !== null && validation.valid ? validation.label : null;
}

// The label codes among those of the portions, each once and as sent, that
// designate a label more restrictive than the base label, whatever the
// roll-up rule: a copy in clear of the text of such a portion, in the
// document's unprotected content, may show it to readers that the portion's
// label refuses, since the base label lets them open the document.
function moreRestrictiveCodes(policy: SecurityPolicy, base: Label, portionCodes: readonly string[]): string[] {
  return [...new Set(portionCodes)].filter((code) => {
    const portion = labelFromCode(policy, code);
    return portion !== null && isMoreRestrictive(policy, portion, base);
  });
}

// What a label is asked for, and instead of which label in force, by its
// code: a step's question, and that of the rules on whole labels.
interface LabelQuestion {
  role: LabelPurpose;
  current: string | null;
}

// The question's fields, as a refusal of a request names them.
const QUESTION_FIELDS = 'role: "base" | "portion" | "upload", current: label code or null';

function readQuestion(body: unknown): LabelQuestion | null {
  const role = readTextField(body, 'role');
  const current = readField(body, 'current');
  if ((role !== 'base' && role !== 'portion' && role !== 'upload') || (current !== null && typeof current !== 'string')) {
    return null;
  }
  return { role, current };
}

interface StepRequest extends LabelQuestion {
  choices: NamedChoices | null;
}

function readStepRequest(body: unknown): StepRequest | null {
  const question = readQuestion(body);
  const choices = readField(body, 'choices');
  if (question === null) {
    return null;
  }
  if (choices === null) {
    return { ...question, choices: null };
  }
  const classification = readField(choices, 'classification');
  const categories = readNamedCategories(choices);
  return categories === null || (classification !== null && typeof classification !== 'string') ? null : { ...question, choices: { classification, categories } };
}

interface OfferRequest extends LabelQuestion {
  codes: string[];
}

function readOfferRequest(body: unknown): OfferRequest | null {
  const question = readQuestion(body);
  const codes = readField(body, 'codes');
  return question === null || !isStringList(codes) ? null : { ...question, codes };
}

interface DecisionRequest {
  code: string;
  clearance: ClearanceTermsRequest | null;
}

function readDecisionRequest(body: unknown): DecisionRequest | null {
  const code = readCode(body);
  if (code === null || typeof body !== 'object' || body === null || !('clearance' in body)) {
    return null;
  }
  const { clearance } = body;
  if (clearance === null) {
    return { code, clearance: null };
  }
  if (typeof clearance !== 'object' || !('classification' in clearance) || typeof clearance.classification !== 'string' || !('categories' in clearance)) {
    return null;
  }
  const categories = unknownArray(clearance.categories);
  if (categories === null || !categories.every((category): category is string => typeof category === 'string')) {
    return null;
  }
  return { code, clearance: { classification: clearance.classification, categories } };
}

interface DocumentLabelRequest {
  base: string;
  portions: string[];
  parts: string[] | null;
  // The format whose parts the binding references when the request names
  // none: a text document's unless told otherwise.
  packageKind: PackageKind;
}

function readDocumentLabelRequest(body: unknown): DocumentLabelRequest | null {
  if (typeof body !== 'object' || body === null || !('base' in body) || typeof body.base !== 'string') {
    return null;
  }
  const portions: unknown = 'portions' in body ? body.portions : [];
  const parts: unknown = 'parts' in body ? body.parts : null;
  const packageKind: unknown = 'packageKind' in body ? body.packageKind : 'text-document';
  if (!isStringList(portions) || (parts !== null && !isStringList(parts)) || (packageKind !== 'text-document' && packageKind !== 'workbook')) {
    return null;
  }
  return { base: body.base, portions, parts, packageKind };
}

function readCode(body: unknown): string | null {
  return readTextField(body, 'code');
}

// A list of label codes, where null stands for a document without a label.
function readCodeList(body: unknown): (string | null)[] | null {
  const codes: unknown = typeof body === 'object' && body !== null && 'codes' in body ? body.codes : null;
  return Array.isArray(codes) && codes.every((code: unknown) => code === null || typeof code === 'string') ? codes : null;
}

function toView(policy: SecurityPolicy, label: Label, language: string): LabelView {
  return {
    code: labelCode(policy, label),
    policy: label.policy,
    classification: label.classification,
    categories: label.categories,
    marking: renderMarking(policy, label, language),
  };
}

function parseLabelRequest(body: unknown): LabelRequest | null {
  const classification = readTextField(body, 'classification');
  const categories = readNamedCategories(body);
  return classification === null || categories === null ? null : { classification, categories };
}

// The categories a request names by tag set, none when it leaves them out.
function readNamedCategories(body: unknown): LabelRequest['categories'] | null {
  const rawCategories = unknownArray(typeof body === 'object' && body !== null && 'categories' in body ? body.categories : []);
  if (rawCategories === null) {
    return null;
  }
  const categories: LabelRequest['categories'] = [];
  for (const raw of rawCategories) {
    if (typeof raw !== 'object' || raw === null || !('tagSet' in raw) || typeof raw.tagSet !== 'string' || !('values' in raw)) {
      return null;
    }
    const values = unknownArray(raw.values);
    if (values === null || !values.every((value): value is string => typeof value === 'string')) {
      return null;
    }
    categories.push({ tagSet: raw.tagSet, values });
  }
  return categories;
}
