FROM ghcr.io/euro-office/documentserver:v9.3.8@sha256:0f19cb676d48f85b826e199ac9e773ea12130f7d32bfc9a45e86aea320441b8a

# When the editors receive their list of plugins, Euro-Office runs at once the
# first plugin their configuration starts automatically, where ONLYOFFICE waits
# for the editors' scripts to load if they have not yet. A plugin run that
# early never starts, and it has already left the list: the stack's plugin,
# which the portal starts that way, then never opens. The editors here run it
# as ONLYOFFICE's do. nginx serves these files uncompressed. Euro-Office has
# the report, https://github.com/Euro-Office/web-apps/issues/487, and a fix
# proposed for it: the change goes once a release of Euro-Office fixes the
# problem.
ARG APPS=/var/www/euro-office/documentserver/web-apps/apps
ARG EARLY='me.appOptions.canPlugins&&(me.refreshPluginsList(),me.runAutoStartPlugins())'
ARG DEFERRED='me.appOptions.canPlugins&&(me.refreshPluginsList(),Common.Controllers.LaunchController.isScriptLoaded()?me.runAutoStartPlugins():me.startOnPostLoad=!0)'
RUN bundles="$(grep -rlF --include=app.js "$EARLY" "$APPS")" \
  && [ -n "$bundles" ] \
  && for bundle in $bundles; do \
    perl -pi -e 's/\Q$ENV{EARLY}\E/$ENV{DEFERRED}/g' "$bundle" || exit 1; \
  done \
  && ! grep -rqF --include=app.js "$EARLY" "$APPS" \
  && [ "$(grep -rlF --include=app.js "$DEFERRED" "$APPS")" = "$bundles" ]
