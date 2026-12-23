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
# Build stages run on the BUILD machine's architecture and cross-compile to the target. Building
# arm64 under QEMU on an amd64 CI runner took over an hour; cross-compiling natively takes minutes.
# When build and target architectures match, the same steps compile natively.
FROM --platform=$BUILDPLATFORM rust:${RUST_VERSION}-slim-bookworm AS chef
ARG TARGETARCH
RUN cargo install cargo-chef --locked
RUN set -eu; \
    case "${TARGETARCH}" in \
      arm64) TRIPLE=aarch64-unknown-linux-gnu; CROSS_PKGS="gcc-aarch64-linux-gnu libc6-dev-arm64-cross" ;; \
      amd64) TRIPLE=x86_64-unknown-linux-gnu; CROSS_PKGS="gcc-x86-64-linux-gnu libc6-dev-amd64-cross" ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    if [ "$(dpkg --print-architecture)" != "${TARGETARCH}" ]; then \
      apt-get update; \
      apt-get install -y --no-install-recommends ${CROSS_PKGS}; \
      rm -rf /var/lib/apt/lists/*; \
    fi; \
    rustup target add "${TRIPLE}"; \
    echo "${TRIPLE}" > /rust-target
# Linkers and C compilers (ring, bundled sqlite) for both triples; on a native build these are the
# host's own triple-prefixed gcc.
ENV CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc \
    AR_aarch64_unknown_linux_gnu=aarch64-linux-gnu-ar \
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc \
    CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc \
    AR_x86_64_unknown_linux_gnu=x86_64-linux-gnu-ar \
    CARGO_PROFILE_RELEASE_STRIP=true
WORKDIR /app

# ─── Stage 2: planner ───────────────────────────────────────────
FROM chef AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

# ─── Stage 3: builder ───────────────────────────────────────────
FROM chef AS builder
COPY --from=planner /app/recipe.json recipe.json
# Dependencies only: this layer is reused until the dependency graph changes.
RUN cargo chef cook --locked --release --target "$(cat /rust-target)" -p vantegrate-core-api --recipe-path recipe.json
COPY . .
RUN cargo build --locked --release --target "$(cat /rust-target)" -p vantegrate-core-api \
 && mkdir -p /out \
 && cp "target/$(cat /rust-target)/release/vantegrate-core-api" /out/vantegrate-core-api

# ─── Stage 4: runtime ───────────────────────────────────────────
FROM debian:bookworm-slim AS runtime
# ca-certificates: outbound https (OpenRouter, n8n, Meta Graph API, S3). curl: HEALTHCHECK.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 vantegrate \
 && useradd --system --uid 10001 --gid vantegrate --no-create-home --shell /usr/sbin/nologin vantegrate

COPY --from=builder /out/vantegrate-core-api /usr/local/bin/vantegrate-core-api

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
