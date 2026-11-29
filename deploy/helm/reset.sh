#!/usr/bin/env bash
# Deletes the data of a release of the chart deploy/helm/dcs, as
# `docker compose down -v` does for the Compose stack, and starts it again as
# freshly installed: the stored documents, and the database with OpenTDF's
# policy and keys, the clearance directory and the journal. The policy service
# then adds its seed clearances again, the provisioning job applies the KAS
# key and the attributes again, and the portal copies the demo documents.
#
# Keeps the release's Secret, its volumes and certificates, and the accounts
# and groups at the OpenID Connect provider. Does not use Helm: the release
# keeps its revision, chart and values.
#
# Usage: deploy/helm/reset.sh <namespace> [--yes]
# kubectl's current context names the cluster. Requires kubectl and jq.
set -euo pipefail

if [ $# -lt 1 ] || [ $# -gt 2 ] || { [ $# -eq 2 ] && [ "$2" != "--yes" ]; }; then
  echo "usage: $0 <namespace> [--yes]" >&2
  exit 2
fi
namespace=$1

for tool in kubectl jq; do
  if ! command -v "$tool" > /dev/null; then
    echo "$tool is required" >&2
    exit 1
  fi
done

k() {
  kubectl --namespace "$namespace" "$@"
}

deployments="portal policy opentdf onlyoffice"
selector='app.kubernetes.io/part-of=dcs-onlyoffice,app.kubernetes.io/name in (portal,policy,opentdf,onlyoffice)'

for deployment in $deployments; do
  k get deployment "$deployment" > /dev/null
done
k get statefulset postgres > /dev/null
provisioning=$(k get jobs -l app.kubernetes.io/part-of=dcs-onlyoffice,app.kubernetes.io/name=opentdf-provisioning,app.kubernetes.io/managed-by=Helm -o json |
  jq -c '.items | max_by(.metadata.creationTimestamp) // empty')
if [ -z "$provisioning" ]; then
  echo "no provisioning job of the release in $namespace" >&2
  exit 1
fi

context=$(kubectl config current-context)
echo "Deletes the stored documents and the database of the stack in namespace $namespace, context $context."
if [ "${2:-}" != "--yes" ]; then
  printf 'Type the namespace to go on: '
  read -r answer
  if [ "$answer" != "$namespace" ]; then
    echo "nothing done" >&2
    exit 1
  fi
fi

# No more editing sessions, nor saves into the documents.
echo "Stopping the Document Server"
k scale deployment onlyoffice --replicas=0 > /dev/null

echo "Deleting the stored documents"
k exec deployment/portal -c portal -- find /data/documents -mindepth 1 -delete

echo "Stopping the portal, the policy service and OpenTDF"
k scale deployment portal policy opentdf --replicas=0 > /dev/null
waited=0
while [ -n "$(k get pods -l "$selector" -o name)" ]; do
  if [ "$waited" -ge 300 ]; then
    echo "the stack's pods are still running after 5 minutes" >&2
    exit 1
  fi
  sleep 5
  waited=$((waited + 5))
done

# Roles belong to the server, and survive: the setup gives them their
# passwords and rights again, in the new database.
echo "Deleting the database"
# The container's environment holds the superuser's name and password.
# shellcheck disable=SC2016
k exec postgres-0 -c postgres -- sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -q -h 127.0.0.1 -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS opentdf WITH (FORCE)" -c "CREATE DATABASE opentdf OWNER opentdf"'
echo "Setting up the database"
k exec postgres-0 -c database-setup -- sh /setup/setup.sh

echo "Starting the stack"
k scale deployment portal policy opentdf onlyoffice --replicas=1 > /dev/null

# A copy of the release's provisioning job, which Helm does not manage.
job="opentdf-provisioning-reset-$(date +%Y%m%d%H%M%S)"
echo "$provisioning" | jq --arg name "$job" '
  def own: with_entries(select(.key != "app.kubernetes.io/managed-by" and .key != "helm.sh/chart"
    and (.key | test("(^|/)(controller-uid|job-name)$") | not)));
  {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {name: $name, labels: (.metadata.labels | own)},
    spec: {
      backoffLimit: .spec.backoffLimit,
      template: (.spec.template | .metadata = {labels: (.metadata.labels | own)})
    }
  }' | k create -f - > /dev/null

for deployment in $deployments; do
  k rollout status deployment "$deployment" --timeout=15m
done

echo "Provisioning OpenTDF ($job)"
waited=0
while :; do
  conditions=$(k get job "$job" -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type} {end}')
  case " $conditions" in
    *" Complete "*) break ;;
    *" Failed "*)
      echo "the provisioning failed: kubectl --namespace $namespace logs job/$job" >&2
      exit 1 ;;
  esac
  if [ "$waited" -ge 900 ]; then
    echo "the provisioning has not ended after 15 minutes: kubectl --namespace $namespace logs job/$job" >&2
    exit 1
  fi
  sleep 5
  waited=$((waited + 5))
done
k delete job "$job" > /dev/null

echo "The stack runs again as freshly installed."
