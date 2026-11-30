# The stack runs on ONLYOFFICE Docs or a fork of it

The Document Server, which runs the editors and co-editing for the portal, is ONLYOFFICE Docs Community Edition by default. The stack also runs on Euro-Office, a fork of ONLYOFFICE Docs 9.3, and on ElixirOffice, built on Euro-Office, for an organisation that prefers, or must use, one of them. Each fork has a Compose file of its own, which `COMPOSE_FILE` in `deploy/.env` names: it builds the fork's image and replaces the `onlyoffice` service's folders and health check. The service keeps its name, and the portal, the labelling panel, the policy service and OpenTDF do not change. The end-to-end suite, the search of the Document Server and the walkthrough's replay run unchanged on each of the three, and CI is green only when all three pass.

What differs between them:

- **Folders**: each installs under its own name, in `/var/www/<name>/documentserver`, with its working files in `/var/lib/<name>` and `/var/www/<name>/Data`, its logs in `/var/log/<name>`, and the shared settings the stack mounts in `/etc/<name>/documentserver`. ElixirOffice also links `/var/www/onlyoffice` to its own folder.
- **Embedded database**: ONLYOFFICE Docs keeps the co-editing changes in memory and writes them, with the saved file, in its working files. The forks run PostgreSQL, Redis and RabbitMQ inside their container, write the changes to the database, and delete them once the portal has the saved file. PostgreSQL compresses the longer ones in its files, where the search cannot read them: CI has the database log every statement that changes data, values included, and the search reads that log ([SECURITY.md](../../SECURITY.md#known-limitations)).
- **Platforms**: ONLYOFFICE Docs and Euro-Office publish their images for amd64 and arm64; ElixirOffice for amd64 only, which arm64 machines run under emulation, and which the Helm chart runs on amd64 nodes only.
- **Changes to the Document Server's code**: the project changes a Document Server's editors where they would break the stack, in a derived image, until a release fixes the problem. Each change fails the image's build when its target is missing, so that a release that changes that code shows; each change to a fork names the fork's report of the problem, and goes once a release of every product it applies to fixes it. The README's [Stack](../../README.md#stack) lists the changes.
- **Interface**: Euro-Office's toolbar shows the labelling panel's button without its caption when the window is too narrow for it, and ElixirOffice's ribbon folds the groups that do not fit the window into drop-down buttons, that button included: the tests find the button by its icon, and open the drop-down as a user would.

Adding a fork takes a Compose file that replaces the `onlyoffice` service's image, folders and health check, a stage of the derived image for its changes (in [`deploy/euro-office/Dockerfile`](../../deploy/euro-office/Dockerfile) for a product built on Euro-Office), its folders in the search of the Document Server's working files, and an entry in the CI matrix of the end-to-end job, which says whether it runs PostgreSQL. For the Helm chart, it also takes an entry in the publication of the stack's images ([`.github/workflows/images.yml`](../../.github/workflows/images.yml)), a value of the chart's `documentServer.engine`, with the startup probe its entrypoint calls for, its resources, the environment its Compose file sets and, for a fork published for one platform, the nodes it runs on, and that value in the chart's rendering check ([`deploy/helm/check.sh`](../../deploy/helm/check.sh)) and in the CI matrix of the chart's installation job. Dropping one removes the same.

## Considered Options

- **Replacing ONLYOFFICE Docs with a fork**: ONLYOFFICE Docs stays the default, which the stack was built and proven on, and the fallback when a fork fails.
- **A branch per fork**, as the forks were first tried. `main`'s CI did not test them, and each change to `main` had to be carried over to each branch: the forks now live in `main`, and its CI tests all three Document Servers.
- **Waiting for the forks' releases** rather than changing their code. The project reports each problem to the fork, but the stack would not run on it until a release fixes the problem.

## Consequences

- Each pull request and each push to `main` runs the end-to-end job three times, in parallel: three times the runner time. The chart's installation job builds each Document Server's image a second time, and starts a kind cluster for each.
- A fork's problem fails CI even when ONLYOFFICE Docs passes.
- On a fork, co-editing changes also go to the database's files, beside the Document Server's working files. The search reads both, and the database's log, where it requires an unencrypted portion's text: CI has the database log the changes, and a search elsewhere needs the same setting ([CONTRIBUTING.md](../../CONTRIBUTING.md#development-environment)).
- ElixirOffice runs under emulation on arm64 machines, more slowly.
