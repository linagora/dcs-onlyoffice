#!/usr/bin/env bash
# The chart's rendering check, which the CI runs: the chart passes
# helm lint --strict with the settings it requires and network policies, for
# each Document Server, and the Document Server's manifest holds the image,
# the folders, the startup probe and the memory of the one it names, and for
# ElixirOffice its amd64 nodes and the fonts its image ships. The folders are
# those of deploy/docker-compose*.yml, written out here; their volumes start
# with what the image holds there, as Docker's do. The policy service's
# manifest readies SoftHSM's token in a volume of its own, or reaches the
# module the values name, and gives the service no private key; the portal's
# manifest readies the portal's token alike, unless it uses a shared secret.
# The policy service reads the SPIFs and policy settings that the values give,
# else the image's, the policy that governs outside missions that they name,
# else the image's demo policy, and the trust anchors of mission profiles and
# of policy authorities from the Secret when it holds them. The policy service, the
# portal and the provisioning job hold the secret of the service's clients. The network policies let the
# policy service reach the sources of certificate status, unless the values
# forbid fetching it.
#
# Requires helm.
#
# Usage: deploy/helm/check.sh
set -euo pipefail

command -v helm > /dev/null || { echo "helm is required" >&2; exit 1; }
cd "$(dirname "$0")"
REQUIRED=(
  --set domain=dcs.test --set existingSecret=dcs-stack --set images.tag=sha-0000000
  --set oidc.issuer=https://idp.dcs.test/
  --set networkPolicy.enabled=true --set 'networkPolicy.ingressController[0].podSelector.matchLabels.app=ingress'
)

