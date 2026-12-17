# Hosted mode

In hosted mode, the stack runs on a Docker host behind an existing reverse proxy that terminates TLS, and users sign in with an external OpenID Connect provider. The `standalone` profile (local proxy, local certificate authority, local IdP) is not used. On a Kubernetes cluster, a Helm chart runs the same stack ([Kubernetes](kubernetes.md)).

## Requirements

- **DNS**: `portail.<DOMAIN>`, `docs.<DOMAIN>` and `tdf.<DOMAIN>` point to the reverse proxy. A wildcard record for `*.<DOMAIN>` works.
- **TLS**: the reverse proxy holds a certificate for these three names, for instance a wildcard certificate.
- **Network**: the reverse proxy reaches the Docker host on three ports (6140, 6141 and 6142 by default). Prefer a private network: the stack publishes these ports on one address only.
- **OpenID Connect client**, registered at the provider:
  - confidential client, authorization code flow with PKCE (S256);
  - authentication at the token endpoint with HTTP Basic, `client_secret_basic`, or with the secret in the request body, `client_secret_post`, which `OIDC_TOKEN_ENDPOINT_AUTH_METHOD` then sets. HTTP Basic carries the client id and secret form-encoded, as RFC 6749 asks: a hyphen becomes `%2D`. LemonLDAP::NG 2.21.2 does not decode them, logs `No registered Relying Party found with client_id dcs%2Dmaquette` and refuses the sign-in; 2.23.4 does. With such a provider, use `client_secret_post`, or a client id and secret of letters and digits only;
  - redirect URI `https://portail.<DOMAIN>/auth/callback`, post-logout redirect URI `https://portail.<DOMAIN>/`;
  - scopes `openid profile email groups`;
  - access tokens as JWT signed RS256 by a key that has a key id, because the OpenTDF platform validates them itself and cannot use opaque tokens;
  - the claims `email`, `preferred_username`, `name` and `groups` (a JSON array) inside the access token, because the platform only reads the access token;
  - the platform's URL, `https://tdf.<DOMAIN>`, as an additional audience of the access token (or set `OIDC_AUDIENCE` to the audience the provider issues, often the client id);
  - online refresh tokens.

- **Groups** at the provider, which the `groups` claim names: one whose members use the platform, which OpenTDF gives its standard role, and one whose members administer it, `dcs-maquette` and `dcs-maquette-admin` unless `USERS_GROUP` and `ADMINISTRATORS_GROUP` name others. Their names hold letters, digits, dots, underscores, at signs and hyphens only, and none of the names that OpenTDF's authorization reserves: `admin`, `standard`, `unknown`, `opentdf-admin` and `opentdf-standard`. Whatever the settings, OpenTDF gives its `admin` role to the members of a group named `admin`, and its `standard` role to those of a group named `standard`: the `groups` claim must carry neither.

- **Provisioning client**, `dcs-provisioner` unless `PROVISIONER_CLIENT_ID` names another, registered at the same provider, for the job that writes OpenTDF's KAS key and attributes when the stack starts:
  - confidential client allowed the client credentials grant only: no redirect URI, no password grant, since OpenTDF makes it an administrator;
  - the scope `openid` allowed;
  - access tokens as JWT signed RS256 with a key id, carrying the `client_id` claim and the audience `https://tdf.<DOMAIN>`.

  OpenTDF recognises this client by the `client_id` claim of its tokens, and the authorization policy that the start script of its image, `deploy/opentdf/start.sh`, writes makes it an administrator (`g, client:dcs-provisioner, role:admin` by default): the client needs no group or role at the provider, but its id must be the one `PROVISIONER_CLIENT_ID` names. It cannot be the portal's client, `OIDC_CLIENT_ID`, which every person's tokens name: the start script refuses it.

With LemonLDAP::NG, these are options of the relying party: JWT format for access tokens, claims released in access tokens, additional audiences, the `groups` attribute exported as an array and, for the provisioning client, the client credentials grant.

