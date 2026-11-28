# The Document Server of Euro-Office, or of a product built on it, which the
# Compose file that runs the stack on that product names instead. Each product
# builds the stage named after it.
ARG IMAGE=ghcr.io/euro-office/documentserver:v9.3.8@sha256:0f19cb676d48f85b826e199ac9e773ea12130f7d32bfc9a45e86aea320441b8a
FROM ${IMAGE} AS euro-office

# When the editors receive their list of plugins, Euro-Office runs at once the
# first plugin their configuration starts automatically, where ONLYOFFICE waits
# for the editors' scripts to load if they have not yet. A plugin run that
# early never starts, and it has already left the list: the stack's plugin,
# which the portal starts that way, then never opens. The editors here run it
# as ONLYOFFICE's do. nginx serves these files uncompressed.
ARG EARLY='me.appOptions.canPlugins&&(me.refreshPluginsList(),me.runAutoStartPlugins())'
ARG DEFERRED='me.appOptions.canPlugins&&(me.refreshPluginsList(),Common.Controllers.LaunchController.isScriptLoaded()?me.runAutoStartPlugins():me.startOnPostLoad=!0)'
RUN apps="$(find /var/www -mindepth 2 -maxdepth 2 -type d -name documentserver)/web-apps/apps" \
  && bundles="$(grep -rlF --include=app.js "$EARLY" "$apps")" \
  && [ -n "$bundles" ] \
  && for bundle in $bundles; do \
    perl -pi -e 's/\Q$ENV{EARLY}\E/$ENV{DEFERRED}/g' "$bundle" || exit 1; \
  done \
  && ! grep -rqF --include=app.js "$EARLY" "$apps" \
  && [ "$(grep -rlF --include=app.js "$DEFERRED" "$apps")" = "$bundles" ]

# ElixirOffice's text editor closes its right panel for anyone who has never
# opened or closed it, and a plugin docked on the right, as the stack's is,
# opens inside that panel: the plugin runs, but nobody sees it. The editor here
# opens the panel for them, as ONLYOFFICE's and Euro-Office's do.
FROM euro-office AS elixiroffice
ARG CLOSED='null===Common.localStorage.getItem("de-hidden-rightmenu")&&Common.localStorage.setBool("de-hidden-rightmenu",!0)'
ARG OPEN='null===Common.localStorage.getItem("de-hidden-rightmenu")&&Common.localStorage.setBool("de-hidden-rightmenu",!1)'
RUN bundle="$(find /var/www -mindepth 2 -maxdepth 2 -type d -name documentserver)/web-apps/apps/documenteditor/main/app.js" \
  && grep -qF "$CLOSED" "$bundle" \
  && perl -pi -e 's/\Q$ENV{CLOSED}\E/$ENV{OPEN}/g' "$bundle" \
  && ! grep -qF "$CLOSED" "$bundle" \
  && grep -qF "$OPEN" "$bundle"

# ElixirOffice's editors built from the source of its release, with the change
# in web-apps.patch, to test that change before proposing it to ElixirOffice:
# the release's web-apps commit and theme, built with the project's own webpack
# configurations under the release's version, build number and date.
FROM node:20-bookworm@sha256:8f693eaa7e0a8e71560c9a82b55fd54c2ae920a2ba5d2cde28bac7d1c01c9ba5 AS elixiroffice-web-apps
ARG WEB_APPS=31e46b8858542a259d6333593ae7d50d37f55c17
ARG RELEASE=v0.9.5
WORKDIR /src
RUN git init -q web-apps \
  && git -C web-apps fetch -q --depth 1 https://github.com/leag1234/web-apps "$WEB_APPS" \
  && git -C web-apps checkout -q FETCH_HEAD \
  && git clone -q --depth 1 --branch "$RELEASE" --filter=blob:none --sparse https://github.com/leag1234/elixiroffice \
  && git -C elixiroffice sparse-checkout set branding/web-apps/theme/elixiroffice \
  && cp -r elixiroffice/branding/web-apps/theme/elixiroffice web-apps/theme/
COPY web-apps.patch .
RUN git -C web-apps apply /src/web-apps.patch
WORKDIR /src/web-apps/build
RUN npm ci --no-audit --no-fund \
  && for editor in documenteditor spreadsheeteditor presentationeditor pdfeditor visioeditor; do \
    PRODUCT_VERSION=9.3.1 BUILD_NUMBER=60 BUILD_DATE=2026-11-26 THEME=elixiroffice NODE_ENV=production BUILD_ROOT=/out \
      node_modules/.bin/webpack --config "webpack.$editor.mjs" || exit 1; \
  done

# ElixirOffice's image with the editors above in place of its own, and the
# right panel open as in the elixiroffice stage.
FROM ${IMAGE} AS elixiroffice-source
ARG EARLY='me.appOptions.canPlugins&&(me.refreshPluginsList(),me.runAutoStartPlugins())'
ARG FIXED='me.startOnPostLoad=!Common.Controllers.LaunchController.isScriptLoaded(),!me.startOnPostLoad&&me.runAutoStartPlugins()'
ARG CLOSED='null===Common.localStorage.getItem("de-hidden-rightmenu")&&Common.localStorage.setBool("de-hidden-rightmenu",!0)'
ARG OPEN='null===Common.localStorage.getItem("de-hidden-rightmenu")&&Common.localStorage.setBool("de-hidden-rightmenu",!1)'
COPY --from=elixiroffice-web-apps /out/web-apps/apps /tmp/editors
RUN apps="$(find /var/www -mindepth 2 -maxdepth 2 -type d -name documentserver)/web-apps/apps" \
  && bundles="$(cd "$apps" && grep -rlF --include=app.js "$EARLY" .)" \
  && [ -n "$bundles" ] \
  && for bundle in $bundles; do \
    grep -qF "$FIXED" "/tmp/editors/$bundle" && cp "/tmp/editors/$bundle" "$apps/$bundle" || exit 1; \
  done \
  && rm -rf /tmp/editors \
  && ! grep -rqF --include=app.js "$EARLY" "$apps" \
  && bundle="$apps/documenteditor/main/app.js" \
  && grep -qF "$CLOSED" "$bundle" \
  && perl -pi -e 's/\Q$ENV{CLOSED}\E/$ENV{OPEN}/g' "$bundle" \
  && ! grep -qF "$CLOSED" "$bundle" \
  && grep -qF "$OPEN" "$bundle"
