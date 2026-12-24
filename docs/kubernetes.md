# Kubernetes

The Helm chart [`deploy/helm/dcs`](../deploy/helm/dcs) runs the [hosted mode](hosting.md) on a Kubernetes cluster: the services of `deploy/docker-compose.yml` without the `standalone` profile, behind the cluster's ingress controller, with an external OpenID Connect provider. Its services keep their Compose names, `portal`, `policy`, `opentdf`, `onlyoffice` and `postgres`, so a namespace holds one release. The chart runs the stack on ONLYOFFICE Docs, Euro-Office or ElixirOffice ([Document Server](#document-server)).

## Requirements

- **The hosted mode's requirements** on DNS and on the provider: the three host names point to the ingress controller, and the provider registers the portal's client, the provisioning client and the groups ([hosting guide](hosting.md#requirements)).
- **An ingress controller** that passes websockets, which co-editing needs, and request bodies of up to 100 MiB, as the Compose proxy does for the portal's uploads and the Document Server: ingress-nginx stops them at 1 MiB unless the annotation `nginx.ingress.kubernetes.io/proxy-body-size` raises its limit. Each Ingress takes its certificate from the Secret `<host name>-tls`, which cert-manager can issue through the annotation of `ingress.annotations`, one certificate per name, never a wildcard one; set `ingress.tls` to `false` when the controller holds the certificates. The controller redirects plain HTTP to HTTPS: people sign in over HTTPS only. The controller accepts TLS 1.3 only or, where the network requires TLS 1.2 beside it, TLS 1.2 with ECDHE key exchange and AES-GCM cipher suites only: with ingress-nginx, `ssl-protocols: "TLSv1.3"` in its ConfigMap, or `ssl-protocols: "TLSv1.2 TLSv1.3"` with `ssl-ciphers` restricted to these suites.
- **Four ReadWriteOnce volumes**, from the default storage class or the one the values name: the database's (10 GiB), the stored documents' (5 GiB), and the tokens of the label authority and of the portal (1 GiB each).
- **About 1.5 CPU and 3 GiB of memory** in requests, 2 GiB of them for the Document Server, whichever [Document Server](#document-server) runs.
- **The images** that the CI publishes for linux/amd64 at each merge to `main`, `ghcr.io/linagora/dcs-onlyoffice/<component>:sha-<commit>`, where `<commit>` is the first 7 characters of the merge commit. Install the chart from that same commit: the chart and the images change together.

## Secret

The chart creates no secret. `existingSecret` names a Secret of the release's namespace that holds the stack's secrets under their names in `deploy/.env`, which `deploy/scripts/init-env.sh` generates: `ONLYOFFICE_JWT_SECRET`, `OIDC_CLIENT_SECRET`, `OPENTDF_PROVISIONER_CLIENT_SECRET`, `OPENTDF_DB_PASSWORD`, `OPENTDF_PLATFORM_DB_PASSWORD`, `OPENTDF_KAS_ROOT_KEY`, `DIRECTORY_DB_PASSWORD`, `DIRECTORY_READER_PASSWORD`, `JOURNAL_DB_PASSWORD`, `DIRECTORY_ADMINISTRATION_SECRET`, `BINDING_SIGNATURE_SECRET`, `POLICY_CLIENT_SECRET`, `PKCS11_PIN`, `PKCS11_SO_PIN`, `PORTAL_PKCS11_PIN`, `PORTAL_PKCS11_SO_PIN` and, optionally, `BINDING_SIGNING_CERTIFICATE`, `BOUND_LABEL_SIGNING_CERTIFICATE`, `BINDING_AUTHORITY_KEY`, `BINDING_TRUST_ANCHORS`, `BINDING_PREVIOUS_CERTIFICATES`, the previous certificates of the key that signs bound labels, `CLIENT_ASSERTION_CERTIFICATE`, `TOKEN_DECRYPTION_CERTIFICATE`, `MISSION_AUTHORITY_TRUST_ANCHORS` and `ENDORSING_AUTHORITY_TRUST_ANCHORS`, without which the policy service imports no mission profile, and `POLICY_AUTHORITY_TRUST_ANCHORS`, without which it refuses a profile that designates a signed SPIF. `OIDC_CLIENT_SECRET` is needed only when the portal authenticates with a shared secret. For instance, on a workstation, with the provider's client secrets set in `deploy/.env`:

```sh
deploy/scripts/init-env.sh
grep -E '^(ONLYOFFICE_JWT_SECRET|OIDC_CLIENT_SECRET|OPENTDF_PROVISIONER_CLIENT_SECRET|OPENTDF_DB_PASSWORD|OPENTDF_PLATFORM_DB_PASSWORD|OPENTDF_KAS_ROOT_KEY|DIRECTORY_DB_PASSWORD|DIRECTORY_READER_PASSWORD|JOURNAL_DB_PASSWORD|DIRECTORY_ADMINISTRATION_SECRET|BINDING_SIGNATURE_SECRET|POLICY_CLIENT_SECRET|PKCS11_PIN|PKCS11_SO_PIN|PORTAL_PKCS11_PIN|PORTAL_PKCS11_SO_PIN|BINDING_SIGNING_CERTIFICATE|BOUND_LABEL_SIGNING_CERTIFICATE|BINDING_AUTHORITY_KEY|BINDING_TRUST_ANCHORS|BINDING_PREVIOUS_CERTIFICATES|CLIENT_ASSERTION_CERTIFICATE|TOKEN_DECRYPTION_CERTIFICATE|MISSION_AUTHORITY_TRUST_ANCHORS|ENDORSING_AUTHORITY_TRUST_ANCHORS|POLICY_AUTHORITY_TRUST_ANCHORS)=' deploy/.env |
  kubectl create secret generic dcs-stack --namespace dcs --from-env-file=/dev/stdin
```

As in hosted mode, never change `OPENTDF_KAS_ROOT_KEY` once the stack has started, nor `OPENTDF_DB_PASSWORD`, which PostgreSQL keeps from its first start, nor the PINs, which the tokens keep.

## Label authority's token

The label authority's two keys live in a PKCS#11 token with their certificates, and never leave it ([ADR 0012](adr/0012-the-label-authority-keeps-its-key-in-a-pkcs11-token.md), [ADR 0013](adr/0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md)): an EC P-384 key, under `policy.labelAuthorityToken.keyLabel`, signs document label bindings, and an EC P-256 key, under `policy.labelAuthorityToken.boundLabelKeyLabel`, signs the labels bound to envelopes and to sealed copies. By default, the token is SoftHSM's, in the `label-authority-token` volume, which `helm uninstall` keeps, and the `label-authority-token` init container of the policy service's pod readies it at each start, as the [Compose job](hosting.md#configuration) does: it initialises the token, generates the two keys in it, and keeps beside each the certificate that the Secret's `BINDING_SIGNING_CERTIFICATE` or `BOUND_LABEL_SIGNING_CERTIFICATE` gives, else one that the demo authority issues with `BINDING_AUTHORITY_KEY`, which the command above copies into the Secret, and which only this init container and the one of the [portal's token](#portals-token) read. With your own PKI, leave `BINDING_AUTHORITY_KEY` out of the Secret: the init container then fails and names the public keys to certify in its log, `kubectl --namespace dcs logs deployment/policy -c label-authority-token`. Certify them with your authority, add the certificates to the Secret as `BINDING_SIGNING_CERTIFICATE` and `BOUND_LABEL_SIGNING_CERTIFICATE`, base64-encoded PEM, each followed by its chain when an intermediate authority issued it, which the init container keeps in the token too, with the certificate of your root authority, or of the authority above the keys that you trust, in `BINDING_TRUST_ANCHORS`, and delete the pod; the [hosting guide](hosting.md#configuration) tells how the policy service then builds and checks the certification paths. Once the keys are certified, the init container writes their certificates to that log at each start, each after a line that names its key.

`policy.revocationLists` gives the revocation lists of the trust anchors and of the authorities that the token keeps, base64-encoded PEM, several one after the other, and `policy.statusMaxAgeHours` how many hours old a list may be, empty for no limit but its next update. `policy.statusFetch`, `true` by default, has the policy service also fetch the status of certificates from the distribution points and the OCSP responders they name, as the [hosting guide](hosting.md#configuration) describes; with network policies, `networkPolicy.statusSources` gives the peers it may reach for them, on ports 80, 443 and 389, anywhere by default: narrow it to your PKI's addresses, or set `policy.statusFetch=false`. Each certificate on a certification path below its trust anchor needs a fresh list of the authority that issued it, or the policy service verifies no signature through it, logs at its start that the status of its keys' certificates is unknown, and publishes no key of bound labels ([ADR 0014](adr/0014-certificate-status-fails-closed.md)). With the demo authority, `init-env.sh` writes its list, which revokes nothing and stays fresh ten years, to `deploy/.env` as `BINDING_REVOCATION_LISTS`: pass it with `--set policy.revocationLists=$(sed -n 's/^BINDING_REVOCATION_LISTS=//p' deploy/.env)`. Renew a list before its next update with `helm upgrade`. `policy.missionRevocationLists` gives, the same way, the lists that give the status of the certificates of mission profiles' signers, below the anchors of `MISSION_AUTHORITY_TRUST_ANCHORS` and `ENDORSING_AUTHORITY_TRUST_ANCHORS`, and of the signers of the SPIFs they designate, below those of `POLICY_AUTHORITY_TRUST_ANCHORS`: with the demo authorities of missions, pass `MISSION_REVOCATION_LISTS` from `deploy/.env` ([ADR 0018](adr/0018-a-mission-profile-is-signed-by-its-mission-authority-then-endorsed.md), [ADR 0021](adr/0021-an-instance-checks-the-policies-a-profile-designates.md)). `policy.algorithms` gives the algorithm setting, JSON, empty for the default of ADatP-4778.2 Edition A Version 2's tables; the job that readies SoftHSM's token generates the key that signs document label bindings on the curve of its signing algorithm, as the [hosting guide](hosting.md#configuration) describes.

To change the key that signs document label bindings, set `policy.labelAuthorityToken.keyLabel` to a label the token does not hold yet, empty `BINDING_SIGNING_CERTIFICATE`, and run `helm upgrade`: the init container generates the new key and names its public key to certify, as above; the files signed with the previous key still verify. To change the key that signs bound labels, add the certificate of the key it replaces, from that log, to `BINDING_PREVIOUS_CERTIFICATES`, then do the same with `policy.labelAuthorityToken.boundLabelKeyLabel` and `BOUND_LABEL_SIGNING_CERTIFICATE`: the portions sealed before still open without a warning. `policy.labelAuthorityToken.module` names a hardware token's PKCS#11 library instead, which the policy service's image must then hold, in an image built from `policy/Dockerfile` with the library added; the chart then mounts no volume and runs no init container, and the [hosting guide](hosting.md#configuration) tells how to ready such a token. A token reached over the network needs a network policy of its own when `networkPolicy.enabled` is set.

## Portal's token

With `oidc.tokenEndpointAuthMethod` at `private_key_jwt`, its default, the portal signs the assertions that authenticate it to the provider with an EC P-256 key of its own token, under `portal.token.keyLabel` ([The portal's key](hosting.md#the-portals-key)). By default, the token is SoftHSM's, in the `portal-token` volume, which `helm uninstall` keeps, and the `portal-token` init container of the portal's pod readies it at each start, as the Compose job does, with the Secret's `PORTAL_PKCS11_PIN` and `PORTAL_PKCS11_SO_PIN`: it generates the key, and keeps beside it the certificate that the Secret's `CLIENT_ASSERTION_CERTIFICATE` gives, else one that the demo authority issues with `BINDING_AUTHORITY_KEY`. With your own PKI, the init container fails and names the public key to certify in its log, `kubectl --namespace dcs logs deployment/portal -c portal-token`, as for the label authority's keys. The portal publishes the key at `https://portail.<domain>/.well-known/jwks.json`, which the provider registers as its `jwks_uri`, or registers the key set or the certificate published there.

To change the key, set `portal.token.publishedKeyLabels` to a label the token does not hold yet and run `helm upgrade`: the init container readies the new key, which the portal publishes beside its own. Once the provider holds it, set `portal.token.keyLabel` to the new label and `portal.token.publishedKeyLabels` to the previous one, run `helm upgrade`, then empty `portal.token.publishedKeyLabels`. `portal.token.module` names a hardware token's PKCS#11 library instead, which the portal's image must then hold; the chart then mounts no volume and runs no init container. With `client_secret_jwt`, `client_secret_basic` or `client_secret_post`, the portal has no token, and authenticates with the Secret's `OIDC_CLIENT_SECRET`, which only `client_secret_jwt` never sends; the [hosting guide](hosting.md#the-portals-key) says what each costs.

`oidc.signedAuthorizationRequest` has the portal sign its authorization requests, with `private_key_jwt` or `client_secret_jwt`; the portal does not start with another method ([Signed authorization requests](hosting.md#signed-authorization-requests)).

The same token keeps the key with which the portal decrypts the ID tokens that a provider encrypts to it, under `portal.token.decryptionKeyLabel`, which the init container generates and certifies alike, with the Secret's `TOKEN_DECRYPTION_CERTIFICATE` or by the demo authority, and which the portal publishes for encryption ([Encrypted ID tokens](hosting.md#encrypted-id-tokens)). To change it, set `portal.token.decryptionKeyLabel` to a label the token does not hold yet and `portal.token.previousDecryptionKeyLabels` to the previous one, and run `helm upgrade`: the portal publishes the new key alone, and still decrypts with the previous one, until the provider has read the new key set; then empty `portal.token.previousDecryptionKeyLabels`.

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

The policy service loads the image's `deploy/spif`, the demo policy and the alliance's, unless `policy.spifs` gives the deployment's security policies, as issued, each with its policy settings beside it ([hosting guide](hosting.md#security-policies)): `--set-file 'policy.spifs.national\.spif\.xml'=national.spif.xml --set-file 'policy.spifs.national\.spif\.json'=national.spif.json`. They then replace the image's folder, and a ConfigMap holds at most 1 MiB in all. With several policies, `policy.governingPolicy` names the one that governs outside missions, `--set policy.governingPolicy=NATIONAL` for instance, without which the policy service does not start; it is `DEMO-FR` with the image's folder ([hosting guide](hosting.md#several-policies)). A label mapping given among them is named as `/spif/<name>.json` in `policy.labelMappingFile`. Under `clear-parts`, the default of `policy.rollupRule`, a policy without a rollup indicator stops the policy service at its start: `--set policy.rollupRule=high-water-mark` needs none.

## Document Server

The chart runs ONLYOFFICE Docs by default. To run the stack on Euro-Office or ElixirOffice, two of its forks ([Choose the Document Server](../README.md#choose-the-document-server)), set `documentServer.engine` in the values file to `euro-office` or `elixiroffice`, for instance:

```yaml
documentServer:
  engine: euro-office
```

The release then deploys the commit's image of that name, with the fork's folders and health check, under the same `onlyoffice` Service and Ingress, with the same configuration and secret. The forks run PostgreSQL, Redis and RabbitMQ inside their container, and keep co-editing changes in that database until the save ([SECURITY.md](../SECURITY.md#known-limitations)). They need no more memory than ONLYOFFICE Docs: over a replay of the demo, Euro-Office peaked at 1.5 GiB and ElixirOffice at 1.2 GiB, against 1.9 GiB for ONLYOFFICE Docs, so the chart requests 2 GiB for each (`documentServer.resources`). ElixirOffice publishes its images for linux/amd64 only: the chart adds `kubernetes.io/arch: amd64` to its pod's node selector, over any architecture that `scheduling.nodeSelector` names, and starts it with the fonts its image ships.

To switch from one Document Server to another, or back with `engine: onlyoffice`, wait until every editing session has ended, then run `helm upgrade` with the new value. The chart replaces the Document Server's pod rather than rolling it, and the new Document Server starts without the previous one's working files and logs; the stored documents, the journal, the clearances and the keys stay where they are, in the documents' volume, the database and the Secret.

## What runs

- `postgres`, a StatefulSet whose `database-setup` container runs `deploy/postgres/setup.sh` at each start of the pod. The database's Service sends connections only once the setup has run, and the other services wait for them. `kubectl --namespace dcs exec deployment/portal -- node /repo/journal/src/verify.ts` verifies the journal that the database chains, as the [hosting guide](hosting.md#checks) describes.
- `policy`, `opentdf`, `portal` and `onlyoffice`, one replica each, replaced rather than rolled: portion locks, sessions and editing sessions live in memory. The policy service's pod readies the label authority's token first, in its `label-authority-token` init container.
- `opentdf-provisioning-<revision>`, the provisioning job of each release revision, which does what the [Compose job](hosting.md#start) does. It retries while the provider cannot be reached or the provisioning client is not registered; `kubectl logs job/opentdf-provisioning-<revision>` shows `KAS key provisioned`, then `Policy provisioned` for each policy. `opentdf.kasKeyId` names the KAS key that new envelopes and sealed copies are sealed for, `hybrid-1` by default: a new identifier rotates the key at that release, and the job then also logs `KAS key rotated`, with the period the key rotated out sealed for, as the [hosting guide](hosting.md#kas-keys) describes; each run logs `KAS keys`, every key with the period it sealed for. `kubectl --namespace dcs exec deployment/portal -- node src/kas-key-report.ts <key id>` lists what a KAS key protects, for the report of its compromise ([SECURITY.md](../SECURITY.md#kas-keys)).
- The stored documents' volume, which `helm uninstall` keeps, as Kubernetes keeps the database's. The portal copies the demo documents there at each start, those the volume lacks, unless `portal.seedDemoDocuments` is `false`.
- Three Ingresses: `portail.`, `docs.` and `tdf.` lead to the portal, the Document Server and OpenTDF.

The ingress controller is to tell browsers to come back over HTTPS alone, with `Strict-Transport-Security` (HSTS), as the [nginx site](hosting.md#reverse-proxy) does; another controller than ingress-nginx may need a setting of its own for it. ingress-nginx sends it by default, with `includeSubDomains`, which only covers the names below each host name, such as `*.portail.<domain>`, not the other sites of the domain.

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

From a version that did not chain the journal, the database setup starts the chain with an entry of its own, `Journal chain started`, when PostgreSQL restarts: the entries recorded before keep their numbers and predate it ([ADR 0027](adr/0027-the-database-chains-each-journal-entry-to-the-one-before-it.md)). An earlier version of the portal, after `helm rollback`, cannot show the page of the journal that holds that entry.

From a version whose clearance directory knew people by their e-mail address alone, the policy service gives its entries the issuer of `oidc.issuer` when it starts, and each waits for its person's next sign-in, which attaches it to their subject ([ADR 0019](adr/0019-clearances-are-keyed-by-the-issuer-and-subject-of-an-identity.md)). The portal keeps its sessions in memory: its restart signs everyone out, and each person's next sign-in attaches their clearances. Since the seed alone created entries before, the page shows them all as the seed's, those an administrator had changed included, until their next change.

From a version whose Secret held the label authority's key in `BINDING_SIGNING_KEY`, give the Secret `PKCS11_PIN` and `PKCS11_SO_PIN`, which `init-env.sh` generates, and `BINDING_AUTHORITY_KEY` when the demo authority certifies the key, add the certificate it holds in `BINDING_SIGNING_CERTIFICATE` to `BINDING_PREVIOUS_CERTIFICATES`, and remove `BINDING_SIGNING_KEY` and that certificate before running `helm upgrade`: the token generates its two keys, whose certificates the [label authority's token](#label-authoritys-token) section tells how to give, and the portions sealed before still open without a warning.

From a version that checked no certificate status, set `policy.revocationLists` before running `helm upgrade`, as the [label authority's token](#label-authoritys-token) section says: with the demo authority, run `init-env.sh` on the `deploy/.env` that holds its key and certificate, which adds its list. Without it, the policy service starts, but verifies no signature: every stored file served is logged as not verified for lack of certificate status, sealed copies are refused, and portions open with the warning of a binding the label authority did not sign.

From a version whose token held a single EC P-256 key, which signed document label bindings and bound labels alike, the init container stops, since the key that signs document label bindings must be an EC P-384 key, and its log gives that key's certificate. Add the certificate to `BINDING_PREVIOUS_CERTIFICATES`, set `policy.labelAuthorityToken.keyLabel` to a label the token does not hold yet, empty `BINDING_SIGNING_CERTIFICATE`, and run `helm upgrade`: the token generates the two keys, and the portions sealed before still open without a warning.

From a version whose token's volume asked for 64Mi, the chart now asks for 1Gi, since a block storage driver refuses a claim below its minimum size. A storage class that cannot expand volumes refuses the larger claim, and `helm upgrade` stops: keep the volume's size with `--set policy.labelAuthorityToken.storage.size=64Mi`.

From a version whose Secret holds no `POLICY_CLIENT_SECRET`, add it before running `helm upgrade`, for instance with `init-env.sh` run again on the `deploy/.env` that the Secret came from, which adds it: the policy service, the portal and the provisioning job do not start without it, and the policy service answers no call without it ([SECURITY.md](../SECURITY.md#who-may-call-the-policy-service)).

From a version whose portal authenticated with a shared secret, the portal now signs an assertion with its key by default. Before running `helm upgrade`, give the Secret `PORTAL_PKCS11_PIN` and `PORTAL_PKCS11_SO_PIN`, for instance with `init-env.sh` run again, and register the portal at the provider for `private_key_jwt` with its key set, as the [portal's token](#portals-token) section says; the key set is published once the new revision runs, so that a provider that reads it then needs the new revision first. Until the provider is ready, keep the shared secret with `--set oidc.tokenEndpointAuthMethod=client_secret_basic`.

From a version whose portal held no key to decrypt with, the init container generates it at the next start, and has the demo authority certify it: the portal publishes it in its key set, and nothing changes for a provider that does not encrypt ID tokens. With your own PKI, the init container stops at that start and names the public key to certify in its log, as for the portal's other keys: give the certificate in the Secret's `TOKEN_DECRYPTION_CERTIFICATE`, then delete the pod. With a hardware token, under `portal.token.module`, generate the key in the token, for key agreement on P-256, and keep its certificate beside it under `portal.token.decryptionKeyLabel` before running `helm upgrade`: the portal does not start without it, nor with a key that also signs its client assertions. A provider that registered the key set rather than the `jwks_uri` needs the new set before it encrypts to the portal.

## Reset

[`deploy/helm/reset.sh`](../deploy/helm/reset.sh) `<namespace>` deletes the stored documents and the database, as `docker compose down -v` does, and starts the stack again as freshly installed: the policy service adds its seed clearances, the provisioning runs, and the portal copies the demo documents. It stops the whole stack first, so that nothing writes a document any more, then empties the documents' volume through a job that runs the portal's image. It keeps the Secret, the volumes, the certificates and the provider's accounts, and asks to type the namespace first, unless given `--yes`. It needs `kubectl`, on the cluster of the current context, and `jq`.

## Checks

The [hosting guide's checks](hosting.md#checks) apply, with `kubectl logs` in place of `docker compose logs`, for instance `kubectl --namespace dcs logs deployment/portal | grep -E 'Base label|Portion'`.