## Configuration

Create `deploy/.env` with `deploy/scripts/init-env.sh`, which generates the secrets, then set the values below. After an upgrade, run the script again: it adds the secrets a new version introduces and changes nothing else, but for the signing key that earlier versions kept in `deploy/.env`, which it removes as described below.

| Variable | Hosted value |
| --- | --- |
| `COMPOSE_PROFILES` | empty: no local proxy and no local IdP |
| `DOMAIN` | the public domain |
| `BIND_ADDRESS` | the Docker host's address that the reverse proxy reaches |
| `PORTAL_PORT`, `DOCS_PORT`, `TDF_PORT` | the published ports, if the defaults are taken |
| `OIDC_ISSUER` | the issuer exactly as the provider's discovery document spells it |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | the registered client |
| `OIDC_TOKEN_ENDPOINT_AUTH_METHOD` | `client_secret_post` when the provider does not decode the client id and secret that HTTP Basic carries form-encoded, as RFC 6749 asks; leave it unset otherwise |
| `OIDC_SCOPES` | `openid profile email groups` |
| `OIDC_AUDIENCE` | only when access tokens do not carry `https://tdf.<DOMAIN>` in their audience |
| `USERS_GROUP`, `ADMINISTRATORS_GROUP` | the provider's groups of the platform's users and administrators, when they are not `dcs-maquette` and `dcs-maquette-admin` |
| `PROVISIONER_CLIENT_ID` | the provisioning client's id, when it is not `dcs-provisioner` |
| `OPENTDF_PROVISIONER_CLIENT_SECRET` | the provisioning client's secret |
| `CLEARANCE_CHECK_SECONDS` | remove the example's 10, meant for tests: the portal then checks the clearances of the people who hold an editing session's configuration every minute |
| `PORTION_LOCK_LEASE_SECONDS` | remove the example's 20, meant for tests: an author then keeps a portion lock 5 minutes without renewing it |
| `SEALED_COPY_EXPORT` | `false` when the deployment does not let a document leave the platform as a sealed copy: the portal then hides **Export sealed copy** from the document list, and its address answers 404; `true` otherwise, as in the example. The upload form takes sealed copies either way |
| `COPY_GUARD` | `false` when people may copy the text of a protected portion out of the labelling panel, the window at the cursor and the portion pages, which the portal then stops refusing, and when the panel need not warn of a copy in clear in a text document or a workbook, which it then stops looking for, a workbook's rows included, of which it reads at most 50,000 cells at each reread; `true` otherwise, as in the example |
| `LABEL_MAPPING_FILE` | empty, until you have the label mapping of a real Microsoft 365 tenant: the example names a fictional one |
| `COMPOSE_FILE` | unset for ONLYOFFICE Docs, or a fork's Compose files: see [Document Server](#document-server) |

`deploy/.env` holds secrets: it is ignored by Git and must stay on the host.

`OPENTDF_KAS_ROOT_KEY` wraps the KAS's private keys, which OpenTDF keeps in its database. Back up the key with the database, and never change it once the stack has started: without it, no envelope can be read. Versions before the hybrid key wrapped portion keys with static RSA keys, which the KAS no longer loads: the portions they encrypted can no longer be read. After such an upgrade, the `dcs_opentdf-keys` volume still holds those keys; delete it with `docker volume rm dcs_opentdf-keys` once you no longer need them.

