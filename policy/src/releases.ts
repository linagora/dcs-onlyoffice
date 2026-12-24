import { SignerUnavailable } from '@dcs/pkcs11';
import { type Element, XMLSerializer } from '@xmldom/xmldom';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type JSZip from 'jszip';
import { LABEL_NAMESPACE } from './adatp4774.ts';
import { BINDING_NAMESPACE, bindablePartsOf } from './adatp4778.ts';
import type { SigningAlgorithms } from './algorithms.ts';
import type { AlternativeRefusal } from './alternative-labels.ts';
import {
  type AlternativeKind,
  alternativeContainersOf,
  type BindingSigner,
  type BindingTrust,
  SIGNATURE_NAMESPACE,
  signedInfoReferencesOf,
  withAlternativeContainer,
} from './binding-signature.ts';
import { declaredContentTypes } from './opc.ts';
import {
  alternativeLabelsOf,
  bindingLabelXml,
  bindingVerdict,
  type IssuedAlternatives,
  missionOf,
  type PackageLabels,
  packageOf,
  partsOf,
  readPackageLabels,
  releasesOf,
  servedDocumentOf,
} from './package-signing.ts';
import { childrenNamed, parseXml } from './xml.ts';

// What the portal asks of a release, or of its end: the policy, and the
// stored file's labels, place and releases in force.
export interface ReleaseRequest {
  policy: string;
  mission: string | null;
  releases: readonly string[];
  baseCode: string | null;
  portionCodes: readonly string[];
  documentLabelXml: string;
}

// Why the label authority does not release a document under a policy, or
// end its release there: the stored file's binding is not one it vouches
// for, the document is released there already, or not, the caller's
// clearance does not allow some of its labels, named by their markings, or
// its labels have no alternative labels there.
export type ReleaseRefusal =
  | { reason: 'unverified'; status: string }
  | { reason: 'already-released' }
  | { reason: 'not-released' }
  | { reason: 'clearance'; labels: string[] }
  | AlternativeRefusal;

export interface ReleaseOptions {
  secret: string;
  signer: BindingSigner;
  signWith: SigningAlgorithms;
  trust: BindingTrust;
  now: () => Date;
  // The alternative labels the document gets under the policy asked, once
  // its place lets it be released there and the caller's clearance allows
  // its labels; or why not.
  releaseOf: (request: FastifyRequest, release: ReleaseRequest) => Promise<{ ok: true; issued: IssuedAlternatives } | { ok: false; refusal: ReleaseRefusal }>;
  // Why the caller may not end a release of the document: their clearance
  // does not allow its labels; null when it allows them.
  endRefusalOf: (request: FastifyRequest, release: ReleaseRequest) => Promise<ReleaseRefusal | null>;
  // The policies a document of that mission's space, or outside any mission
  // when it is null, with that base label may be released under.
  releaseTargetsOf: (mission: string | null, baseCode: string | null) => string[];
  // The code of the label an ADatP-4774 originator or alternative label
  // element designates, null when it designates no valid label.
  codeOfLabelXml: (xml: string) => string | null;
}

// The alternative labels a stored file holds under a policy, each with the
// originator label it was generated from.
export interface HeldAlternatives {
  policy: string;
  kind: AlternativeKind;
  labels: { from: string; code: string }[];
}

// The label a MetadataBinding of a container of alternative labels stands
// for, by its Id: the document's, its base label's, or its nth portion's.
const ALTERNATIVE_BINDING = /^mb-(?:release|governing)-\d+-(?:(document)|(base)|portion-(\d+))$/;

