FROM node:22.23.3-alpine AS base
RUN npm install --global pnpm@10.27.0
# Lets pnpm reshape node_modules without asking for confirmation.
ENV CI=true
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
# The lockfile resolves the web SDK to the vendored build.
COPY plugin/vendor plugin/vendor

FROM base AS plugin
# Without running the packages' scripts, which would compile the native
# PKCS#11 module, which the plugin does not need, with tools this stage
# lacks.
RUN npm_config_ignore_scripts=true pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile --filter @dcs/plugin... \
  && pnpm --filter @dcs/plugin build

# pkcs11js, which reaches the portal's token, compiles when it installs: the
# tools it needs stay in this stage.
FROM base AS install
RUN apk add --no-cache python3 make g++
# pkcs11js compiles against the headers this image ships, without fetching
# them.
ENV npm_config_nodedir=/usr/local
RUN pnpm fetch --prod
COPY . .
RUN pnpm install --offline --frozen-lockfile --prod --filter @dcs/portal...

FROM node:22.23.3-alpine
# SoftHSM holds the portal's token in the standalone stack, and its PKCS#11
# library reaches it (ADR 0015).
RUN apk add --no-cache softhsm
COPY --from=install /repo /repo
COPY --from=plugin /repo/plugin/dist /repo/portal/plugin-dist
WORKDIR /repo/portal
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "src/main.ts"]