The label authority has two keys, which live in a PKCS#11 token, each with its certificate, and never leave it ([ADR 0012](adr/0012-the-label-authority-keeps-its-key-in-a-pkcs11-token.md), [ADR 0013](adr/0013-the-label-authority-signs-bindings-and-bound-labels-with-a-key-each.md)). An EC P-384 key signs the document label's binding at each save, with ECDSA and SHA-384, which ADatP-4778.2 Edition A Version 2 makes mandatory. An EC P-256 key signs, as label authority, each portion label's binding to its envelope and each sealed copy's label, with ES256, which the OpenTDF SDK verifies. `PKCS11_MODULE` names the token's PKCS#11 library, `PKCS11_TOKEN_LABEL` the token, by its label, `PKCS11_PIN` the user PIN that opens it, `BINDING_SIGNING_KEY_LABEL` the key that signs document label bindings and `BOUND_LABEL_SIGNING_KEY_LABEL` the key that signs bound labels, each by the label the token holds it and its certificate under, two different labels; the Compose file gives them SoftHSM's defaults. The panel checks bound labels with the keys the policy service publishes: the current key's for bound labels, then those of the previous signing certificates it keeps. A binding that none of them verifies opens with a warning that the label authority did not sign the label, once that label gives the attribute values its envelope was sealed with. It is not refused, since that check already guards the access rules, and a refusal would lock away every portion a key signed once that key is revoked. Without a token and `BINDING_SIGNATURE_SECRET`, the policy service signs no binding and the panels cannot seal portions: the Compose file requires `PKCS11_PIN` and `BINDING_SIGNATURE_SECRET`. The policy service does not start when it cannot open the token, when the token holds no key and certificate under either label, or when the key that signs document label bindings is not an EC P-384 key or the key that signs bound labels not an EC P-256 key. Once it has started, it tries a signature that fails once more, on a new session, since some tokens drop the sessions they keep idle; a save that the token still cannot sign, while it cannot be reached, is stored unsigned, which the policy service and the portal log. A token that its library lost, as SoftHSM loses one whose folder has gone, signs again once the policy service restarts. `BINDING_TRUST_ANCHORS` holds the certificates of the certificate authorities trusted to issue signing certificates, and `BINDING_REVOCATION_LISTS` their certificate revocation lists, as base64-encoded PEM too, several certificates or lists put one after the other in the same PEM. Whenever the portal serves a stored file, the policy service checks that its signature holds with the certificate it carries, that one of these authorities issued that certificate, that the signature was made within the certificate's validity, at the signing time it states, and that no list revokes it. The authority must be the one that issues signing certificates, an intermediate authority rather than its root: a signature carries the signing certificate alone. The policy service reads the lists when it starts, and fetches none: restart it after changing one. It does not start when no configured authority issued the certificate of either key, when a list revokes one, when one is outside its validity, or when no configured authority signed a list. Without trust anchors, it trusts the certificate of its key that signs document label bindings alone, as before they existed: after a change of that key, it logs the files signed with the previous one until their next save.

`BINDING_PREVIOUS_CERTIFICATES` holds the previous certificates of the key that signs bound labels, as base64-encoded PEM too, several one after the other. When it starts, the policy service keeps each one that one of the trust anchors issued and that no list revokes, whatever its validity, since a portion label's binding carries no signing time, and publishes its key after the current one. It logs any other with its position, subject, serial number and the reason it sets it aside: it cannot read it, no trusted authority issued it, a list revokes it, or its key is not an ECDSA P-256 key. Without trust anchors, it sets them all aside. A previous signing certificate never stops it from starting. Once a certificate is set aside, revoked or left out of the setting, the portions whose label its key bound open with the warning that the label authority did not sign their label. Revoke the certificate of a key that leaked all the same: until then, whoever holds the key can bind labels under the label authority's name. A panel open across a change of that key asks for the keys again when none of those it holds verifies a binding. Otherwise it keeps those it holds, a revoked one included, until it opens again: after revoking a key, close the documents open since before the restart, and open them again.