// A release takes effect at once (ADR 0026): the label authority adds to the
// binding of the stored file, which it vouches for, a container of the
// document's alternative labels under the policy, signed apart, and leaves
// the originator's binding, its signature, and so the document's latest
// signature, as they are. Ending a release takes the container and its
// signature away. The portal stores the binding it answers in the file, and
// keeps the policy among the document's releases, or takes it out.
export function registerReleases(app: FastifyInstance, options: ReleaseOptions): void {
  app.post<{ Querystring: { policy?: unknown } }>('/bindings/releases', async (request, reply) => {
    const stored = await storedRelease(request, options);
    if (!stored.ok) {
      return reply.code(stored.status).send(stored.body);
    }
    const { zip, binding, release } = stored;
    if (release.releases.includes(release.policy) || alternativeContainersOf(binding.root).some(({ kind, policy }) => kind === 'release' && policy === release.policy)) {
      return refused(reply, { reason: 'already-released' });
    }
    const decided = await options.releaseOf(request, release);
    if (!decided.ok) {
      return refused(reply, decided.refusal);
    }
    const labels = await readPackageLabels(zip);
    const parts = await partsOf(zip, await bindablePartsOf(zip, binding.part));
    const signing = { signer: options.signer, signWith: options.signWith, now: options.now(), documentId: servedDocumentOf(request).documentId };
    try {
      const xml = withAlternativeContainer(binding.xml, alternativeLabelsOf(decided.issued, [...parts.keys()], labels), parts, await declaredContentTypes(zip), signing);
      return { part: binding.part, xml };
    } catch (error: unknown) {
      if (!(error instanceof SignerUnavailable)) {
        throw error;
      }
      request.log.error({ err: error }, 'A release could not be signed');
      return reply.code(error.statusCode).send({ error: error.message });
    }
  });

  app.post<{ Querystring: { policy?: unknown } }>('/bindings/releases/end', async (request, reply) => {
    const stored = await storedRelease(request, options);
    if (!stored.ok) {
      return reply.code(stored.status).send(stored.body);
    }
    const { binding, release } = stored;
    const container = alternativeContainersOf(binding.root).find(({ kind, policy }) => kind === 'release' && policy === release.policy);
    if (container === undefined && !release.releases.includes(release.policy)) {
      return refused(reply, { reason: 'not-released' });
    }
    const refusal = await options.endRefusalOf(request, release);
    if (refusal !== null) {
      return refused(reply, refusal);
    }
    if (container === undefined) {
      return { part: binding.part, xml: binding.xml };
    }
    // The signature that covers the container goes with it.
    const parsed = parseXml(binding.xml);
    if (!parsed.ok) {
      throw new Error('A verified binding that is not well-formed XML');
    }
    const { root } = parsed;
    const ended = alternativeContainersOf(root).find(({ ids }) => ids.join(' ') === container.ids.join(' '));
    for (const signature of childrenNamed(root, SIGNATURE_NAMESPACE, 'Signature')) {
      if (signedInfoReferencesOf(signature).some((reference) => container.ids.some((id) => reference.getAttribute('URI') === `#${id}`))) {
        root.removeChild(signature);
      }
    }
    if (ended !== undefined) {
      root.removeChild(ended.container);
    }
    return { part: binding.part, xml: root.ownerDocument === null ? binding.xml : new XMLSerializer().serializeToString(root.ownerDocument) };
  });

  // What the portal shows of a stored file's releases: the policies its place
  // lets it be released under, and the alternative labels it holds, each with
  // the originator label it comes from, for which it stands while that label
  // stays the document's (ADR 0026). They serve display alone, as the labels
  // in clear do: the portal has the file's signatures checked as it serves
  // it.
  app.post('/bindings/alternatives', async (request, reply) => {
    const received = await packageOf(request, options.secret);
    if (!received.ok) {
      return reply.code(received.status).send({ error: received.error });
    }
    const place = missionOf(request);
    if (!place.ok) {
      return reply.code(400).send({ error: 'The x-document-mission header must be a URI-encoded mission identifier' });
    }
    const labels = await readPackageLabels(received.zip);
    const [binding, ...others] = labels.bindings;
    const documentLabelXml = binding === undefined || others.length > 0 ? null : bindingLabelXml(binding);
    return {
      releaseTargets: options.releaseTargetsOf(place.mission, labels.baseCode),
      alternatives: binding === undefined || documentLabelXml === null ? [] : alternativesHeld(binding.root, documentLabelXml, labels, options.codeOfLabelXml),
    };
  });
}

