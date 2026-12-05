# The Document Server of Euro-Office, or of a product built on it, which the
# Compose file that runs the stack on that product names instead. Each product
# builds the stage named after it, and installs in /var/www/<name>.
ARG IMAGE=ghcr.io/euro-office/documentserver:v9.3.8@sha256:0f19cb676d48f85b826e199ac9e773ea12130f7d32bfc9a45e86aea320441b8a
FROM ${IMAGE} AS euro-office

# When the editors receive their list of plugins, Euro-Office runs at once the
# first plugin their configuration starts automatically, where ONLYOFFICE waits
# for the editors' scripts to load if they have not yet. A plugin run that
# early never starts, and it has already left the list: the stack's plugin,
# which the portal starts that way, then never opens. The editors here run it
# as ONLYOFFICE's do. nginx serves these files uncompressed. Euro-Office has
# the report, https://github.com/Euro-Office/web-apps/issues/487, and a fix
# proposed for it; ElixirOffice, which builds on this stage, has its own,
# https://github.com/leag1234/elixiroffice/issues/124. The change goes once
# releases of both fix the problem.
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

# The editors list a side menu's buttons anew as they set the menu up, from
# their own buttons only, which drops the buttons of plugins already there.
# The spreadsheet editor does so once its styles have loaded, which can come
# after the stack's plugin has opened its panel in the right menu, and shows
# its cell settings in the panel's place: the panel asks for its place back,
# but the editor finds no button for it, and leaves it hidden. The editors here
# keep the plugins' buttons, with ONLYOFFICE's fix, which ONLYOFFICE Docs 9.4
# has, https://github.com/ONLYOFFICE/web-apps/commit/aed5b1aa, and which
# Euro-Office's development branch has too. nginx serves these files
# uncompressed. The change goes once releases of Euro-Office and ElixirOffice
# include the fix.
ARG DROPS='setButtons:function(btns){this.buttons=[],btns.forEach(_.bind(function(button){button&&button.cmpEl.is(":visible")&&this.buttons.push(button)},this))}'
ARG KEEPS='setButtons:function(btns){var prevButtons=this.buttons||[];this.buttons=[],btns.forEach(_.bind(function(button){button&&button.cmpEl.is(":visible")&&this.buttons.push(button)},this)),prevButtons.forEach(_.bind(function(button){button&&"plugin"==button.options.type&&this.buttons.push(button)},this))}'
RUN apps="$(find /var/www -mindepth 2 -maxdepth 2 -type d -name documentserver)/web-apps/apps" \
  && bundles="$(grep -rlF --include=app.js "$DROPS" "$apps")" \
  && echo "$bundles" | grep -q '/spreadsheeteditor/main/app\.js$' \
  && for bundle in $bundles; do \
    [ ! -e "$bundle.gz" ] && perl -pi -e 's/\Q$ENV{DROPS}\E/$ENV{KEEPS}/g' "$bundle" || exit 1; \
  done \
  && ! grep -rqF --include=app.js "$DROPS" "$apps" \
  && [ "$(grep -rlF --include=app.js "$KEEPS" "$apps")" = "$bundles" ]

# ElixirOffice's text editor closes its right panel for anyone who has never
# opened or closed it, and a plugin docked on the right, as the stack's is,
# opens inside that panel: the plugin runs, but nobody sees it. The editor here
# opens the panel for them, as ONLYOFFICE's and Euro-Office's do. ElixirOffice
# has the report, https://github.com/leag1234/elixiroffice/issues/123: the
# change goes once a release fixes the problem.
FROM euro-office AS elixiroffice
ARG CLOSED='null===Common.localStorage.getItem("de-hidden-rightmenu")&&Common.localStorage.setBool("de-hidden-rightmenu",!0)'
ARG OPEN='null===Common.localStorage.getItem("de-hidden-rightmenu")&&Common.localStorage.setBool("de-hidden-rightmenu",!1)'
RUN bundle="$(find /var/www -mindepth 2 -maxdepth 2 -type d -name documentserver)/web-apps/apps/documenteditor/main/app.js" \
  && grep -qF "$CLOSED" "$bundle" \
  && perl -pi -e 's/\Q$ENV{CLOSED}\E/$ENV{OPEN}/g' "$bundle" \
  && ! grep -qF "$CLOSED" "$bundle" \
  && grep -qF "$OPEN" "$bundle"
