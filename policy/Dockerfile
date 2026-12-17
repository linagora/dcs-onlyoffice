# pkcs11js, which reaches the label authority's token, compiles when it
# installs: the tools it needs stay in this stage.
FROM node:22.23.3-alpine AS build
RUN apk add --no-cache python3 make g++ \
 && npm install --global pnpm@10.27.0
# Lets pnpm reshape node_modules without asking for confirmation.
ENV CI=true
# pkcs11js compiles against the headers this image ships, without fetching
# them.
ENV npm_config_nodedir=/usr/local
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
# The lockfile resolves the web SDK to the vendored build.
COPY plugin/vendor plugin/vendor
RUN pnpm fetch --prod
COPY . .
RUN pnpm install --offline --frozen-lockfile --prod --filter @dcs/policy...

FROM node:22.23.3-alpine
# SoftHSM holds the label authority's token in the standalone stack, and its
# PKCS#11 library reaches it (ADR 0012).
RUN apk add --no-cache softhsm
COPY --from=build /repo /repo
WORKDIR /repo/policy
ENV NODE_ENV=production
USER node
EXPOSE 3001
CMD ["node", "src/main.ts"]