// The alternative labels of each container a binding holds, each once, with
// the originator label in the package that it stands for.
function alternativesHeld(root: Element, documentLabelXml: string, labels: PackageLabels, codeOf: (xml: string) => string | null): HeldAlternatives[] {
  const documentCode = codeOf(documentLabelXml);
  const originOf = (id: string): string | null => {
    const [, document, base, portion] = ALTERNATIVE_BINDING.exec(id) ?? [];
    if (document !== undefined) {
      return documentCode;
    }
    return base !== undefined ? labels.baseCode : portion === undefined ? null : (labels.portionCodes[Number(portion) - 1] ?? null);
  };
  return alternativeContainersOf(root).map(({ container, kind, policy }) => {
    const pairs = childrenNamed(container, BINDING_NAMESPACE, 'MetadataBinding').flatMap((binding) => {
      const from = originOf(binding.getAttribute('Id') ?? '');
      const label = binding.getElementsByTagNameNS(LABEL_NAMESPACE, 'alternativeConfidentialityLabel')[0];
      const code = label === undefined ? null : codeOf(label.toString());
      return from === null || code === null ? [] : [{ from, code }];
    });
    return { policy, kind, labels: pairs.filter((pair, index) => pairs.findIndex((other) => other.from === pair.from) === index) };
  });
}

function refused(reply: { code: (status: number) => { send: (body: unknown) => unknown } }, refusal: ReleaseRefusal): unknown {
  return reply.code(409).send({ error: refusalMessage(refusal), refusal });
}

function refusalMessage(refusal: ReleaseRefusal): string {
  switch (refusal.reason) {
    case 'unverified':
      return `The stored file's binding is not one the label authority vouches for: ${refusal.status}`;
    case 'already-released':
      return 'The document is released under that policy already';
    case 'not-released':
      return 'The document is not released under that policy';
    case 'clearance':
      return `Your clearance does not allow these labels of the document: ${refusal.labels.join('; ')}`;
    case 'not-a-target':
      return "The document's place does not let it be released under that policy";
    case 'no-equivalent':
      return `These values have no equivalent under that policy: ${refusal.values.join('; ')}`;
    case 'unmade-choice':
      return `The labels must hold one of these values to be released under that policy: ${refusal.choices.join('; ')}`;
    case 'invalid':
      return `The alternative labels would break that policy's rules: ${refusal.errors.join('; ')}`;
  }
}

// The stored file of a release, or of its end, with its binding, once the
// label authority vouches for it, and what the portal asks.
async function storedRelease(
  request: FastifyRequest<{ Querystring: { policy?: unknown } }>,
  options: ReleaseOptions,
): Promise<
  | { ok: true; zip: JSZip; binding: { part: string; xml: string; root: Element }; release: ReleaseRequest }
  | { ok: false; status: number; body: { error: string; refusal?: ReleaseRefusal } }
> {
  const received = await packageOf(request, options.secret);
  if (!received.ok) {
    return { ok: false, status: received.status, body: { error: received.error } };
  }
  const { policy } = request.query;
  const place = missionOf(request);
  const releases = releasesOf(request);
  const served = servedDocumentOf(request);
  if (typeof policy !== 'string' || policy === '' || !place.ok || releases === null || served.documentId === null) {
    return {
      ok: false,
      status: 400,
      body: { error: 'Expected ?policy=, the x-document-id header, and the x-document-mission and x-document-releases headers URI-encoded when given' },
    };
  }
  const { zip } = received;
  const labels = await readPackageLabels(zip);
  const verdict = await bindingVerdict(zip, labels, options.trust, served);
  const [binding] = labels.bindings;
  const documentLabelXml = binding === undefined ? null : bindingLabelXml(binding);
  if (verdict.status !== 'valid' || binding === undefined || documentLabelXml === null) {
    const refusal: ReleaseRefusal = { reason: 'unverified', status: verdict.status };
    return { ok: false, status: 409, body: { error: refusalMessage(refusal), refusal } };
  }
  return {
    ok: true,
    zip,
    binding: { part: binding.part, xml: (await zip.file(binding.part)?.async('string')) ?? '', root: binding.root },
    release: { policy, mission: place.mission, releases, baseCode: labels.baseCode, portionCodes: labels.portionCodes, documentLabelXml },
  };
}
