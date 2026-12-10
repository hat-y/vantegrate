# syntax=docker/dockerfile:1.6
# VantegrateCoreApp web, multi-stage, for the platform of the deploy target (linux/arm64 on the
# shared OCI VM, linux/amd64 elsewhere).
#
# The build stage always runs NATIVELY on the build machine ($BUILDPLATFORM): the Next build output
# (.next/static, server chunks) does not depend on the architecture, so cross-building does not pay
# for QEMU on `npm ci` + `next build`. The only architecture-specific runtime dependency is sharp
# (next/image optimisation): the standalone trace copies the BUILD host's binary, so the runtime
# stage replaces it with the one for its own platform (a small prebuilt-binary install, no compile).
# Context is the REPOSITORY ROOT (the web imports the generated contract types from
# packages/api-types through a tsconfig path): docker build -f apps/web/Dockerfile .

FROM --platform=$BUILDPLATFORM node:20-bookworm-slim AS builder
WORKDIR /app/apps/web
ENV NEXT_TELEMETRY_DISABLED=1
COPY apps/web/package.json apps/web/package-lock.json* ./
RUN npm ci
COPY packages/api-types /app/packages/api-types
# Explicit list: only what `next build` reads (never local env files or tooling dirs).
COPY apps/web/next.config.ts apps/web/tsconfig.json apps/web/postcss.config.mjs apps/web/next-env.d.ts ./
COPY apps/web/src ./src
COPY apps/web/public ./public
RUN npm run build

FROM --platform=$TARGETPLATFORM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000 NEXT_TELEMETRY_DISABLED=1
# Keep in step with the sharp version in package-lock.json.
ARG SHARP_VERSION=0.34.5
USER node
COPY --from=builder --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/apps/web/public ./public
RUN set -eux; \
    rm -rf ./node_modules/sharp ./node_modules/@img; \
    npm install --prefix /tmp/sharp-install --no-save --no-package-lock --no-audit --no-fund "sharp@${SHARP_VERSION}"; \
    cp -R /tmp/sharp-install/node_modules/. ./node_modules/; \
    rm -rf /tmp/sharp-install "$HOME/.npm"; \
    node -e "require('sharp')"
EXPOSE 3000
# Next 16 standalone with Turbopack binds to the container's primary
# IP on the bridge network, not 127.0.0.1. Use process.env.HOSTNAME
# (set automatically by Docker to the container's hostname, which
# resolves to the right IP) instead of the literal loopback.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "require('http').get(`http://${process.env.HOSTNAME}:3000/api/health`, r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"]
CMD ["node", "server.js"]
