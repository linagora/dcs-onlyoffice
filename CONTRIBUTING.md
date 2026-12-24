# Contributing to DCS ONLYOFFICE

Thank you for your interest in DCS ONLYOFFICE. Bug reports, ideas, documentation and code are all welcome. This guide explains how to set up the project, the checks to run and the conventions we follow.

Issues and pull requests are public, and written in English. Never include internal information, credentials, personal data or real protected content: use fictional data only.

## Ways to contribute

- **Report a bug or suggest a feature** by opening an [issue](https://github.com/linagora/dcs-onlyoffice/issues/new/choose). Please search the existing issues first.
- **Report a vulnerability privately**, never in a public issue: see [SECURITY.md](SECURITY.md).
- **Improve the documentation**, or the labelling panel's texts, in English and French.
- **Submit a pull request.** For anything beyond a small fix, open an issue first so that we agree on the change before you invest time in it.

## Development environment

The `standalone` stack runs entirely on your machine, with fictional accounts, a fictional security policy and fictional documents.

Requirements: Docker with Compose v2, which the tests of the policy service and of the portal also run a throwaway PostgreSQL with, Node.js 22.18 or later, pnpm 10 (`corepack enable` provides it), OpenSSL, xmlsec1, the independent verifier of the document label binding's signature that the tests run (`brew install libxmlsec1` on macOS, `apt-get install xmlsec1` on Debian and Ubuntu), and SoftHSM, the PKCS#11 token the tests of the policy service and of the portal's sign-in client sign with (`brew install softhsm` on macOS, `apt-get install softhsm2` on Debian and Ubuntu; `SOFTHSM2_MODULE` names its library when the tests do not find it), and xmllint, which checks mission profiles against their published schema (macOS ships it, `apt-get install libxml2-utils` on Debian and Ubuntu). `pnpm install` builds `pkcs11js`, which reaches the token, with Python and a C++ compiler, such as Xcode's command line tools or `build-essential`.

```sh
pnpm install
deploy/scripts/start.sh                                   # the standalone stack on dcs.localhost
pnpm --filter @dcs/e2e exec playwright install chromium firefox
```

- **Sign in.** Open https://portail.dcs.localhost, which Chrome and Firefox reach without any change (another browser needs the host names in `/etc/hosts`, as the [README](README.md#run-the-stack-locally) shows), and sign in with a fictional account: `alice`, `bob`, `chloe`, `dan` or `erin`, whose password is the login. `alice` is an administrator. The end-to-end tests need no hosts file, under the `DOMAIN` of `deploy/.env`: under `.localhost`, their browsers resolve the host names by themselves; under another domain, the test configuration leads the names to the local reverse proxy.
- **Rebuild after a change.** The portal and the policy service run their TypeScript sources directly with Node.js type stripping, and the portal's image also builds the plugin: after a change to any of the three, rebuild their images with `docker compose up -d --build`.
- **Another Document Server.** The stack runs on ONLYOFFICE Docs unless `COMPOSE_FILE` in `deploy/.env` names a fork's Compose file, Euro-Office's or ElixirOffice's, as the [README](README.md#choose-the-document-server) shows; `deploy/scripts/start.sh` and the tests then run on that fork. ElixirOffice is published for linux/amd64 only: on an arm64 machine, such as a Mac with Apple silicon, it runs under emulation, more slowly. On a fork, the search of the Document Server's working files also reads the database's log, which must log the statements that change data from before the end-to-end tests, as the CI's step "Log what reaches the Document Server's database" has it do: run `docker compose exec -T onlyoffice su postgres -c "psql -X -qAt -v ON_ERROR_STOP=1 -c \"ALTER SYSTEM SET log_statement = 'mod'\" -c 'SELECT pg_reload_conf()'"` in `deploy` after starting the stack. The setting lasts until the fork's container is recreated; the log then holds the texts the tests write, fictional ones only.
- **Configuration upgrades.** Running `deploy/scripts/init-env.sh` again on an existing `deploy/.env` sets the secrets that are missing or empty, such as those a new version introduces, and changes nothing else; other new settings have defaults in the Compose file. The signed binding brought the secret the portal and the policy service share, and trust anchors the demo certificate authority, which certifies the label authority's key and which the tests of a change of key need. The label authority's token brought its two PINs: the script also removes the signing key that earlier versions kept in `deploy/.env`, and adds its certificate to the previous signing certificates, or generates a demo authority for a `deploy/.env` whose self-signed demo key no authority certified; restart the stack afterwards, and the token generates a new key. Certificate status brought the demo authority's revocation list, fresh ten years: the script adds it to a `deploy/.env` that holds the demo authority's key but no list. The tests of a change of key have the token's job generate a key under a new label, and the policy service sign with it. The portal's key brought the PINs of the portal's token and the secret of the local IdP's client of the tests, `TESTS_CLIENT_SECRET`, with which the end-to-end tests ask a person's token: the script adds them, and the stack's next start readies the token. The key with which the portal decrypts ID tokens needs nothing: the stack's next start generates it in the same token, and the demo authority certifies it. Mission profiles brought a demo mission authority and a demo endorsing authority, with their revocation lists and their keys, with which the end-to-end tests of missions and the demo certify the signers of their profiles: the script adds them to a `deploy/.env` that trusts no authority of either role, and the lists to one that holds both keys but no lists; restart the stack afterwards. A `deploy/.env` created before portion locks existed lacks `PORTION_LOCK_LEASE_SECONDS=20`, which the test of an abandoned lock needs, one created before the periodic check of the clearances lacks `CLEARANCE_CHECK_SECONDS=10`, which the test of an expiry needs, and one created before sensitivity labels lacks `LABEL_MAPPING_FILE=/spif/demo-fr.label-mapping.json`, which their tests need: add them, then restart the stack. A `deploy/.env` created before the stack moved to `dcs.localhost` keeps its `dcs.test` host names, and the tests follow it.

## Checks

Run them before asking for a review. The end-to-end tests and the two scripts after them need the running `standalone` stack.

```sh
pnpm typecheck    # every package
pnpm test         # policy service API tests, the panel's reading of portions, the portal's handling of errors and its sign-in client, no stack needed
pnpm e2e          # end-to-end tests against the running stack
pnpm --filter @dcs/e2e search-document-server   # then: no portion text among the Document Server's working files
pnpm --filter @dcs/e2e check-internal-route     # the Document Server's route: no public host, no forwarding, its own token only
pnpm --filter @dcs/e2e demo                     # the demo replayed, with a video of each person
```

The CI runs the type checks, the API tests, the plugin's tests and the portal's, then, on each of the three Document Servers, the end-to-end tests on Chromium and Firefox, searches the Document Server's working files for portion texts, then replays the demo; it must pass on all three.

The CI also runs [`deploy/helm/check.sh`](deploy/helm/check.sh), which renders the Helm chart of `deploy/helm/dcs` with `helm lint --strict` for each Document Server it runs and checks the Document Server's image, folders, startup probe and memory, as well as ElixirOffice's amd64 nodes and fonts, and the label authority's token: SoftHSM's volume, the init container that readies it and the PINs from the Secret, or, with a hardware token's library, none but the user PIN. It checks the chart's scripts with ShellCheck. It then installs the chart on a throwaway kind cluster, for each of these Document Servers, with the Document Server's image that the change builds, and waits until the Document Server is ready.

- **Browsers.** The end-to-end suite runs on Chromium. Tests of browser-specific behaviour carry the `@cross-browser` tag, and also run on Firefox.
- **Screenshots.** When a page shown in the README or the demo's walkthrough changes, refresh the screenshots with `pnpm --filter @dcs/e2e captures`, which takes both; the header of [`e2e/captures/captures.spec.ts`](e2e/captures/captures.spec.ts) says which stack it expects. The walkthrough and the replay of the demo play one scenario, [`e2e/demo/scenario.ts`](e2e/demo/scenario.ts): a change to the demo goes there.

## Conventions

### Language

- **English everywhere.** Everything in the repository is written in English: code, comments, documentation, commit messages, issues and pull requests.
- **Markings** shown to users come from the SPIF, in the language it provides.
- **The plugin's own texts are the one exception.** They exist in English and French, in `plugin/src/messages.ts` and in the `nameLocale` and `descriptionLocale` of `plugin/public/config.json`, and the tests quote them in the language they check. A new text needs both languages; technical error details stay in English.
- **Domain vocabulary.** Name domain concepts with the terms of the glossary, [CONTEXT.md](CONTEXT.md), and avoid the words it lists as ones to avoid. [docs/adr](docs/adr) records the architecture decisions.

### Code

TypeScript is strict. Node.js strips types without transforming code, so only erasable syntax is allowed: no `enum`, `namespace` or constructor parameter properties. On top of that:

- named exports only, never `export default` (build tool configuration files excepted);
- explicit types on exported functions and values;
- no `any`: external data is `unknown` until a type guard checks it;
- `null` rather than `undefined` for a value that is absent on purpose;
- `#` for private members;
- no `console.log`: the servers use the Fastify logger, the plugin its `logProblem` helper;
- every type assertion (`as`) carries a `// SAFETY:` comment saying why it holds;
- `async`/`await` rather than promise chains, and a fire-and-forget promise gets a `.catch()` that reports the failure;
- comments explain why, not what.

### Tests

- **Three public seams.** Tests check behaviour through the policy service's HTTP API, in process with `node:test`; through the panel's reading of portions, the portion reader and the label a reading shows, with `node:test` too and fakes of OpenTDF and of the policy service, the systems it reaches; and through the whole stack in the browser, with Playwright. Internals are not tested directly.
- **The portal's handling of errors.** The portal has no seam in process, and the stack cannot make one of its routes fail at will: its handling of the errors that no route answers is tested on an application of its own, in process with `node:test`, which shows that an error's detail never reaches the answer and stays in the log.
- **The portal's sign-in client.** The stack's identity provider cannot sign an ID token with a key it does not publish, nor show what the portal's assertion and its signed authorization request hold, nor encrypt an ID token wrongly, or with every algorithm in a reasonable time: the portal's sign-in client is tested in process with `node:test`, against a fictional provider that the fetch it is given reaches, which encrypts the ID token with jose when a test asks, with its keys in a SoftHSM token that the job of the portal's token readies, and so are the portal's sign-in routes that answer for it, which have the clearances waiting for the person attached, through a fake of the policy service.
- **The settings of the portal's sign-in client.** A portal that its settings stop answers no request: how the portal reads those of its sign-in client, and refuses those that cannot work together, is tested in process with `node:test`.
- **The tokens.** Besides the policy service's HTTP API, its tests run, as processes, the jobs that ready the label authority's token and the portal's, whose output, error output and key set they read, and the policy service's start, which refuses a token it cannot sign with. They act on the SoftHSM token as a token can fail: they have it drop its sessions, and move its folder out of reach. `@dcs/pkcs11/testing` gives them SoftHSM's library and a fictional authority.
- **The mission profile tool.** It is tested through its command line, as a process, with two SoftHSM tokens for the mission authority and the endorsing authority, the test PKI and fictional SPIFs (`policy/test/fixtures/missions`). xmlsec1 verifies the signatures it makes, independently, and xmllint validates what it writes against the published schema.
- **The import of mission profiles.** The policy service's import is tested through its HTTP API, in process, with a store in memory in place of PostgreSQL, the test PKI and the demo SPIF and directory; the checks of the policies a profile designates, with the fictional SPIFs of the tool, which xmlsec1 signs, as a policy authority would, with keys that the test PKI certifies, and a service started again on the same store with another SPIF; the setting of the policy authorities' anchors, by the policy service's start, as a process; the portal's Missions page, the open missions and the stack's settings, end to end, with a profile that the tool assembles and xmlsec1 signs with keys that the demo authorities of missions certify.
- **The clearance directory's store.** The API tests keep the directory in memory: the PostgreSQL store, and its change of a directory that knew people by e-mail address alone, are tested against a throwaway PostgreSQL of the stack's image, which Docker runs and the stack's own setup job readies, with the query that OpenTDF's settings give its entity resolution, run as OpenTDF's role.
- **Derived clearances.** How the equivalences of SPIFs read another policy's labels, and the clearances they derive, are tested in process with `node:test`, on fictional SPIFs (`policy/test/fixtures/equivalences`): through the loading of SPIFs, which refuses the equivalences that cannot work, and through the derivation that the clearance directory applies at each change of a clearance held, which the API tests reach only through the people their directory knows.
- **Alternative labels.** The alternative labels that the equivalences of a SPIF give a label under another policy, for a release and at an upload, and the policies a document may be released under, are tested in process with `node:test`, on the same fictional SPIFs: the demo's, which the API tests sign and verify alternative labels with, declare too few equivalences to show a choice that a label leaves unmade, a value discarded or an equivalence applied at one end only.
- **The portal's clearance page and its journal of derived clearances.** The stack's directory holds the demo's people alone: the page that groups clearances by person, shows those derived read-only and offers to grant or remove one is tested in process with `node:test`, rendered from the entries the test gives; so is the journal of the changes of derived clearances, against a fake of the policy service that keeps them until told which the portal journaled.
- **The portal's document list, release page and journal page.** The stack cannot bring every state of these pages about at will, such as a policy service that cannot tell which missions are open or which policies a document may be released under: they are tested in process with `node:test`, rendered from the documents, decisions and entries the test gives.
- **The journal chain.** The chain that the database gives the journal, and its verifier, are tested with `node:test` against a throwaway PostgreSQL, which `@dcs/journal/testing` starts for these tests and for those of the clearance directory's store: the portal's journal writes the entries, a test makes one fault as the database's superuser, and the verifier, called in process or run as its command, names the first entry at fault.
- **The KAS key.** The provisioning job's handling of the KAS key is tested in process with `node:test`, against a fake of OpenTDF's key registry that answers the Connect calls the job makes with the effects OpenTDF 0.27 gives them, and no other call: a rotation, a run again, a setting that names a key rotated out, the period of each key. The portal's report of what a KAS key protects is tested in process too, on a folder of stored documents and a journal of exports that the test gives it.
- **The stack itself.** Besides these seams, end-to-end tests may act on the stack through `docker compose` in `deploy`: to run the provisioning job again, with the KAS key identifier of `deploy/.env` or a new one, which rotates the stack's KAS key for good, and the portal's report of what a key protects; to make the clearance directory unreadable to OpenTDF, as an outage would, then restart the policy service, which restores its grants; to run the job that readies the label authority's token, which writes the certificate of the key the stack signs with, or, under a new key label, readies a new key; to move the token's folder out of SoftHSM's reach and back, as a token lost on the network would be, then restart the policy service, which finds the token again; to restart the policy service with other signing settings than `deploy/.env` gives, as a change of key or a revocation list would, then with those of `deploy/.env` again; to restart the local IdP and the portal with another authentication method at the token endpoint, with signed authorization requests, with encrypted ID tokens, or with the claims named by URI, then with the settings of `deploy/.env` again; to run the job that readies the portal's token with a key to publish beside the one the portal signs with, or with a new key for the portal to decrypt with, then restart the local IdP and the portal with other key labels, then with those of `deploy/.env` again; to restart the proxy alone with TLS 1.2 added, then with the settings of `deploy/.env` again; to restart the portal alone with the export of sealed copies hidden, or with the copy guard off, then with the settings of `deploy/.env` again; to check that the role with which the portal keeps the journal can neither change nor delete an entry, to verify the journal in the portal's container, and to read with that role which first valid days the journal's clearance changes already hold, so that a test draws one of its own; to change a clearance in the clearance directory itself, as a change made outside the administration page, or grant one there that waits for its person's sign-in; to store a file in the portal's storage, as someone with access to it could; and to read the portal's log, where the portal writes the journal too.
- **The Document Server's own steps.** When the order in which a Document Server's editor runs its steps decides a failure, and a test cannot bring that order about from outside, the test may run those steps of the editor itself, in the editor's frame: the end of the spreadsheet editor's side menu setup, once the panel has opened (`e2e/tests/support/workbooks.ts`).
- **Portion texts.** One check looks further, because keeping portion texts out of the Document Server is what the project guarantees first: every portion text a test writes carries a marker (`e2e/tests/support/marker.ts`), and after the end-to-end suite a script searches the Document Server's working files for it.
- **Independent expected values.** Expected values come from the standards, the SPIF or a reference implementation, never recomputed the way the code computes them.

### Commits

We follow [Conventional Commits](https://www.conventionalcommits.org), with a capitalised subject in the imperative mood:

```text
feat(plugin): Insert portions from the context menu
test(e2e): Write to a document bypassing the panel
fix(deploy): Load ONLYOFFICE's analytics module under a name ad blockers allow
```

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test` and `chore`. Scopes in use: `plugin`, `portal`, `policy`, `deploy`, `e2e`, `ci`, `demo` and `research`.
- One subject per commit. When the reason for a change is not obvious from the diff, the body explains it, wrapped at 72 columns. Reference issues with `Refs #12` or `Closes #12`.
- Files, commits, pull requests and issues carry no attribution to tools: no co-author trailer for a tool, no "generated with" line.
- **Commits must be signed with SSH.** The `main` branch only accepts commits whose signature GitHub verifies:

  ```sh
  git config gpg.format ssh
  git config user.signingkey ~/.ssh/id_ed25519.pub
  git config commit.gpgsign true
  ```

  Then add the same key to your GitHub account as a **signing key** (Settings, SSH and GPG keys, New SSH key, key type "Signing Key"), with the email address of your commits verified on the account.

### Pull requests

- Branch from `main`: `feat/…`, `fix/…` or `chore/…`.
- Keep one concern per pull request. Its title is lowercase and under 70 characters, for example `feat: insert portions from the context menu`.
- The description has a single `## Summary` section with short bullets about what the diff changes, as the pull request template sets out.
- Run the checks above before asking for a review: the CI must pass.
- An automated review comments on every pull request: address its comments or answer them.
- A maintainer reviews the pull request and merges it with a merge commit, which keeps the history of its commits.

## License

By contributing, you agree that your contributions are licensed under the [GNU Affero General Public License v3.0](LICENSE), the license of the project. The exceptions are the texts of the format specifications under [docs/specification](docs/specification), of [protected portions](docs/specification/protected-portions-in-ooxml.md) and of [mission profiles](docs/specification/mission-profiles.md) with its schema: contributions to them are licensed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) (CC BY 4.0), as each specification states at its top.
