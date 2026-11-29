#!/bin/sh
# Starts the OpenTDF platform with this stack's authorization policy, which
# gives OpenTDF's roles to the groups and the client that the deployment's IdP
# registers. The platform image is distroless: its static BusyBox runs this
# script.
#
# The policy is appended to the built-in one, through the environment variable
# that overrides server.auth.policy.extension in opentdf.yaml:
# - the members of ADMINISTRATORS_GROUP get the admin role, and those of
#   USERS_GROUP the standard role, as the access token's groups claim names
#   them;
# - the client PROVISIONER_CLIENT_ID, with which the provisioning job writes
#   OpenTDF's KAS key and attributes, gets the admin role: the IdP allows it
#   the client credentials grant only, so that no person can hold its tokens;
# - the built-in policy also gives roles to the groups opentdf-admin and
#   opentdf-standard, which the deny lines take back. Groups named after
#   OpenTDF's roles, admin and standard, still hold them: the IdP must release
#   no such group (docs/hosting.md).
# Unset or empty, each of these settings takes the name that the standalone
# profile's IdP registers. OIDC_CLIENT_ID, the portal's client, has no default.
set -eu

administrators=${ADMINISTRATORS_GROUP:-dcs-maquette-admin}
users=${USERS_GROUP:-dcs-maquette}
provisioner=${PROVISIONER_CLIENT_ID:-dcs-provisioner}

# Each name goes into a line of the policy, which is CSV: a comma, a quote or
# a line break would change the rule, or add one.
for setting in "ADMINISTRATORS_GROUP=$administrators" "USERS_GROUP=$users" "PROVISIONER_CLIENT_ID=$provisioner"; do
  case "${setting#*=}" in
    *[!A-Za-z0-9._@-]*)
      echo "${setting%%=*} may only hold letters, digits, dots, underscores, at signs and hyphens: ${setting#*=}" >&2
      exit 1 ;;
  esac
done

# A group's members are the subject role:<group>, beside role:unknown, which
# every caller is. A group named after one of OpenTDF's roles would give a
# role to others than its members, and one of the built-in groups would get
# no role, since the deny lines take them back.
for setting in "ADMINISTRATORS_GROUP=$administrators" "USERS_GROUP=$users"; do
  case "${setting#*=}" in
    admin | standard | unknown | opentdf-admin | opentdf-standard)
      echo "${setting%%=*} may not be ${setting#*=}, a name that OpenTDF's authorization reserves" >&2
      exit 1 ;;
  esac
done

# Every token a person gets through the portal names the portal's client:
# were it the provisioning client, every person would be an administrator.
portal=${OIDC_CLIENT_ID:-}
if [ "$portal" = "" ]; then
  echo "OIDC_CLIENT_ID must name the portal's client, which the provisioning client may not be" >&2
  exit 1
fi
if [ "$provisioner" = "$portal" ]; then
  echo "PROVISIONER_CLIENT_ID may not be the portal's client, OIDC_CLIENT_ID: $provisioner" >&2
  exit 1
fi

OPENTDF_SERVER_AUTH_POLICY_EXTENSION="g, role:$administrators, role:admin
g, role:$users, role:standard
g, client:$provisioner, role:admin
p, role:opentdf-admin, *, *, deny
p, role:opentdf-standard, *, *, deny"
export OPENTDF_SERVER_AUTH_POLICY_EXTENSION

exec /usr/bin/opentdf "$@"
