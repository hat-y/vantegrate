# syntax=docker/dockerfile:1.6
# VantegrateCoreApp, multi-stage, linux/arm64.

FROM --platform=linux/arm64 node:20-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY . .
RUN npm run build

FROM --platform=linux/arm64 node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000
USER node
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
EXPOSE 3000
# Next 16 standalone with Turbopack binds to the container's primary
# IP on the bridge network, not 127.0.0.1. Use process.env.HOSTNAME
# (set automatically by Docker to the container's hostname, which
# resolves to the right IP) instead of the literal loopback.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "require('http').get(`http://${process.env.HOSTNAME}:3000/api/health`, r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"]
CMD ["node", "server.js"]