In the stack, the token is SoftHSM's, kept in the `dcs_label-authority-token` volume, and the `label-authority-token` job readies it whenever the stack starts, before the policy service: it initialises the token with the security officer's PIN, `PKCS11_SO_PIN`, and the user PIN, both of which the script generates, generates the two keys in it, which the token never gives out, and keeps beside each the certificate of that key. The script also generates a demo certificate authority, whose certificate it puts first in `BINDING_TRUST_ANCHORS` and whose key it keeps in `BINDING_AUTHORITY_KEY`, which only the job reads: it certifies both keys. Running the job again changes nothing, and `docker compose run --rm label-authority-token` writes the certificate of each key, after a line that names the key and what it signs: `Key "binding-signer", which signs document label bindings:`, then `Key "bound-label-signer", which signs bound labels:`. Never change the PINs once the token exists, since it keeps them, and back up the volume with the database: a lost volume loses the keys, and the job generates others at the next start. The files signed with the lost key still verify, with the certificate their signature carries, but the portions sealed with the lost key for bound labels open with the warning that the label authority did not sign their label unless its certificate is among the previous ones.

Each key changes alone, under a new key label, and the token keeps the previous key, which nothing signs with any more. To change the key that signs document label bindings, set `BINDING_SIGNING_KEY_LABEL` to a label the token does not hold yet, such as `binding-signer-2`, and run `docker compose up -d`: the job generates the new key under that label, the demo authority certifies it, and the policy service signs with it. The files signed with the previous key still verify, since each carries the certificate its signature was made with, which the trust anchors check: that key needs no previous certificate. To change the key that signs bound labels, keep the certificate it replaces, then give the token a new key label: write that certificate with `docker compose run --rm label-authority-token | sed -n '/which signs bound labels:$/,$p' | openssl x509 > replaced.pem`, set `BINDING_PREVIOUS_CERTIFICATES` to the PEM of the previous signing certificates followed by that one, for instance with `cat previous.pem replaced.pem | openssl base64 -A`, set `BOUND_LABEL_SIGNING_KEY_LABEL` to a label the token does not hold yet, such as `bound-label-signer-2`, and run `docker compose up -d`. The job generates the new key under that label, the demo authority certifies it, the policy service binds labels with it, and the portions sealed before still open without a warning.

A token that an earlier version readied holds a single EC P-256 key, under `binding-signer`, which signed document label bindings and bound labels alike. The job refuses it as the key that signs document label bindings, which must be an EC P-384 key: it stops, says to set `BINDING_SIGNING_KEY_LABEL` to a label the token does not hold yet, and gives that key's certificate, in PEM. Add that certificate to `BINDING_PREVIOUS_CERTIFICATES`, as for a change of the key that signs bound labels, so that the portions it sealed still open without a warning, set `BINDING_SIGNING_KEY_LABEL`, for instance to `binding-signer-2`, and run `docker compose up -d`: the job generates the two keys, under that label and under `bound-label-signer`. The files that the earlier key signed still verify while the trust anchors hold the authority that certified it.

On a `deploy/.env` of an earlier version, which kept the key in `BINDING_SIGNING_KEY` and its certificate in `BINDING_SIGNING_CERTIFICATE`, the script removes the key, empties the certificate's setting, adds the certificate to `BINDING_PREVIOUS_CERTIFICATES`, and generates the PINs: at its next start, the stack has the token generate its two keys, which the demo authority certifies when `deploy/.env` holds its key. The self-signed demo certificate of the first versions, which no authority issued, is not kept: the script generates a demo authority for a `deploy/.env` that trusts none, and the policy service logs the files signed with that certificate until their next save.

To have your PKI certify the keys, the token generates them all the same: leave `BINDING_AUTHORITY_KEY` empty, and the job, finding no certificate of a key, fails and names the public key of each key to certify, in PEM, with what that key signs. `docker compose run --rm label-authority-token` names them too. Have your authority certify those keys for digital signatures, set `BINDING_SIGNING_CERTIFICATE` to the certificate it issues for the key that signs document label bindings and `BOUND_LABEL_SIGNING_CERTIFICATE` to the one it issues for the key that signs bound labels, for instance with `openssl base64 -A < signer.pem`, `BINDING_TRUST_ANCHORS` to the certificate of that authority, and `BINDING_REVOCATION_LISTS` to its revocation list, then run `docker compose up -d`: the job keeps each certificate beside its key, and refuses one that certifies another key. Verifiers then trust your PKI's authority instead of the demo one. To change a key later, give it a new key label as above: the job names the new key's public key, and the stack starts once its certificate is set.

