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

# Waits until a job completes, for at most $2 seconds; $3 names it.
wait_job() {
  local job=$1 limit=$2 what=$3 waited=0 conditions
  while :; do
    conditions=$(k get job "$job" -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type} {end}')
    case " $conditions" in
      *" Complete "*) return ;;
      *" Failed "*)
        echo "$what failed: kubectl --namespace $namespace logs job/$job" >&2
        exit 1 ;;
    esac
    if [ "$waited" -ge "$limit" ]; then
      echo "$what has not ended after $((limit / 60)) minutes: kubectl --namespace $namespace logs job/$job" >&2
      exit 1
    fi
    sleep 5
    waited=$((waited + 5))
  done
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

# No more editing sessions, saves into the documents nor uploads: every pod
# that writes the documents has ended before they go.
echo "Stopping the stack"
k scale deployment onlyoffice portal policy opentdf --replicas=0 > /dev/null
waited=0
while [ -n "$(k get pods -l "$selector" -o name)" ]; do
  if [ "$waited" -ge 300 ]; then
    echo "the stack's pods are still running after 5 minutes" >&2
    exit 1
  fi
  sleep 5
  waited=$((waited + 5))
done

# A job of the portal's pod, with its image, user, volumes and scheduling,
# empties the documents' volume, which no pod of the stack mounts any more.
cleanup="documents-reset-$(date +%Y%m%d%H%M%S)"
echo "Deleting the stored documents ($cleanup)"
k get deployment portal -o json | jq --arg name "$cleanup" '
  (.spec.template.metadata.labels
    | with_entries(select(.key != "app.kubernetes.io/managed-by" and .key != "helm.sh/chart"))
    | .["app.kubernetes.io/name"] = "documents-reset") as $labels
  | {
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: {name: $name, labels: $labels},
      spec: {
        backoffLimit: 0,
        template: {
          metadata: {labels: $labels},
          spec: (.spec.template.spec
            | del(.initContainers)
            | .restartPolicy = "Never"
            | .containers = [.containers[] | select(.name == "portal")
                | {name: "documents-reset", image, imagePullPolicy, securityContext, resources, volumeMounts}
                | with_entries(select(.value != null))
                | .command = ["find", "/data/documents", "-mindepth", "1", "-delete"]])
        }
      }
    }' | k create -f - > /dev/null
wait_job "$cleanup" 300 "the deletion of the stored documents"
k delete job "$cleanup" > /dev/null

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
wait_job "$job" 900 "the provisioning"
k delete job "$job" > /dev/null

echo "The stack runs again as freshly installed."