# render [<Document Server> [<setting>=<value>...]]: lints the chart with
# documentServer.engine set to the Document Server, or unset without one, and
# the other settings given, then keeps the Document Server's manifest for
# holds and lacks.
render() {
  local setting
  values=("${REQUIRED[@]}")
  label="the Document Server of the default values"
  if [ $# -gt 0 ]; then
    values+=(--set "documentServer.engine=$1")
    label="the Document Server of $1"
    shift
    for setting in "$@"; do
      values+=(--set "$setting")
      label+=" with $setting"
    done
  fi
  helm lint --strict dcs "${values[@]}"
  manifest=$(helm template dcs dcs "${values[@]}" --show-only templates/onlyoffice.yaml)
}

# render_template <label> <template> [<setting>=<value>...]: lints the chart
# with the settings given, then keeps the template's manifest for holds and
# lacks.
render_template() {
  local setting template=$2
  label=$1
  shift 2
  values=("${REQUIRED[@]}")
  for setting in "$@"; do
    values+=(--set "$setting")
    label+=" with $setting"
  done
  helm lint --strict dcs "${values[@]}"
  manifest=$(helm template dcs dcs "${values[@]}" --show-only "templates/$template")
}

# render_policy [<setting>=<value>...]: the policy service's manifest.
render_policy() {
  render_template "the policy service" policy.yaml "$@"
}

# render_network [<setting>=<value>...]: the network policies.
render_network() {
  render_template "the network policies" networkpolicy.yaml "$@"
}

# holds <line>...: the manifest holds each line.
holds() {
  local line
  for line in "$@"; do
    if ! grep -qF -- "$line" <<< "$manifest"; then
      echo "$label lacks: $line" >&2
      exit 1
    fi
  done
}

# lacks <text>...: the manifest holds none of them.
lacks() {
  local text
  for text in "$@"; do
    if grep -qF -- "$text" <<< "$manifest"; then
      echo "$label holds: $text" >&2
      exit 1
    fi
  done
}

# governs <value>: the policy service's GOVERNING_POLICY has that value, as
# the manifest writes it.
governs() {
  local value
  value=$(grep -A 1 -e '- name: GOVERNING_POLICY' <<< "$manifest" | sed -n 's/^ *value: //p')
  if [ "$value" != "$1" ]; then
    echo "$label has the governing policy ${value:-unset}, not: $1" >&2
    exit 1
  fi
}

# starts <command>: the startup probe runs that shell command.
starts() {
  local command
  command=$(grep -A 2 'startupProbe:' <<< "$manifest" | sed -n 's/^ *command: \["sh", "-c", "\(.*\)"]$/\1/p')
  if [ "$command" != "$1" ]; then
    echo "$label starts on: ${command:-no command}, not: $1" >&2
    exit 1
  fi
}

# sets <variable> <value>: the manifest's environment sets the variable to the
# value, as the manifest writes it.
sets() {
  local value
  value=$(grep -A 1 -- "- name: $1\$" <<< "$manifest" | sed -n 's/^ *value: \(.*\)$/\1/p' || true)
  if [ "$value" != "$2" ]; then
    echo "$label sets $1 to: ${value:-nothing}, not: $2" >&2
    exit 1
  fi
}

# ONLYOFFICE Docs, without the setting (deploy/docker-compose.yml), whose
# entrypoint tails the logs last.
render
holds "image: ghcr.io/linagora/dcs-onlyoffice/onlyoffice:sha-0000000" \
  "mountPath: /var/www/onlyoffice/Data" \
  "mountPath: /var/log/onlyoffice" \
  "mountPath: /etc/onlyoffice/documentserver/local-production-linux.json" \
  "copy /var/www/onlyoffice/Data /seed/data" \
  "copy /var/log/onlyoffice /seed/logs" \
  "memory: 2Gi"
lacks kubernetes.io/arch GENERATE_FONTS
starts "pgrep -f 'xargs tail -[F]' > /dev/null && curl -fsS http://localhost/healthcheck | grep -q true"

# Euro-Office (deploy/docker-compose.euro-office.yml), whose entrypoint tails
# no log, and which also runs PostgreSQL, Redis and RabbitMQ.
render euro-office
holds "image: ghcr.io/linagora/dcs-onlyoffice/euro-office:sha-0000000" \
  "mountPath: /var/www/euro-office/Data" \
  "mountPath: /var/log/euro-office" \
  "mountPath: /etc/euro-office/documentserver/local-production-linux.json" \
  "copy /var/www/euro-office/Data /seed/data" \
  "copy /var/log/euro-office /seed/logs" \
  "memory: 2Gi"
lacks /var/www/onlyoffice /var/log/onlyoffice /etc/onlyoffice "memory: 3Gi" kubernetes.io/arch GENERATE_FONTS
starts "curl -fsS http://localhost/healthcheck | grep -q true"

# ElixirOffice (deploy/docker-compose.elixiroffice.yml), built on Euro-Office
# and published for linux/amd64 only, with the fonts its image ships.
render elixiroffice
holds "image: ghcr.io/linagora/dcs-onlyoffice/elixiroffice:sha-0000000" \
  "mountPath: /var/www/elixiroffice/Data" \
  "mountPath: /var/log/elixiroffice" \
  "mountPath: /etc/elixiroffice/documentserver/local-production-linux.json" \
  "copy /var/www/elixiroffice/Data /seed/data" \
  "copy /var/log/elixiroffice /seed/logs" \
  "memory: 2Gi" \
  "kubernetes.io/arch: amd64"
lacks /var/www/onlyoffice /var/log/onlyoffice /etc/onlyoffice /var/www/euro-office /var/log/euro-office /etc/euro-office "memory: 3Gi"
sets GENERATE_FONTS '"false"'
starts "curl -fsS http://localhost/healthcheck | grep -q true"

# The nodes that the values pick stay picked, among the amd64 ones, whatever
# architecture the values name.
render elixiroffice scheduling.nodeSelector.pool=documents 'scheduling.nodeSelector.kubernetes\.io/arch=arm64'
holds "kubernetes.io/arch: amd64" "pool: documents"
lacks arm64

# A Document Server the chart does not know, such as a misspelt one, stops the
# rendering, rather than deploying an image that no one publishes.
if error=$(helm template dcs dcs "${REQUIRED[@]}" --set documentServer.engine=euro_office 2>&1 > /dev/null); then
  echo "the chart renders a Document Server it does not know" >&2
  exit 1
fi
if ! grep -qF documentServer.engine <<< "$error"; then
  echo "the chart stops on an unknown Document Server without naming the setting: $error" >&2
  exit 1
fi

# The policy service signs with the two keys of SoftHSM's token, in a volume
# of its own that an init container readies, which the node user may write
# to; no setting gives it a private key (ADR 0012, ADR 0013).
render_policy
holds "claimName: label-authority-token" \
  'command: ["node", "src/provision-token.ts"]' \
  "mountPath: /var/lib/softhsm/tokens" \
  'value: "/usr/lib/softhsm/libsofthsm2.so"' \
  'value: "binding-signer"' \
  'value: "bound-label-signer"' \
  "key: PKCS11_PIN" \
  "key: PKCS11_SO_PIN" \
  "key: BOUND_LABEL_SIGNING_CERTIFICATE" \
  "fsGroup: 1000" \
  "name: BINDING_STATUS_FETCH"
lacks "key: BINDING_SIGNING_KEY"

# The token's volume asks for 1Gi: a block storage driver refuses a claim
# below its minimum size, which leaves the policy service's pod pending.
holds "storage: 1Gi"

# The policy service answers its clients only, the portal and the
# provisioning job, which hold the secret it shares with them.
holds "key: POLICY_CLIENT_SECRET"
render_template "the portal" portal.yaml
holds "key: POLICY_CLIENT_SECRET"
render_template "OpenTDF's provisioning job" opentdf.yaml
holds "key: POLICY_CLIENT_SECRET"

# The provisioning job makes the KAS key the values name the one new
# envelopes are sealed for, and rotates to another at a release that names it.
holds "name: KAS_KEY_ID" 'value: "hybrid-1"'
render_template "OpenTDF's provisioning job" opentdf.yaml opentdf.kasKeyId=hybrid-2
holds 'value: "hybrid-2"'

# The portal signs its client assertions with its key in SoftHSM's token, and
# decrypts the ID tokens that a provider encrypts to it with another, in a
# volume of its own that an init container readies, which the node user may
# write to; with a shared secret, it has no token.
render_template "the portal" portal.yaml
holds "claimName: portal-token" \
  'command: ["node", "src/provision-portal-token.ts"]' \
  "mountPath: /var/lib/softhsm/tokens" \
  'value: "private_key_jwt"' \
  'value: "portal-client"' \
  'value: "portal-decryption"' \
  "key: TOKEN_DECRYPTION_CERTIFICATE" \
  "key: PORTAL_PKCS11_PIN" \
  "key: PORTAL_PKCS11_SO_PIN" \
  "fsGroup: 1000"
for method in client_secret_jwt client_secret_basic; do
  render_template "the portal with a shared secret" portal.yaml "oidc.tokenEndpointAuthMethod=$method"
  sets OIDC_TOKEN_ENDPOINT_AUTH_METHOD "\"$method\""
  holds "key: OIDC_CLIENT_SECRET"
  lacks portal-token provision-portal-token PORTAL_PKCS11
done

# The portal signs its authorization requests only when the values ask for it.
render_template "the portal" portal.yaml
sets OIDC_SIGNED_AUTHORIZATION_REQUEST '"false"'
render_template "the portal" portal.yaml oidc.signedAuthorizationRequest=true
sets OIDC_SIGNED_AUTHORIZATION_REQUEST '"true"'

# The policy service fetches certificate status from the sources the PKI
# publishes, anywhere unless the values narrow them, and not at all when the
# values say false.
render_network
holds "name: dcs-to-status-sources" "cidr: 0.0.0.0/0" "port: 389"
render_policy policy.statusFetch=false
holds 'value: "false"'
render_network policy.statusFetch=false
lacks to-status-sources

# With clearance seeds, the pod mounts both volumes.
render_policy 'policy.seeds.demo\.json=[]'
holds "claimName: label-authority-token" "mountPath: /var/lib/softhsm/tokens" "configMap:" "mountPath: /directory/seeds"

# With the deployment's SPIFs and the policy settings beside them, the policy
# service reads them in place of the image's (ADR 0020); without them, the
# image's. The policy that governs outside missions is the one the values
# name, else the demo policy among the image's, else the only one of the
# deployment's (ADR 0025).
render_policy 'policy.spifs.national\.spif\.json=settings'
holds "name: policy-spifs" "national.spif.json: settings" "mountPath: /spif" 'value: /spif'
governs '""'
render_policy 'policy.spifs.national\.spif\.json=settings' policy.governingPolicy=NATIONAL
governs '"NATIONAL"'
render_policy
holds 'value: /repo/deploy/spif'
lacks "mountPath: /spif" "policy-spifs"
governs '"DEMO-FR"'

# The policy service reads the trust anchors of each role of mission
# profiles, and those of the policy authorities, from the Secret when it
# holds them: without the latter, it refuses a profile that designates a
# signed SPIF (ADR 0018, ADR 0021).
render_policy
for anchors in MISSION_AUTHORITY_TRUST_ANCHORS ENDORSING_AUTHORITY_TRUST_ANCHORS POLICY_AUTHORITY_TRUST_ANCHORS; do
  read_from_secret=$(grep -A 1 -F -- "key: $anchors" <<< "$manifest" || true)
  if ! grep -qF "optional: true" <<< "$read_from_secret"; then
    echo "$label does not read $anchors from the Secret as an optional key" >&2
    exit 1
  fi
done

# A hardware token's module, which the image holds: no volume, no init
# container, no security officer's PIN.
render_policy policy.labelAuthorityToken.module=/opt/hsm/libvendor.so
holds 'value: "/opt/hsm/libvendor.so"' "key: PKCS11_PIN"
lacks label-authority-token provision-token PKCS11_SO_PIN softhsm

echo "The chart renders each Document Server, the label authority's token, the portal's token, the security policies, and the sources of certificate status."