To use a hardware token, such as a hardware security module or a smart card, set `PKCS11_MODULE` to its PKCS#11 library, which the policy service's image must hold: build an image from `policy/Dockerfile` with the library added, and give the containers of the policy service and of the job access to the device, as its vendor documents. Initialise the token with the vendor's tools, then set `PKCS11_TOKEN_LABEL` and `PKCS11_PIN` to its label and user PIN. The job initialises a token only when no slot holds one under that label and a free slot can become one, as SoftHSM offers; on a token already initialised, it generates the keys and keeps their certificates as on SoftHSM, unless the vendor's tools already did, under the labels `BINDING_SIGNING_KEY_LABEL` and `BOUND_LABEL_SIGNING_KEY_LABEL` give: an EC P-384 key for document label bindings and an EC P-256 key for bound labels. Give each token a label of its own: the job and the policy service refuse a label that several tokens hold.

`LABEL_MAPPING_FILE` names the label mapping of the Microsoft 365 tenant whose users open the documents in Office, as a path in the policy service's container, where `deploy/spif` is mounted as `/spif`. At each save, the policy service writes the sensitivity label that the mapping pairs with the document label, as the custom document properties Office reads ([ADR 0005](adr/0005-a-document-sensitivity-label-follows-its-document-label.md)). The mapping is a JSON file: `{ "tenant": "<tenant id>", "labels": { "<label code>": { "id": "<sensitivity label id>", "name": "<its unique name>" } } }`, where a label code is a label of the security policy without informative categories, such as `DEMO-FR:2/1.1`, and the ids are GUIDs. The tenant id is the Microsoft Entra tenant id; the labels' ids and unique names come from the Purview portal or from `Get-Label`. A label without an entry gets no sensitivity label. The policy service does not start on a mapping that names a label its security policy lacks, or holds a malformed id. Keep the mapping of a real tenant on the host, in `deploy/spif` under a name that starts with `local-`, which Git ignores, for instance `LABEL_MAPPING_FILE=/spif/local-label-mapping.json`. [`deploy/spif/demo-fr.label-mapping.json`](../deploy/spif/demo-fr.label-mapping.json) is the example of the demo policy. [Interoperability with Microsoft 365](microsoft-365.md) gives the conditions on the tenant's side.

The upload of the walkthrough's [step 10](walkthrough.md#10-an-upload) relies on that example: the sensitivity label of its file, `deploy/demo/uploads/fictional-report-labelled-in-microsoft-365.docx`, belongs to the example's fictional tenant. With the mapping of a real tenant, or with none, the file counts as carrying no label, so keeping **The label the file carries** gets the refusal "The file carries no label: choose its base label." Choose DIFFUSION RESTREINTE – DIFFUSION OTAN, the label the example pairs with it, as its base label instead.

`COPY_GUARD` governs the copy guard of the labelling panel, the window at the cursor and the portion pages, and the panel's search for copies in clear. The guard refuses the copies, cuts and drags of a protected portion's text from those pages. The panel also looks for the text of the portions that are more restrictive than the base label, which it holds only for a reader who may read them, in the paragraphs of a text document's body, of its tables and of the content controls that hold no portion, and in the rows of a workbook's sheets, up to 50,000 cells at each reread: it warns of each copy it finds, offers the author to protect the paragraph, or the cells of the row, that hold it, and reports it to the portal's journal, which never holds the text. It looks at no header, footer, note, comment, shape or chart. The guard is a courtesy of those pages, not an access control: it stops neither a screenshot nor a photograph of the screen, nor the browser's developer tools, nor text typed into another document, nor text typed from memory, and what a reader typed into the body or the cells has already reached the Document Server in clear, where protecting it afterwards takes nothing back. [SECURITY.md](../SECURITY.md) gives its reach and its limits.

