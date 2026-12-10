# syntax=docker/dockerfile:1.7
#
# Vantegrate Core API (Rust). Build context is backend/:
#   docker build -f backend/Dockerfile -t vantegrate-core-api:local backend
#
# Stages:
#   1. chef     - Rust toolchain + cargo-chef
#   2. planner  - dependency recipe (changes only when a Cargo.toml/Cargo.lock changes)
#   3. builder  - cargo chef cook (cached dependency layer) + release build of the API binary
#   4. runtime  - debian slim, CA certificates, non-root user
#
# Migrations are EMBEDDED in the binary at compile time (sqlx::migrate!("../../migrations") in
# vantegrate-core-store), so no SQL file is copied into the runtime image: `migrate` needs only
# MIGRATION_DATABASE_URL. Roles/hardening (backend/db/bootstrap.sql) are run by the DB admin
# before the first migration and are not part of the image (see ops/README.md).
#
# Commands (entrypoint is the binary): serve (default) | migrate | provision | seed-dev.

ARG RUST_VERSION=1.100.1

# ─── Stage 1: chef ──────────────────────────────────────────────
FROM rust:${RUST_VERSION}-slim-bookworm AS chef
RUN cargo install cargo-chef --locked
WORKDIR /app

# ─── Stage 2: planner ───────────────────────────────────────────
FROM chef AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

# ─── Stage 3: builder ───────────────────────────────────────────
FROM chef AS builder
COPY --from=planner /app/recipe.json recipe.json
# Dependencies only: this layer is reused until the dependency graph changes.
RUN cargo chef cook --release -p vantegrate-core-api --recipe-path recipe.json
COPY . .
RUN cargo build --release -p vantegrate-core-api \
 && strip target/release/vantegrate-core-api

# ─── Stage 4: runtime ───────────────────────────────────────────
FROM debian:bookworm-slim AS runtime
# ca-certificates: outbound https (OpenRouter, n8n, Meta Graph API, S3). curl: HEALTHCHECK.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 vantegrate \
 && useradd --system --uid 10001 --gid vantegrate --no-create-home --shell /usr/sbin/nologin vantegrate

COPY --from=builder /app/target/release/vantegrate-core-api /usr/local/bin/vantegrate-core-api

# The binary defaults to 127.0.0.1:3000, unreachable from outside the container.
ENV BIND_ADDR=0.0.0.0:3000 \
    LOG_FILTER=info
EXPOSE 3000
USER vantegrate:vantegrate

# /readyz proves the database answers (livez is static). start-period covers boot + pool connect.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["curl", "-fsS", "--max-time", "4", "http://127.0.0.1:3000/readyz"]

ENTRYPOINT ["vantegrate-core-api"]
CMD ["serve"]
