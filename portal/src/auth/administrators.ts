import type { UserIdentity } from './sessions.ts';

// Members of the group of administrators registered at the IdP, which the
// policy service and OpenTDF's authorization also name: the portal reads its
// name from ADMINISTRATORS_GROUP, and the groups at sign-in.
export function isAdministrator(user: UserIdentity): boolean {
  return user.administrator;
}