Since the OpenTDF platform has a database role of its own, the `database-setup` job hands it the platform's schemas at each start, and the `directory-setup` job of earlier versions is gone: run `docker compose up -d --remove-orphans` once to remove its container.

Other settings are optional or generated by the script; the [README](../README.md#configuration) lists them all.

## Document Server

The stack runs on ONLYOFFICE Docs Community Edition by default. To run it on Euro-Office or ElixirOffice, two forks of ONLYOFFICE Docs, set `COMPOSE_FILE` in `deploy/.env` to `docker-compose.yml:docker-compose.euro-office.yml` or `docker-compose.yml:docker-compose.elixiroffice.yml`, as the [README](../README.md#choose-the-document-server) shows. Docker Compose then builds the fork's image from the checkout. The host names, the ports, the reverse proxy and the OpenID Connect settings stay the same.

- ElixirOffice is published for linux/amd64 only.
- Each Document Server keeps its data folder and its logs in volumes of its own, and the documents stay in the portal's storage: change the Document Server while no editing session is open, since the new one starts without the previous one's.
- The forks run PostgreSQL, Redis and RabbitMQ inside their container, and keep co-editing changes in that database until the save ([SECURITY.md](../SECURITY.md#known-limitations)).
- The forks' Compose files use Docker Compose's `!override` tag: if `docker compose config`, in `deploy`, does not accept it, update Docker Compose.

[ADR 0008](adr/0008-the-stack-runs-on-onlyoffice-docs-or-a-fork-of-it.md) gives what differs between the three.

## Accounts and clearances

People sign in with the provider's accounts, which carry no clearance: their clearances come from the clearance directory. The directory starts from the JSON files of `deploy/directory/seeds`, where `demo.json` holds the local IdP's fictional accounts. Put the hosted accounts in a file named `local-*.json` there, which Git ignores, so that no real address enters the repository. For example, `deploy/directory/seeds/local-hosted.json`:

```json
{
  "clearances": [
    {
      "email": "jane.doe@example.com",
      "name": "Jane Doe",
      "nationality": "FRA",
      "policy": "DEMO-FR",
      "classification": "DIFFUSION RESTREINTE",
      "categories": ["Special Handling:SPECIAL FRANCE", "Releasable To:NATO"],
      "validFrom": "2026-01-01T00:00:00Z",
      "validUntil": "2027-01-01T00:00:00Z"
    }
  ]
}
```

- `email` is the address that the provider puts in the access token's `email` claim, in any case: OpenTDF finds a person's clearance with it.
- `policy` is the name of a security policy in `deploy/spif`; `classification` is one of its classifications, and each category is written `<category>:<value>`, as the SPIF names them.
- `nationality`, a three-letter country code, may be left out.
- The clearance is valid from `validFrom` until just before `validUntil`, two ISO 8601 dates.

Someone without a valid clearance opens no document: a document without a base label counts as the least restrictive label, which still needs one.

The policy service loads these files when it starts, so run `docker compose restart policy` after changing one. It adds the entries the directory does not hold yet and keeps the others as they are: change an existing entry on the portal's clearance page, which the members of the administrators' group, `ADMINISTRATORS_GROUP`, reach. An invalid entry keeps the policy service from starting, and its log names the file and the entry.

## Reverse proxy

`deploy/nginx/dcs.conf.template` is an nginx site for the three host names. Render it with `envsubst`, as its header shows. It:

- redirects HTTP to HTTPS;
- passes websockets to the Document Server, which co-editing needs;
- sends `X-Forwarded-Proto` and `X-Forwarded-Host`;
- refuses `/internal/`, which only the Document Server may call from the Compose network. The portal also answers these paths as unknown to a request that names another host than that of its internal address, `PORTAL_INTERNAL_URL`, the public one included, or that carries the `Forwarded` or `X-Forwarded-*` headers a proxy adds, so that a proxy that passes on the public host or adds these headers does not expose them without this rule. These headers do not identify the caller: a client that reaches the published port, or a proxy that sends the internal address as host and adds no forwarding header, still gets through. Keep this rule, and let only the proxy reach the portal's published port. The portal serves a document there only to a Document Server download token for that document.

No authentication gate may sit in front of these sites: the editor's websockets and the token-authenticated OpenTDF calls would break.

## Start

```sh
cd deploy
docker compose up -d --build --wait
```

The OpenTDF platform stops at startup when it cannot fetch the provider's discovery document or keys; it restarts automatically until the provider is reachable.

Once OpenTDF and the policy service are healthy, the `opentdf-provisioning` job creates the KAS's hybrid key in OpenTDF's key registry, makes it the base key that new envelopes use, applies the attributes derived from each SPIF, then exits; running it again changes nothing. The job owns the subject mappings of these attributes: a mapping written by hand on one of their values is removed at its next run. It also owns the base key, which it sets back to its hybrid key at each run. When it fails, for instance because the provisioning client is not registered yet, `docker compose up --wait` reports it and exits with an error, while the rest of the stack keeps running: until provisioning succeeds, no portion can be encrypted, and OpenTDF refuses the key of those encrypted with the labels' attributes. Its reason is in `docker compose logs opentdf-provisioning`, and `docker compose up -d` runs it again.

Readers check each portion's label against the attribute values its envelope was sealed with, which the policy service derives from the label's SPIF. A change of the attribute values a SPIF gives its labels, through its attribute namespace or the name of a classification, a category or a category's value for instance, leaves the portions sealed before it refused until they are sealed again, which nobody can do from the panel, since it shows no one their text: keep the attribute values of a security policy in use, or go back to them to read those portions again.

## Checks

```sh
curl -fsS https://portail.<DOMAIN>/healthz          # {"status":"ok"}
curl -fsS https://docs.<DOMAIN>/healthcheck         # true
curl -fsS https://tdf.<DOMAIN>/healthz              # {"status":"SERVING"}
curl -fsS https://tdf.<DOMAIN>/.well-known/opentdf-configuration | jq -r .base_key.public_key.algorithm   # hpqt:secp384r1-mlkem1024
curl -s -o /dev/null -w '%{redirect_url}\n' -H 'Accept: text/html' https://portail.<DOMAIN>/   # https://portail.<DOMAIN>/auth/login?returnTo=%2F
```

`docker compose logs opentdf-provisioning` shows `KAS key provisioned`, then `Policy provisioned` for each policy.

The journal records every change of a base label or a portion, every deletion of a portion and every protection of existing content made in the panel, with the person who made it, every copy in clear that a panel finds, in a text document or a workbook, with the person whose panel found it, the portion, and the paragraph or the sheet position and row that holds it, never the text nor a sheet's name, every upload, every save that lowers a label or removes a portion, every clearance change made on the administration page, with the administrator, every editing session ended because a base label or a revocation excludes someone, every alert on a stored file, and every sealed copy exported or refused: administrators read it on the portal's **Journal** page. The portal keeps it in the stack's database, in a schema that the `database-setup` job creates at each start, through a role that may add entries and read them only, whose password `JOURNAL_DB_PASSWORD` is: `deploy/scripts/init-env.sh` generates it, and adds it to an existing `deploy/.env`. The portal also writes the journal to its log: `docker compose logs portal | grep -E 'Base label|Portion|Existing content|Copy in clear|Document uploaded'`. Back up the journal with the database.

Each save the portal stores has a signed binding. To check one, download the document, unzip it, and run `xmlsec1 --verify` on its binding part with the certificate of the authority that issued the signing certificate, the first of `BINDING_TRUST_ANCHORS`, as `--trusted-pem`, mapping each `pack:///` part that the signature's `Manifest` references to its file: `--id-attr:Id urn:nato:stanag:4778:bindinginformation:1:0:MetadataBinding --enabled-reference-uris same-doc,remote --url-map:pack:///word/document.xml word/document.xml`, and so on. The line `Manifests References (ok/all)` must show every part as matching; xmlsec1 1.3 and later print it with `--verbose` only. A signature that holds proves that the platform computed the document label from the labels in clear and bound it to those parts when it stored the file, not who wrote the content. The portal logs a document label it had to replace, with `Document label replaced at save`, and a binding it could not sign, which it stores unsigned. Whenever it serves a stored file, it also has the policy service check its signature, and logs a file that no longer matches it, with `Stored file no longer matches its signature`, or a labelled file that holds none, with `Stored file unsigned`, and a file that holds a Sensitivity Label Information part, which the platform never writes, with `Stored file holds a Sensitivity Label Information part`.

Then sign in with an account of the provider, open a demo document and check that the labelling panel shows your name.

## Demo replay

`pnpm --filter @dcs/e2e demo` replays the demo scenario ([walkthrough](walkthrough.md)) on a hosted stack too, from a checkout of the deployed version. It signs in two personas of the provider: Alice Martin, a member of `ADMINISTRATORS_GROUP`, with the login `alice`, and Bob Walker, with the login `bob`, under these names, whose clearances the stack's seed holds as `deploy/directory/seeds/demo.json` does. It creates documents, ends Bob's clearance then gives it back, and adds to the journal: replay it on a stack whose data may go, before resetting it for a demo. It reads its settings from the environment:

- `DOMAIN`: the stack's domain;
- `REMOTE_STACK=true`, for a stack on another machine, whose host names the DNS resolves; otherwise the browsers lead them to this machine;
- `BINDING_TRUST_ANCHORS`: the stack's, as `deploy/.env` holds them, to check the signed bindings;
- `MARKING_LANGUAGE`: the stack's, `fr` or `en`, in which the replay picks and checks the markings; `fr` when it is not set;
- `DEMO_MAIL_DOMAIN`: the domain of the personas' addresses at the provider, when it is not `dcs.test`;
- `DEMO_PASSWORD_ALICE` and `DEMO_PASSWORD_BOB`: their passwords at the provider, when these are not their logins;
- `SIGN_IN_MODULE`: for a provider whose sign-in page differs from the local IdP's, the absolute path of a module that exports `signInAtProvider(page, account)`. The replay calls it once the portal has led the browser's `page` to the provider, to sign `account.login` in with `account.password`; the portal then greets the persona by name.

The replay opens its editors and portion pages in English, as `?lang=en` does, whatever `EDITOR_LANGUAGE`: its checks read their English texts.

Its upload of [step 10](walkthrough.md#10-an-upload) keeps the label the file carries, which only the example label mapping pairs with a label of the demo policy: on a stack without it, the portal refuses the upload and the replay stops there. Replay on a stack whose `LABEL_MAPPING_FILE` is `/spif/demo-fr.label-mapping.json`, as `deploy/.env.example` sets it; after changing it, run `docker compose up -d policy`, which recreates the policy service with it.

For a demo played by hand, once the stack is reset, `pnpm --filter @dcs/e2e forged-label`, with the same settings, prepares [step 22](walkthrough.md#22-a-forged-label): it seals a paragraph at SPÉCIAL FRANCE in a DIFFUSION RESTREINTE document of Alice's, copies its envelope into a DIFFUSION RESTREINTE document of Bob's under that label, checks that Alice's panel refuses it, and prints the address of Bob's document.

Its [step 23](walkthrough.md#23-a-sealed-copy) exports a sealed copy from the document list, which needs the export on: with `SEALED_COPY_EXPORT=false`, the list offers no **Export sealed copy** and the replay stops there. The step checks the label authority's signature on the copy's label with the keys that the policy service publishes through the portal, as the labelling panel does: it reads no certificate of the stack's, and a demo played by hand has nothing to prepare for it.

Its [step 24](walkthrough.md#24-a-copy-in-clear) needs the copy guard on, which is the default: with `COPY_GUARD=false`, the panel refuses no copy and finds none in the body, and the replay stops there. The step reads the journal as Alice, an administrator, and a demo played by hand has nothing to prepare for it either.
