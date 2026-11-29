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
#   opentdf-standard, which the deny lines take back: only this stack's groups
#   get a role.
# Unset or empty, each setting takes the name that the standalone profile's
# IdP registers.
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

OPENTDF_SERVER_AUTH_POLICY_EXTENSION="g, role:$administrators, role:admin
g, role:$users, role:standard
g, client:$provisioner, role:admin
p, role:opentdf-admin, *, *, deny
p, role:opentdf-standard, *, *, deny"
export OPENTDF_SERVER_AUTH_POLICY_EXTENSION

exec /usr/bin/opentdf "$@"
