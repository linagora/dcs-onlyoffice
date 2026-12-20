import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { acceptsPage, sendMessagePage } from '../pages.ts';
import type { OidcClient, SignInResult } from './oidc.ts';
import { PENDING_SIGN_IN_LIFETIME_MS, type PendingSignIn, type Session, type SessionStore } from './sessions.ts';

declare module 'fastify' {
  interface FastifyRequest {
    session: Session | null;
  }
}

// What happens at each sign-in, before the person's session starts, which
// leaves the sign-in to go on whatever it meets.
export type SignInHandler = (signIn: SignInResult, log: FastifyBaseLogger) => Promise<void>;

export interface AuthDependencies {
  oidc: OidcClient;
  sessions: SessionStore;
  portalPublicUrl: string;
  onSignIn: SignInHandler | null;
}

interface LoginQuery {
  returnTo?: string;
}

interface CallbackQuery {
  state?: string;
  error?: string;
}

// The cookie of a person's session. With the __Host- prefix, no other host of
// the domain can set it, and put the person in someone else's session.
export const SESSION_COOKIE = '__Host-dcs_session';
const COOKIE_OPTIONS = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' } as const;

// The cookie that tells the browser that starts the sign-in of that state from
// any other, until the person returns from the provider: one for each, so that
// sign-ins started together, in several tabs, can all finish. With the __Host-
// prefix, no other host of the domain can set it. Lax, since the provider
// sends the person back from another site.
function signInCookie(state: string): string {
  return `__Host-dcs_sign_in_${state}`;
}

// The states the portal draws: 32 random bytes, in base64url. Anything else
// that a callback brings names no sign-in, and may not go in a cookie's name.
const STATE = /^[A-Za-z0-9_-]{43}$/;

// The public keys of the portal's own keys: a provider that registers the
// portal by its key set reads them there (jwks_uri).
export const KEY_SET_PATH = '/.well-known/jwks.json';

// The Document Server calls /internal by the portal's internal address, and
// these routes answer it alone (document-server-routes.ts). The editor
// fetches the plugin's files without credentials.
const PUBLIC_PATH_PREFIXES = ['/healthz', '/static/', '/plugin/', '/auth/', '/internal/', KEY_SET_PATH];

export function registerAuth(app: FastifyInstance, deps: AuthDependencies): FastifyInstance {
  app.decorateRequest('session', null);

  app.addHook('onRequest', async (request, reply) => {
    if (isPublicPath(request.url)) {
      return;
    }
    const session = deps.sessions.findSession(request.cookies[SESSION_COOKIE]);
    if (session === null) {
      return rejectAnonymous(request, reply);
    }
    request.session = session;
  });

  app.get(KEY_SET_PATH, async (_request, reply) => reply.type('application/json').send(deps.oidc.publishedKeySet()));

  app.get<{ Querystring: LoginQuery }>('/auth/login', async (request, reply) => {
    const authorization = await deps.oidc.startAuthorization();
    const browser = randomBytes(32).toString('base64url');
    deps.sessions.savePendingSignIn({ checks: authorization.checks, browser, returnTo: safeReturnPath(request.query.returnTo) });
    return reply
      .setCookie(signInCookie(authorization.checks.state), browser, { ...COOKIE_OPTIONS, maxAge: PENDING_SIGN_IN_LIFETIME_MS / 1000 })
      .redirect(authorization.url.href, 303);
  });

  app.get<{ Querystring: CallbackQuery }>('/auth/callback', async (request, reply) => {
    const { state } = request.query;
    let pending: PendingSignIn | null = null;
    if (typeof state === 'string' && STATE.test(state)) {
      const browser = request.cookies[signInCookie(state)];
      if (browser !== undefined) {
        pending = deps.sessions.takePendingSignIn(state, browser);
        // The cookie goes with its sign-in, even one that the portal no
        // longer knows, as after a restart.
        reply.clearCookie(signInCookie(state), COOKIE_OPTIONS);
      }
    }
    if (request.query.error !== undefined) {
      return sendMessagePage(reply, 403, 'Sign-in refused', `The identity provider refused the sign-in (${request.query.error}).`);
    }
    if (pending === null) {
      return sendMessagePage(reply, 400, 'Sign-in expired', 'This sign-in attempt has expired, was already used, or started in another browser.');
    }
    let result: SignInResult;
    try {
      result = await deps.oidc.completeAuthorization(new URL(request.url, deps.portalPublicUrl), pending.checks);
    } catch (error: unknown) {
      // What the provider answered, which may describe its setup, stays in
      // the log.
      request.log.warn({ err: error }, 'The sign-in could not be completed');
      return sendMessagePage(reply, 400, 'Sign-in failed', 'The sign-in could not be completed. Please sign in again.');
    }
    if (deps.onSignIn !== null) {
      await deps.onSignIn(result, request.log);
    }
    const session = deps.sessions.createSession(result.user, result.tokens);
    request.log.info({ user: session.user.id }, 'Signed in');
    return reply
      .setCookie(SESSION_COOKIE, session.id, { ...COOKIE_OPTIONS, expires: new Date(session.expiresAt) })
      .redirect(pending.returnTo, 303);
  });

  app.post('/auth/logout', async (request, reply) => {
    const session = deps.sessions.findSession(request.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, COOKIE_OPTIONS);
    if (session === null) {
      return reply.redirect('/', 303);
    }
    deps.sessions.deleteSession(session.id);
    request.log.info({ user: session.user.id }, 'Signed out');
    return reply.redirect((await deps.oidc.endSessionUrl(session.tokens.idToken)).href, 303);
  });

  return app;
}

// Protected routes run after the authentication hook, which guarantees a session.
export function requireSession(request: FastifyRequest): Session {
  if (request.session === null) {
    throw new Error(`No session on protected route ${request.url}`);
  }
  return request.session;
}

async function rejectAnonymous(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  // A page that a browser navigates to leads to the sign-in; any other call
  // is refused.
  const wantsPage = request.method === 'GET' && acceptsPage(request);
  if (wantsPage) {
    return reply.redirect(`/auth/login?returnTo=${encodeURIComponent(request.url)}`, 303);
  }
  return reply.code(401).send({ error: 'Authentication required' });
}

function isPublicPath(url: string): boolean {
  const path = url.split('?', 1)[0] ?? '';
  return PUBLIC_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
}

// Only same-origin paths are accepted, so the sign-in cannot redirect elsewhere.
function safeReturnPath(returnTo: string | undefined): string {
  if (returnTo === undefined || !returnTo.startsWith('/') || returnTo.startsWith('//') || returnTo.includes('\\')) {
    return '/';
  }
  return returnTo;
}
