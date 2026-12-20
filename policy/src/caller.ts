import type { FastifyRequest } from 'fastify';
import type { SubjectIdentifier } from './directory/clearance.ts';

// The portal relay sends the caller's identity URI-encoded.
export function callerEmail(request: FastifyRequest): string | null {
  return headerText(request, 'x-user-email');
}

// The issuer of the caller's identity and the subject it names them by, as
// the token the portal received gives them, by which the clearance directory
// knows the caller; null without either.
export function callerSubjectIdentifier(request: FastifyRequest): SubjectIdentifier | null {
  const issuer = headerText(request, 'x-user-issuer');
  const subject = headerText(request, 'x-user-id');
  return issuer === null || subject === null ? null : { issuer, subject };
}

function headerText(request: FastifyRequest, name: string): string | null {
  const header = request.headers[name];
  const value = typeof header === 'string' ? decodeURIComponent(header) : '';
  return value === '' ? null : value;
}

// Whether the caller belongs to the group of administrators registered at the
// IdP, which the portal and OpenTDF's authorization also name. The relay sends
// the caller's groups URI-encoded, separated by commas.
export function callerIsAdministrator(request: FastifyRequest, administratorsGroup: string): boolean {
  const header = request.headers['x-user-groups'];
  const groups = typeof header === 'string' && header !== '' ? header.split(',').map(decodeURIComponent) : [];
  return groups.includes(administratorsGroup);
}

export interface CallerIdentity {
  id: string;
  name: string;
}

// The caller's user id and display name, which the relay sends URI-encoded;
// null without an id.
export function callerIdentity(request: FastifyRequest): CallerIdentity | null {
  const id = request.headers['x-user-id'];
  const name = request.headers['x-user-name'];
  const decodedId = typeof id === 'string' ? decodeURIComponent(id) : '';
  if (decodedId === '') {
    return null;
  }
  return { id: decodedId, name: typeof name === 'string' && name !== '' ? decodeURIComponent(name) : decodedId };
}
