import { randomBytes } from 'node:crypto';
import type { AuthorizationChecks } from './oidc.ts';

// A person as the clearance directory knows them: by the issuer of their
// identity, exactly as the tokens give it, and the subject that issuer names
// them by.
export interface SubjectIdentifier {
  issuer: string;
  subject: string;
}

// A person as the ID token names them: by their issuer and subject, their
// id.
export interface UserIdentity {
  issuer: string;
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  groups: string[];
  // Whether the groups held the IdP's group of administrators at sign-in.
  administrator: boolean;
}

// The access and refresh tokens never leave the portal: the browser only holds
// the session cookie. The ID token serves as the hint of RP-initiated logout,
// which carries it through the browser: it is null when the provider encrypted
// it, so that the portal alone reads it.
export interface SessionTokens {
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  accessTokenExpiresAt: number | null;
}

export interface Session {
  id: string;
  user: UserIdentity;
  tokens: SessionTokens;
  expiresAt: number;
}

// A sign-in that awaits the person's return from the provider, in the browser
// that started it, which a cookie tells from any other.
export interface PendingSignIn {
  checks: AuthorizationChecks;
  browser: string;
  returnTo: string;
  expiresAt: number;
}

// How long the portal awaits a person's return from the provider.
export const PENDING_SIGN_IN_LIFETIME_MS = 10 * 60 * 1000;

// Sessions and their tokens stay in the portal's memory: the browser only gets
// an opaque session id. A portal restart signs everyone out, which is fine for
// a demonstrator.
export class SessionStore {
  #sessions = new Map<string, Session>();
  #pendingSignIns = new Map<string, PendingSignIn>();
  #sessionLifetimeMs: number;

  constructor(sessionLifetimeMs: number) {
    this.#sessionLifetimeMs = sessionLifetimeMs;
  }

  createSession(user: UserIdentity, tokens: SessionTokens): Session {
    const session: Session = {
      id: randomBytes(32).toString('base64url'),
      user,
      tokens,
      expiresAt: Date.now() + this.#sessionLifetimeMs,
    };
    this.#sessions.set(session.id, session);
    return session;
  }

  findSession(id: string | undefined): Session | null {
    if (id === undefined) {
      return null;
    }
    const session = this.#sessions.get(id) ?? null;
    if (session !== null && session.expiresAt <= Date.now()) {
      this.#sessions.delete(id);
      return null;
    }
    return session;
  }

  // A refreshed session keeps its id and its lifetime.
  replaceTokens(id: string, tokens: SessionTokens): Session | null {
    const session = this.#sessions.get(id) ?? null;
    if (session !== null) {
      session.tokens = tokens;
    }
    return session;
  }

  deleteSession(id: string): boolean {
    return this.#sessions.delete(id);
  }

  savePendingSignIn(pending: Omit<PendingSignIn, 'expiresAt'>): PendingSignIn {
    this.#dropExpiredPendingSignIns();
    const saved: PendingSignIn = { ...pending, expiresAt: Date.now() + PENDING_SIGN_IN_LIFETIME_MS };
    this.#pendingSignIns.set(saved.checks.state, saved);
    return saved;
  }

  // A pending sign-in is single use: taking it removes it. It is only for the
  // browser that started it: anyone could otherwise have someone else's browser
  // finish a sign-in of their own, and work under their identity unawares.
  // Another browser leaves it there, for the one that started it.
  takePendingSignIn(state: string, browser: string): PendingSignIn | null {
    const pending = this.#pendingSignIns.get(state) ?? null;
    if (pending === null || pending.browser !== browser) {
      return null;
    }
    this.#pendingSignIns.delete(state);
    return pending.expiresAt <= Date.now() ? null : pending;
  }

  #dropExpiredPendingSignIns(): number {
    const now = Date.now();
    let dropped = 0;
    for (const [state, pending] of this.#pendingSignIns) {
      if (pending.expiresAt <= now) {
        this.#pendingSignIns.delete(state);
        dropped += 1;
      }
    }
    return dropped;
  }
}
