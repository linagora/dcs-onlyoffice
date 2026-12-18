import type { X509Certificate } from 'node:crypto';
import { type CertificateStatus, type CertificateStatuses, mayIssueRevocationLists, sameCertificate, type StatusUnknownReason } from './certification-paths.ts';
import { keyIdOf, type RevocationList, revokes, serialNumberFrom, whyNotFresh } from './revocation-lists.ts';
import { type Answer, answerOf, isAuthority, listFrom, SourceUnreachable, sourcesOf } from './status-sources.ts';

// A cached status is fetched again once three quarters of the time it stays
// fresh have passed, so that a source that answers keeps it fresh.
const REFRESH_SHARE = 0.75;

// A source that failed is asked again a minute later at the earliest,
// however many verifications need it meanwhile: a route that anyone may call
// does not make the service call out each time.
const RETRY_AFTER_MS = 60 * 1000;

// What a source gave is forgotten, and no longer fetched again, once no
// verification has needed it for a day.
const FORGET_AFTER_MS = 24 * 60 * 60 * 1000;

const UNREACHABLE: StatusUnknownReason = 'The source that the certificate names could not be reached';
const NO_STATUS: StatusUnknownReason = 'No source that the certificate names gives its status';

// What a source gives, fresh from its issue to its next update.
interface Dated {
  thisUpdate: Date;
  nextUpdate: Date;
}

// A source of status: a distribution point for an issuer's list, or an OCSP
// responder for one certificate; its address, and how to fetch what it gives
// at a time.
interface Source<T extends Dated> {
  key: string;
  address: string;
  fetch: (at: Date) => Promise<T>;
}

// What a source gave, and when a verification last needed it.
interface Cached<T extends Dated> {
  value: T;
  source: Source<T>;
  askedAt: Date;
  refreshing: boolean;
}

// A source that failed, and why, for the service's log.
export interface SourceFailure {
  address: string;
  reason: StatusUnknownReason;
  error: unknown;
}

// The certificate status that the sources a certificate names give, besides
// the revocation lists given by hand: the OCSP responders of its authority
// information access, over HTTP, and the HTTP, HTTPS and LDAP distribution
// points of its CRL distribution points. Each source's status is cached, a
// list per issuer and distribution point, an answer per issuer and
// certificate, for as long as it stays fresh, as the lists given by hand do:
// from its issue, clocks drifting apart by five minutes, to its next update,
// and within the maximum age when the deployment sets one. It is fetched
// again before then, and kept while its source fails; once it is no longer
// fresh, the status is unknown. A certificate that a list given by hand, or a
// source, revokes is revoked; otherwise one that a list or a source says
// good is good. A list is taken only from an issuer that may sign lists: a
// trust anchor, or an authority whose key usage allows it.
export class FetchedStatuses implements CertificateStatuses {
  readonly #handLists: CertificateStatuses;
  readonly #anchors: readonly X509Certificate[];
  readonly #maxAgeMs: number | null;
  readonly #now: () => Date;
  readonly #report: (failure: SourceFailure) => void;
  readonly #lists = new Map<string, Cached<RevocationList>>();
  readonly #answers = new Map<string, Cached<Answer>>();
  readonly #pending = new Map<string, Promise<unknown>>();
  // When each source last failed, by the service's clock, and why.
  readonly #failures = new Map<string, { at: Date; reason: StatusUnknownReason }>();

  constructor(handLists: CertificateStatuses, anchors: readonly X509Certificate[], maxAgeMs: number | null, now: () => Date, report: (failure: SourceFailure) => void) {
    this.#handLists = handLists;
    this.#anchors = anchors;
    this.#maxAgeMs = maxAgeMs;
    this.#now = now;
    this.#report = report;
  }

  async statusOf(certificate: X509Certificate, issuer: X509Certificate, at: Date): Promise<CertificateStatus> {
    const byHand = await this.#handLists.statusOf(certificate, issuer, at);
    if (byHand.status === 'revoked') {
      return byHand;
    }
    const fetched = await this.#fetchedStatusOf(certificate, issuer, at);
    // A certificate that names no source has the status the lists given by
    // hand give.
    if (fetched === null) {
      return byHand;
    }
    if (fetched.status === 'revoked') {
      return fetched;
    }
    return byHand.status === 'good' ? byHand : fetched;
  }

