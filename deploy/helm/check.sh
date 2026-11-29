#!/usr/bin/env bash
# The chart's rendering check, which the CI runs: the chart passes
# helm lint --strict with the settings it requires and network policies, for
# each Document Server, and the Document Server's manifest holds the image,
# the folders, the startup probe and the memory of the one it names. The
# folders are those of deploy/docker-compose*.yml, written out here; their
# volumes start with what the image holds there, as Docker's do.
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

# render [<Document Server>]: lints the chart with documentServer.engine set
# to the Document Server, or unset without one, then keeps the Document
# Server's manifest for holds and lacks.
render() {
  values=("${REQUIRED[@]}")
  label="the default values"
  if [ $# -gt 0 ]; then
    values+=(--set "documentServer.engine=$1")
    label=$1
  fi
  helm lint --strict dcs "${values[@]}"
  manifest=$(helm template dcs dcs "${values[@]}" --show-only templates/onlyoffice.yaml)
}

# holds <line>...: the manifest holds each line.
holds() {
  local line
  for line in "$@"; do
    if ! grep -qF -- "$line" <<< "$manifest"; then
      echo "the Document Server of $label lacks: $line" >&2
      exit 1
    fi
  done
}

# lacks <text>...: the manifest holds none of them.
lacks() {
  local text
  for text in "$@"; do
    if grep -qF -- "$text" <<< "$manifest"; then
      echo "the Document Server of $label holds: $text" >&2
      exit 1
    fi
  done
}

# starts <command>: the startup probe runs that shell command.
starts() {
  local command
  command=$(grep -A 2 'startupProbe:' <<< "$manifest" | sed -n 's/^ *command: \["sh", "-c", "\(.*\)"]$/\1/p')
  if [ "$command" != "$1" ]; then
    echo "the Document Server of $label starts on: ${command:-no command}, not: $1" >&2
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
  "memory: 3Gi"
lacks /var/www/onlyoffice /var/log/onlyoffice /etc/onlyoffice "memory: 2Gi"
starts "curl -fsS http://localhost/healthcheck | grep -q true"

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

echo "The chart renders each Document Server."
