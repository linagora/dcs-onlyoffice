# Kubernetes

The Helm chart [`deploy/helm/dcs`](../deploy/helm/dcs) runs the [hosted mode](hosting.md) on a Kubernetes cluster: the services of `deploy/docker-compose.yml` without the `standalone` profile, behind the cluster's ingress controller, with an external OpenID Connect provider. Its services keep their Compose names, `portal`, `policy`, `opentdf`, `onlyoffice` and `postgres`, so a namespace holds one release. The chart runs the stack on ONLYOFFICE Docs, Euro-Office or ElixirOffice ([Document Server](#document-server)).

## Requirements

- **The hosted mode's requirements** on DNS and on the provider: the three host names point to the ingress controller, and the provider registers the portal's client, the provisioning client and the groups ([hosting guide](hosting.md#requirements)).
- **An ingress controller** that passes websockets, which co-editing needs, and request bodies of up to 100 MiB, as the Compose proxy does for the portal's uploads and the Document Server: ingress-nginx stops them at 1 MiB unless the annotation `nginx.ingress.kubernetes.io/proxy-body-size` raises its limit. Each Ingress takes its certificate from the Secret `<host name>-tls`, which cert-manager can issue through the annotation of `ingress.annotations`; set `ingress.tls` to `false` when the controller holds the certificates.
- **Two ReadWriteOnce volumes**, from the default storage class or the one the values name: the database's (10 GiB) and the stored documents' (5 GiB).
- **About 1.5 CPU and 3 GiB of memory** in requests, 2 GiB of them for the Document Server, whichever [Document Server](#document-server) runs.
- **The images** that the CI publishes for linux/amd64 at each merge to `main`, `ghcr.io/linagora/dcs-onlyoffice/<component>:sha-<commit>`, where `<commit>` is the first 7 characters of the merge commit. Install the chart from that same commit: the chart and the images change together.

## Secret

The chart creates no secret. `existingSecret` names a Secret of the release's namespace that holds the stack's secrets under their names in `deploy/.env`, which `deploy/scripts/init-env.sh` generates: `ONLYOFFICE_JWT_SECRET`, `OIDC_CLIENT_SECRET`, `OPENTDF_PROVISIONER_CLIENT_SECRET`, `OPENTDF_DB_PASSWORD`, `OPENTDF_PLATFORM_DB_PASSWORD`, `OPENTDF_KAS_ROOT_KEY`, `DIRECTORY_DB_PASSWORD`, `DIRECTORY_READER_PASSWORD`, `JOURNAL_DB_PASSWORD`, `DIRECTORY_ADMINISTRATION_SECRET`, `BINDING_SIGNATURE_SECRET`, `BINDING_SIGNING_KEY`, `BINDING_SIGNING_CERTIFICATE` and, optionally, `BINDING_TRUST_ANCHORS` and `BINDING_PREVIOUS_CERTIFICATES`, the label authority's previous signing certificates. For instance, on a workstation, with the provider's client secrets set in `deploy/.env`:

```sh
deploy/scripts/init-env.sh
grep -E '^(ONLYOFFICE_JWT_SECRET|OIDC_CLIENT_SECRET|OPENTDF_PROVISIONER_CLIENT_SECRET|OPENTDF_DB_PASSWORD|OPENTDF_PLATFORM_DB_PASSWORD|OPENTDF_KAS_ROOT_KEY|DIRECTORY_DB_PASSWORD|DIRECTORY_READER_PASSWORD|JOURNAL_DB_PASSWORD|DIRECTORY_ADMINISTRATION_SECRET|BINDING_SIGNATURE_SECRET|BINDING_SIGNING_KEY|BINDING_SIGNING_CERTIFICATE|BINDING_TRUST_ANCHORS|BINDING_PREVIOUS_CERTIFICATES)=' deploy/.env |
  kubectl create secret generic dcs-stack --namespace dcs --from-env-file=/dev/stdin
```

`BINDING_AUTHORITY_KEY`, the demo authority's key, stays out of the cluster. As in hosted mode, never change `OPENTDF_KAS_ROOT_KEY` once the stack has started, nor `OPENTDF_DB_PASSWORD`, which PostgreSQL keeps from its first start.

## Install

A values file names the deployment, for instance:

```yaml
domain: dcs.example.com
existingSecret: dcs-stack
oidc:
  issuer: https://idp.example.com/
  clientId: dcs-portal
groups:
  users: dcs-users
  administrators: dcs-admins
ingress:
  className: nginx
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt
    nginx.ingress.kubernetes.io/proxy-body-size: 100m
```

```sh
helm upgrade --install dcs deploy/helm/dcs --namespace dcs \
  --values dcs.yaml --set images.tag=sha-<commit> \
  --wait --wait-for-jobs --timeout 20m
```

[`values.yaml`](../deploy/helm/dcs/values.yaml) describes every setting; those of the [hosted configuration](hosting.md#configuration) have their counterparts there, such as `portal.clearanceCheckSeconds`, `portal.sealedCopyExport`, `portal.copyGuard`, `policy.portionLockLeaseSeconds` and `policy.labelMappingFile`, which names a file of the image's `/repo/deploy/spif`.

The clearance directory starts from the image's `deploy/directory/seeds`, whose fictional accounts end in `@dcs.test`. To give the provider's accounts their clearances, pass a file in the format of the [hosting guide](hosting.md#accounts-and-clearances): `--set-file 'policy.seeds.hosted\.json'=hosted.json`.

## Document Server

The chart runs ONLYOFFICE Docs by default. To run the stack on Euro-Office or ElixirOffice, two of its forks ([Choose the Document Server](../README.md#choose-the-document-server)), set `documentServer.engine` in the values file to `euro-office` or `elixiroffice`, for instance:

```yaml
documentServer:
  engine: euro-office
```

The release then deploys the commit's image of that name, with the fork's folders and health check, under the same `onlyoffice` Service and Ingress, with the same configuration and secret. The forks run PostgreSQL, Redis and RabbitMQ inside their container, and keep co-editing changes in that database until the save ([SECURITY.md](../SECURITY.md#known-limitations)). They need no more memory than ONLYOFFICE Docs: over a replay of the demo, Euro-Office peaked at 1.5 GiB and ElixirOffice at 1.2 GiB, against 1.9 GiB for ONLYOFFICE Docs, so the chart requests 2 GiB for each (`documentServer.resources`). ElixirOffice publishes its images for linux/amd64 only: the chart adds `kubernetes.io/arch: amd64` to its pod's node selector, over any architecture that `scheduling.nodeSelector` names, and starts it with the fonts its image ships.

To switch from one Document Server to another, or back with `engine: onlyoffice`, wait until every editing session has ended, then run `helm upgrade` with the new value. The chart replaces the Document Server's pod rather than rolling it, and the new Document Server starts without the previous one's working files and logs; the stored documents, the journal, the clearances and the keys stay where they are, in the documents' volume, the database and the Secret.

## What runs

- `postgres`, a StatefulSet whose `database-setup` container runs `deploy/postgres/setup.sh` at each start of the pod. The database's Service sends connections only once the setup has run, and the other services wait for them.
- `policy`, `opentdf`, `portal` and `onlyoffice`, one replica each, replaced rather than rolled: portion locks, sessions and editing sessions live in memory.
- `opentdf-provisioning-<revision>`, the provisioning job of each release revision, which does what the [Compose job](hosting.md#start) does. It retries while the provider cannot be reached or the provisioning client is not registered; `kubectl logs job/opentdf-provisioning-<revision>` shows `KAS key provisioned`, then `Policy provisioned` for each policy.
- The stored documents' volume, which `helm uninstall` keeps, as Kubernetes keeps the database's. The portal copies the demo documents there at each start, those the volume lacks, unless `portal.seedDemoDocuments` is `false`.
- Three Ingresses: `portail.`, `docs.` and `tdf.` lead to the portal, the Document Server and OpenTDF.

The portal answers `/internal/`, which only the Document Server may call, as unknown to requests that carry the forwarding headers of the ingress controller ([Reverse proxy](hosting.md#reverse-proxy)).

## Network policies

With `networkPolicy.enabled`, the release's pods accept connections from one another and, for the portal, the Document Server and OpenTDF, from the peers of `networkPolicy.ingressController` only, the ingress controller's pods. They connect to one another and to DNS; the portal, OpenTDF and the provisioning job also connect to any address on port 443 and to the ingress controller, since they reach the provider by its public name. The policies select the release's pods only: other pods of the namespace, such as cert-manager's challenge solvers, are left as they are.

```yaml
networkPolicy:
  enabled: true
  ingressController:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: ingress-nginx
      podSelector:
        matchLabels:
          app.kubernetes.io/name: ingress-nginx
```

## Upgrade

Run `helm upgrade` with the chart of the new commit and its tag. Each revision runs the provisioning job again. PostgreSQL restarts only when the database setup changes.

## Reset

[`deploy/helm/reset.sh`](../deploy/helm/reset.sh) `<namespace>` deletes the stored documents and the database, as `docker compose down -v` does, and starts the stack again as freshly installed: the policy service adds its seed clearances, the provisioning runs, and the portal copies the demo documents. It stops the whole stack first, so that nothing writes a document any more, then empties the documents' volume through a job that runs the portal's image. It keeps the Secret, the volumes, the certificates and the provider's accounts, and asks to type the namespace first, unless given `--yes`. It needs `kubectl`, on the cluster of the current context, and `jq`.

## Checks

The [hosting guide's checks](hosting.md#checks) apply, with `kubectl logs` in place of `docker compose logs`, for instance `kubectl --namespace dcs logs deployment/portal | grep -E 'Base label|Portion'`.