  // Fetches again every source that verifications still need, once three
  // quarters of the time what it gave stays fresh have passed, and forgets
  // those that none has needed for a day. A source that fails keeps what it
  // gave.
  async refreshDue(): Promise<void> {
    const at = this.#now();
    for (const [key, failure] of this.#failures) {
      if (at.getTime() - failure.at.getTime() >= FORGET_AFTER_MS) {
        this.#failures.delete(key);
      }
    }
    await Promise.all([...this.#refreshedIn(this.#lists, at), ...this.#refreshedIn(this.#answers, at)]);
  }

  #refreshedIn<T extends Dated>(cache: Map<string, Cached<T>>, at: Date): Promise<void>[] {
    const due: Promise<void>[] = [];
    for (const [key, cached] of cache) {
      if (at.getTime() - cached.askedAt.getTime() >= FORGET_AFTER_MS) {
        cache.delete(key);
      } else if (this.#isDue(cached.value, at) && this.#mayAsk(key, at)) {
        due.push(this.#refreshed(cached, at));
      }
    }
    return due;
  }

  // What the sources the certificate names say, null when it names none: any
  // that revokes it, otherwise any that says it good.
  async #fetchedStatusOf(certificate: X509Certificate, issuer: X509Certificate, at: Date): Promise<CertificateStatus | null> {
    const { responders, distributionPoints } = sourcesOf(certificate);
    if (responders.length === 0 && distributionPoints.length === 0) {
      return null;
    }
    const issuerKey = keyIdOf(issuer);
    const serialNumber = serialNumberFrom(certificate.serialNumber);
    const said: CertificateStatus[] = await Promise.all([
      ...responders.map(async (responder): Promise<CertificateStatus> => {
        const answer = await this.#fresh(this.#answers, { key: `${issuerKey} ${serialNumber} ${responder}`, address: responder, fetch: (when) => answerOf(responder, certificate, issuer, when) }, at);
        // The reasons of a list that is not fresh would misname an answer.
        return answer.ok ? { status: answer.value.status } : { status: 'unknown', reason: answer.reason === UNREACHABLE ? UNREACHABLE : NO_STATUS };
      }),
      ...distributionPoints.map(async (distributionPoint): Promise<CertificateStatus> => {
        if (!this.#mayIssueLists(issuer)) {
          return { status: 'unknown', reason: NO_STATUS };
        }
        const list = await this.#fresh(this.#lists, { key: `${issuerKey} ${distributionPoint}`, address: distributionPoint, fetch: () => listFrom(distributionPoint, issuer) }, at);
        if (!list.ok) {
          return { status: 'unknown', reason: list.reason };
        }
        // A list of authorities' certificates says nothing of an end
        // entity's, and the reverse.
        if (list.value.covers === (isAuthority(certificate) ? 'end entities' : 'authorities')) {
          return { status: 'unknown', reason: NO_STATUS };
        }
        return { status: revokes(list.value, certificate) ? 'revoked' : 'good' };
      }),
    ]);
    return said.find(({ status }) => status === 'revoked') ?? said.find(({ status }) => status === 'good') ?? said[0] ?? { status: 'unknown', reason: NO_STATUS };
  }

  // The cached value of a source while it stays fresh at `at`, fetched when
  // there is none or it no longer is, and fetched again in the background
  // when it is due; or why none is fresh.
  async #fresh<T extends Dated>(cache: Map<string, Cached<T>>, source: Source<T>, at: Date): Promise<{ ok: true; value: T } | { ok: false; reason: StatusUnknownReason }> {
    let cached = cache.get(source.key) ?? null;
    const stale = cached === null || whyNotFresh(cached.value, at, this.#maxAgeMs) !== null;
    if (stale && this.#mayAsk(source.key, at)) {
      try {
        const value = await this.#once(source, at);
        this.#failures.delete(source.key);
        cached = cache.get(source.key) ?? { value, source, askedAt: at, refreshing: false };
        if (cached.value.thisUpdate <= value.thisUpdate) {
          cached.value = value;
        }
        cache.set(source.key, cached);
      } catch (error) {
        this.#failed(source, at, error);
      }
    } else if (!stale && cached !== null && this.#isDue(cached.value, at) && this.#mayAsk(source.key, at)) {
      const due = cached;
      this.#refreshed(due, at).catch((error: unknown) => {
        this.#report({ address: due.source.address, reason: UNREACHABLE, error });
      });
    }
    if (cached === null) {
      return { ok: false, reason: this.#failures.get(source.key)?.reason ?? UNREACHABLE };
    }
    cached.askedAt = at;
    const reason = whyNotFresh(cached.value, at, this.#maxAgeMs);
    return reason === null ? { ok: true, value: cached.value } : { ok: false, reason };
  }

  // One fetch at a time for a source, however many verifications ask.
  async #once<T extends Dated>(source: Source<T>, at: Date): Promise<T> {
    const pending = this.#pending.get(source.key);
    if (pending !== undefined) {
      // SAFETY: the fetch pending under a source's key is that source's.
      return pending as Promise<T>;
    }
    const started = (async (): Promise<T> => {
      try {
        return await source.fetch(at);
      } finally {
        this.#pending.delete(source.key);
      }
    })();
    this.#pending.set(source.key, started);
    return started;
  }

  // Fetches a cached source again, keeping what it gave when it fails.
  async #refreshed<T extends Dated>(cached: Cached<T>, at: Date): Promise<void> {
    if (cached.refreshing) {
      return;
    }
    cached.refreshing = true;
    try {
      const value = await this.#once(cached.source, at);
      this.#failures.delete(cached.source.key);
      if (cached.value.thisUpdate <= value.thisUpdate) {
        cached.value = value;
      }
    } catch (error) {
      this.#failed(cached.source, at, error);
    } finally {
      cached.refreshing = false;
    }
  }

  // Notes why a source failed, so as not to ask it again too soon, and
  // reports it: it could not be reached, or what it gave does not hold.
  #failed<T extends Dated>(source: Source<T>, at: Date, error: unknown): void {
    const reason = error instanceof SourceUnreachable ? UNREACHABLE : NO_STATUS;
    this.#failures.set(source.key, { at, reason });
    this.#report({ address: source.address, reason, error });
  }

  #mayAsk(key: string, at: Date): boolean {
    const failure = this.#failures.get(key);
    return failure === undefined || Math.abs(at.getTime() - failure.at.getTime()) >= RETRY_AFTER_MS;
  }

  #mayIssueLists(issuer: X509Certificate): boolean {
    return this.#anchors.some((anchor) => sameCertificate(anchor, issuer)) || mayIssueRevocationLists(issuer);
  }

  #isDue({ thisUpdate, nextUpdate }: Dated, at: Date): boolean {
    const freshUntil = Math.min(nextUpdate.getTime(), this.#maxAgeMs === null ? Number.POSITIVE_INFINITY : thisUpdate.getTime() + this.#maxAgeMs);
    return at.getTime() >= thisUpdate.getTime() + (freshUntil - thisUpdate.getTime()) * REFRESH_SHARE;
  }
}
