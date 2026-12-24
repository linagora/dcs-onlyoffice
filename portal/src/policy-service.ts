import type { UserIdentity } from './auth/sessions.ts';

// A call to the policy service.
export interface PolicyCall {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  // Sent as JSON.
  body?: unknown;
  // The person the call is for, whom the service decides for.
  user?: UserIdentity | null;
  // The secret of a route that takes its own, sent in place of the client
  // secret: the clearance directory's administration's.
  routeSecret?: string | null;
  timeoutMs?: number | null;
}

// The policy service, which answers its clients only: every call carries the
// client secret, or the secret of a route that takes its own (SECURITY.md).
export class PolicyService {
  readonly #url: URL;
  readonly #clientSecret: string;

  constructor(url: string, clientSecret: string) {
    this.#url = new URL(url);
    this.#clientSecret = clientSecret;
  }

  // The address of a path of the service; null for a path that would name
  // another host, as one that starts with "//", or with a backslash, which
  // URLs read as a slash, does.
  addressOf(path: string): URL | null {
    const address = new URL(path.replace(/^[/\\]+/, '/'), this.#url);
    return address.origin === this.#url.origin ? address : null;
  }

  // The service's answer to a call at a path of it.
  async call(path: string, { method = 'GET', body = null, user = null, routeSecret = null, timeoutMs = null }: PolicyCall = {}): Promise<Response> {
    const address = this.addressOf(path);
    if (address === null) {
      throw new Error(`${path} is no path of the policy service`);
    }
    return fetch(address, {
      method,
      headers: {
        Authorization: `Bearer ${routeSecret ?? this.#clientSecret}`,
        ...(user === null ? {} : identityHeaders(user)),
        ...(body === null ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === null ? null : JSON.stringify(body),
      signal: timeoutMs === null ? null : AbortSignal.timeout(timeoutMs),
    });
  }

  // The JSON that the service answers a call with; null for a 404 when
  // `absentIfUnknown`.
  async json(path: string, call: PolicyCall & { absentIfUnknown?: boolean } = {}): Promise<unknown> {
    const response = await this.call(path, call);
    if (call.absentIfUnknown === true && response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`The policy service answered ${response.status} for ${path}`);
    }
    return response.json();
  }
}

// Header values must stay ASCII, so free-text fields are URI-encoded. The
// service knows the person by the issuer of their identity and their subject,
// their id.
export function identityHeaders(user: UserIdentity): Record<string, string> {
  return {
    'X-User-Issuer': encodeURIComponent(user.issuer),
    'X-User-Id': encodeURIComponent(user.id),
    'X-User-Name': encodeURIComponent(user.name),
    'X-User-Email': encodeURIComponent(user.email ?? ''),
    'X-User-Groups': user.groups.map(encodeURIComponent).join(','),
  };
}
