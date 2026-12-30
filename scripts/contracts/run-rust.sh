#!/usr/bin/env bash
# Runs the Rust backend checks against a throwaway Postgres database:
#   (compose Postgres, roles from backend/db/bootstrap.sql) throwaway database owned by
#   vantegrate_migrator + harden_database.sql -> migrate + seed as vantegrate_migrator -> start the
#   Rust server as the NON-superuser vantegrate_app role (login rate limits effectively off; the
#   contract user is the fixture admin and holds `setup:manage`, so it may invite users; every test
#   server but the limits one mails to the smtp_sink process, the limits one has no SMTP at all)
#   (+ job_queue) plus a second server with the default limits -> rls_isolation + rbac_engine + tenant_resolution +
#   http_hardening + the whole shared contract suite + Rust-only auth, role, permission-set, group, muting, object-definition, record, navigation-admin, module-licence and Arconte tests + object storage (MinIO), product media + rate-limit tests
#   -> SIGTERM graceful-shutdown check.
# CONTRACT_SHARD=<name> runs one group of steps (CI runs them in parallel); see "Sharding" below.
# Always stops both servers (whole process groups) and drops the database.
# Env overrides: see lib-db.sh (PGUSER_NAME is the superuser used only to create/drop the database
# and for test-only admin queries), CONTRACT_PORT. Dev fixtures: <repo>/tenants.
set -euo pipefail


REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# --- Sharding (CI T10/S10) ------------------------------------------------------------------
# CI runs this script once per shard, each on its own runner with its own Postgres, MinIO, servers
# and database. CONTRACT_SHARD=<name> runs only that group of steps; unset (or "all") runs EVERY
# step, which is the local behaviour and what a human runs before a PR (AGENTS.md lesson 3). The
# server setup, migrate/seed and the final SIGTERM check run in every shard.
# Every step below is guarded by `if step <name>; then ... fi`. The map is the single place that
# assigns steps to shards: a step in no shard, in two shards, or a name that does not exist fails
# the run loudly BEFORE anything starts (CONTRACT_SHARD_CHECK=1 does only that check, no database;
# CI runs it in the `shards` job, and CONTRACT_SHARD_LIST=1 prints the shard names the CI matrix
# is built from, so a new shard needs no workflow edit). Balanced by CI durations (rough seconds):
# records_rust ~295, vantios_* parts 60-180 each, chat_console_rust 120-180, the rest 10-120.
# A new suite: add its `if step` block AND put its name in one shard here.
SHARD_NAMES=(core records chat vantios_a vantios_b vantios_c arconte)
SHARD_core=(rls_isolation rbac_engine job_queue tenant_resolution http_hardening api_contracts auth_rust
  onboarding_rust roles_rust permission_sets_rust users_admin_rust account_rust login_as_rust groups_rust muting_rust custom_objects_rust
  navigation_admin_rust settings_rust integrations_rust modules_rust sellium_excel_rust)
SHARD_records=(records_rust orders_rust sellium_panel_rust summary_figures_rust orders_n8n_rust catalog_rust cors_rust
  product_media_rust auth_limits object_storage provision_rust ai_usage_rust agent_lab_rust)
SHARD_chat=(chat_console_rust chat_folders_rust chat_ingest_rust chat_summary_rust assistant_runtime_rust
  chat_web_rust chat_dispatch_rust)
# vantios_a was the bottleneck (~16 min on CI: base 160 s, writes 191, confirm 144, orders+stats 172,
# setup+conversations 115), so its parts are split in two shards of ~6-7 min of tests each.
SHARD_vantios_a=(vantios_base vantios_writes_confirm vantios_setup_conversations)
SHARD_vantios_c=(vantios_writes vantios_orders_stats)
SHARD_vantios_b=(vantios_permissions vantios_knowledge vantios_attachments vantios_voice arconte_rust
  arconte_console_rust lab_tests_rust)
# Out of vantios_b, which passed the 30 min of its CI job (documents 200 s, intake 400, email 150 + 160).
SHARD_arconte=(arconte_documents_rust arconte_intake_rust email_intake_rust email_imap_rust)

if [[ "${CONTRACT_SHARD_LIST:-}" == 1 ]]; then printf '%s\n' "${SHARD_NAMES[@]}"; exit 0; fi

check_shard_map() {
  local declared mapped dup missing extra shard ref
  # Any `if step NAME` at any indentation, any name shape: a block the map cannot see must fail here.
  declared="$(grep -oE '^[[:space:]]*if step [^;[:space:]]+' "${BASH_SOURCE[0]}" | awk '{print $3}' | sort)"
  mapped=""
  for shard in "${SHARD_NAMES[@]}"; do
    ref="SHARD_${shard}[@]"
    mapped+="$(printf '%s\n' "${!ref}")"$'\n'
  done
  mapped="$(printf '%s' "$mapped" | sed '/^$/d' | sort)"
  dup="$(printf '%s\n' "$mapped" | uniq -d)"
  missing="$(comm -23 <(printf '%s\n' "$declared") <(printf '%s\n' "$mapped" | uniq))"
  extra="$(comm -13 <(printf '%s\n' "$declared") <(printf '%s\n' "$mapped" | uniq))"
  if [[ -n "$dup$missing$extra" ]]; then
    echo "[rust] shard map is inconsistent (every step must be in exactly one shard):" >&2
    [[ -z "$missing" ]] || echo "  in no shard (would never run in CI): $(echo $missing)" >&2
    [[ -z "$dup" ]] || echo "  in more than one shard: $(echo $dup)" >&2
    [[ -z "$extra" ]] || echo "  mapped but without an 'if step' block: $(echo $extra)" >&2
    exit 1
  fi
}
check_shard_map

SHARD="${CONTRACT_SHARD:-all}"
if [[ "$SHARD" != all ]]; then
  [[ " ${SHARD_NAMES[*]} " == *" $SHARD "* ]] \
    || { echo "[rust] unknown CONTRACT_SHARD '$SHARD' (known: all ${SHARD_NAMES[*]})" >&2; exit 1; }
fi
[[ "${CONTRACT_SHARD_CHECK:-}" != 1 ]] || { echo "[rust] shard map ok: ${#SHARD_NAMES[@]} shards, every step in exactly one"; exit 0; }

# step NAME: true when NAME belongs to the selected shard (always true for "all").
# A name in no shard aborts the run (even with "all"), so a block the guard missed never goes silent.
step() {
  local shard ref n known=""
  for shard in "${SHARD_NAMES[@]}"; do
    ref="SHARD_${shard}[@]"
    for n in "${!ref}"; do [[ "$n" == "$1" ]] && known="$shard"; done
  done
  [[ -n "$known" ]] || { echo "[rust] step '$1' is in no shard: add it to the SHARD_* map" >&2; exit 1; }
  [[ "$SHARD" == all || "$SHARD" == "$known" ]]
}
echo "[rust] shard: $SHARD"

PORT="${CONTRACT_PORT:-3918}"
LIMITS_PORT=$((PORT + 1)) # second server with the default login rate limits (auth_limits)
OLD_WEBHOOK_PORT=$((PORT + 2)) # the retired Arconte webhook: the arconte suites count calls to it
CHAT_STUB_PORT=$((PORT + 3)) # the chat_ingest_rust test process serves a stand-in n8n chat bot here
DISPATCH_PORT=$((PORT + 4)) # third server, started only around chat_dispatch_rust: the one with the dispatcher on
META_STUB_PORT=$((PORT + 5)) # the chat_dispatch_rust test process serves a stand-in for graph.facebook.com here
OPENROUTER_STUB_PORT=$((PORT + 6)) # each suite that needs a stand-in OpenRouter serves it here
SMTP_SINK_PORT=$((PORT + 7)) # the smtp_sink example (the mailer crate's SMTP simulator): all test mail ends here
RESTART_PORT=$((PORT + 8)) # chat_ingest_rust starts and stops a server of its own here (restart.rs)
HOST=127.0.0.1
# shellcheck source=lib-db.sh
source "$REPO_ROOT/scripts/contracts/lib-db.sh"
DB_NAME="contract_rust_$(date +%s)_$$"
LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/contract-rust.XXXXXX")"
SERVER_PID=""
LIMITS_PID=""
DISPATCH_PID=""
SINK_PID=""
# One JSON file per message the sink received; the suites read it by recipient (common/mailbox.rs).
export SMTP_SINK_DIR="$LOG_DIR/mail"

export PATH="$HOME/.cargo/bin:$PATH"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.1}"
export MISE_AUTO_INSTALL=0

# Short, so the tenant-cache expiry tests stay fast; the server and the tests read the same value.
TENANT_CACHE_TTL_MS=1000

JWT_SECRET="contract-secret-that-is-at-least-32-chars-long"
CORS_TEST_ORIGIN="https://landing.example.test" # the main server's CORS_ALLOWED_ORIGINS (cors_rust)
# n8n provider gate of the main server and of orders_n8n_rust (dev-only, T58): bearer + 32-byte hex HMAC key.
N8N_PROVIDER_TOKEN="n8n-provider-token-for-rust-tests-0123"
N8N_PROVIDER_HMAC_KEY="0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0"
# Master key of the channel credentials (T69, D53): obviously fake, dev-only (base64 of 32 bytes
# 0x00..0x1f); ONLY the main server gets it, the limits server stays without (the 503 case).
CHANNEL_SECRETS_KEY_FAKE="AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
# OpenRouter key of the main server (T65, D42): fake, >= 20 chars; the summary test expects it as the bearer.
OPENROUTER_KEY_FAKE="openrouter-key-for-rust-tests-0123"
# Platform global inbox of the email intake (the alias of each tenant is `intake+<slug>@...`): fake.
# The inbound webhook is signed with the N8N_PROVIDER_* gate above.
EMAIL_INBOUND_ADDRESS_FAKE="intake@mail.vantegrate.test"
# Key of the chat flow's webhook, sent by every server that calls the stand-in n8n: fake.
N8N_WEBHOOK_TOKEN="n8n-webhook-token-for-rust-tests-0123"
CONTRACT_USERNAME="admin@example.test"
CONTRACT_PASSWORD="Contract-Pass-1!"

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  # Each server runs in its own process group (setpgrp below): signal the whole group.
  for pid in "$SERVER_PID" "$LIMITS_PID" "$DISPATCH_PID" "$SINK_PID"; do
    [[ -n "$pid" ]] || continue
    kill -- "-$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -9 -- "-$pid" 2>/dev/null || true
  done
  drop_database "$DB_NAME" \
    && echo "[rust] dropped database $DB_NAME" || echo "[rust] WARNING: could not drop $DB_NAME" >&2
  if [[ $rc -ne 0 ]]; then echo "[rust] logs kept at $LOG_DIR" >&2; else rm -rf "$LOG_DIR"; fi
  exit $rc
}
trap cleanup EXIT INT TERM ALRM

# MIGRATOR_URL: DDL + seed (vantegrate_migrator). ADMIN_URL: superuser, ONLY for test-side admin
# queries that must see every tenant (a superuser skips RLS). APP_URL: server + RLS tests.
MIGRATOR_URL="postgres://$MIGRATOR_ROLE:$MIGRATOR_PASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"
ADMIN_URL="postgres://$PGUSER_NAME:$PGPASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"
APP_URL="postgres://$APP_ROLE:$APP_ROLE_PASSWORD@$PGHOST_NAME:$PGPORT_NAME/$DB_NAME"

ensure_postgres
echo "[rust] creating database $DB_NAME (owner $MIGRATOR_ROLE, hardened)"
create_hardened_database "$DB_NAME"

echo "[rust] building"
cd "$REPO_ROOT/backend"
cargo build --locked --quiet -p vantegrate-core-api
TARGET_DIR="${CARGO_TARGET_DIR:-$REPO_ROOT/backend/target}"
BIN="$TARGET_DIR/debug/vantegrate-core-api"

echo "[rust] migrating (as $MIGRATOR_ROLE)"
MIGRATION_DATABASE_URL="$MIGRATOR_URL" "$BIN" migrate

echo "[rust] seeding (as $MIGRATOR_ROLE)"
# Dev/test tenants (acme, globex) are declared in tenants/<slug>/tenant.toml (S14).
MIGRATION_DATABASE_URL="$MIGRATOR_URL" SEED_PASSWORD="$CONTRACT_PASSWORD" \
SEED_TENANTS_DIR="$REPO_ROOT/tenants" "$BIN" seed-dev

# Object storage (T37, D43; product media T45, D62): the compose MinIO (dev-only credentials of
# docker-compose.yml) and its bucket are ready BEFORE the servers start, because the main server
# stores product images in it. Only the main server gets the STORAGE_S3_* variables (the limits and
# dispatch servers stay without storage: product_media_rust uses the limits one for the 503 case).
STORAGE_S3_ENDPOINT="${STORAGE_S3_ENDPOINT:-http://127.0.0.1:9000}"
STORAGE_S3_BUCKET="${STORAGE_S3_BUCKET:-vantegrate-dev}"
STORAGE_S3_ACCESS_KEY_ID="${STORAGE_S3_ACCESS_KEY_ID:-${MINIO_ROOT_USER:-minio_dev_user}}"
STORAGE_S3_SECRET_ACCESS_KEY="${STORAGE_S3_SECRET_ACCESS_KEY:-${MINIO_ROOT_PASSWORD:-minio_dev_secret}}"
if ! curl -fsS --max-time 5 "$STORAGE_S3_ENDPOINT/minio/health/ready" >/dev/null 2>&1; then
  echo "[rust] starting the compose MinIO (docker compose up -d minio)"
  (cd "$REPO_ROOT" && kill_after 240 docker compose up -d --wait minio >/dev/null) \
    || { echo "[rust] could not start MinIO (is OrbStack running?)" >&2; exit 1; }
fi
# One-shot bucket creation (idempotent: --ignore-existing).
(cd "$REPO_ROOT" && kill_after 240 docker compose run --rm minio-init >/dev/null 2>&1) \
  || { echo "[rust] minio-init (bucket creation) failed" >&2; exit 1; }

# The SMTP sink (user-onboarding S3): the main and dispatch servers send their mail here (plain
# loopback connection, fake credentials); the limits server gets NO SMTP settings, which is the
# "mailer not configured" case. Nothing in this script can reach a real mail server.
echo "[rust] starting the SMTP sink on $HOST:$SMTP_SINK_PORT"
mkdir -p "$SMTP_SINK_DIR"
cargo build --locked --quiet -p vantegrate-integration-tests --example smtp_sink
perl -e 'setpgrp(0, 0); exec @ARGV' "$TARGET_DIR/debug/examples/smtp_sink" \
  --port "$SMTP_SINK_PORT" --dir "$SMTP_SINK_DIR" >"$LOG_DIR/smtp_sink.log" 2>&1 &
SINK_PID=$!
disown "$SINK_PID"
for _ in $(seq 1 40); do
  kill -0 "$SINK_PID" 2>/dev/null || { echo "[rust] smtp_sink exited early:" >&2; cat "$LOG_DIR/smtp_sink.log" >&2; exit 1; }
  grep -q listening "$LOG_DIR/smtp_sink.log" 2>/dev/null && break
  sleep 0.25
done
# TLS of the IMAP stand-in (email_imap_rust): a throwaway CA and a server certificate for
# 127.0.0.1/localhost, made here per run in the scratch directory (never committed). The main server
# trusts the CA through EMAIL_IMAP_CA_FILE (an extra trust anchor; TLS stays mandatory); the test
# process serves the stand-in with the server certificate from IMAP_TEST_TLS_DIR. Only the main
# server gets EMAIL_IMAP_ALLOW_PRIVATE_HOSTS=true (tests/dev only: the stand-in is on loopback); the
# limits server keeps the default (internal hosts refused: the SSRF cases of email_imap_rust).
IMAP_TLS_DIR="$LOG_DIR/imap-tls"
mkdir -p "$IMAP_TLS_DIR"
cat >"$IMAP_TLS_DIR/ca.cnf" <<'CNF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Vantegrate contract tests CA
[ext]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign
CNF
cat >"$IMAP_TLS_DIR/server.cnf" <<'CNF'
subjectAltName = DNS:localhost,IP:127.0.0.1
basicConstraints = CA:FALSE
keyUsage = digitalSignature
extendedKeyUsage = serverAuth
CNF
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 \
  -keyout "$IMAP_TLS_DIR/ca-priv.pem" -out "$IMAP_TLS_DIR/ca.pem" -config "$IMAP_TLS_DIR/ca.cnf" 2>/dev/null
openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=localhost" \
  -keyout "$IMAP_TLS_DIR/server-priv.pem" -out "$IMAP_TLS_DIR/server.csr" 2>/dev/null
openssl x509 -req -in "$IMAP_TLS_DIR/server.csr" -CA "$IMAP_TLS_DIR/ca.pem" -CAkey "$IMAP_TLS_DIR/ca-priv.pem" \
  -CAcreateserial -out "$IMAP_TLS_DIR/server.pem" -days 30 -extfile "$IMAP_TLS_DIR/server.cnf" 2>/dev/null
export IMAP_TEST_TLS_DIR="$IMAP_TLS_DIR"

SMTP_SERVER_ENV=(SMTP_HOST="$HOST" SMTP_PORT="$SMTP_SINK_PORT" SMTP_SECURITY=none
  SMTP_USERNAME=sink-user SMTP_PASSWORD=sink-password-for-tests-only
  SMTP_FROM="Vantegrate <noreply@vantegrate.test>")

# Starts a server in its own process group; sets STARTED_PID. Extra "VAR=value" arguments are the
# server's environment on top of the common one.
start_server() {
  local name="$1" port="$2" log="$LOG_DIR/$1.log"; shift 2
  echo "[rust] starting $name server on $HOST:$port as $APP_ROLE"
  # OpenRouter is set ONLY for the main server (never inherited from the caller's shell): the limits
  # server stays without it, which arconte_rust uses for 503 UPSTREAM_NOT_CONFIGURED.
  env -u N8N_ARCONTE_WEBHOOK_URL -u N8N_ARCONTE_TIMEOUT_MS -u N8N_PROVIDER_TOKEN -u N8N_PROVIDER_HMAC_KEY \
    -u CHAT_OPENROUTER_URL -u CHAT_OPENROUTER_KEY -u CHAT_OPENROUTER_MODEL -u CHAT_OPENROUTER_TIMEOUT_MS \
    -u COMPARATOR_OPENROUTER_URL -u COMPARATOR_OPENROUTER_KEY -u COMPARATOR_OPENROUTER_MODEL -u COMPARATOR_TIMEOUT_MS \
    -u CHANNEL_SECRETS_KEY -u CHANNEL_SECRETS_KEY_ID -u CHANNEL_SECRETS_PREVIOUS_KEYS \
    -u N8N_WEBHOOK_URL -u N8N_WEBHOOK_TOKEN -u N8N_TIMEOUT_MS -u CHAT_BATCH_WINDOW_MS \
    -u STORAGE_S3_ENDPOINT -u STORAGE_S3_BUCKET -u STORAGE_S3_ACCESS_KEY_ID -u STORAGE_S3_SECRET_ACCESS_KEY \
    -u STORAGE_S3_REGION -u STORAGE_S3_PATH_STYLE -u STORAGE_TIMEOUT_MS -u STORAGE_MAX_OBJECT_BYTES \
    -u META_GRAPH_BASE_URL -u META_TIMEOUT_MS -u CHAT_DISPATCH_ENABLED -u CHAT_DISPATCH_POLL_MS \
    -u CHAT_DISPATCH_BACKOFF_BASE_MS -u WEB_CHAT_RATE_WINDOW_SECS -u WEB_CHAT_SEND_IP_MAX \
    -u WEB_CHAT_SEND_SESSION_MAX -u WEB_CHAT_READ_IP_MAX -u WEB_CHAT_READ_SESSION_MAX \
    -u CORS_ALLOWED_ORIGINS -u EMAIL_INBOUND_ADDRESS -u EMAIL_IMAP_ENABLED -u EMAIL_IMAP_CA_FILE -u EMAIL_IMAP_ALLOW_PRIVATE_HOSTS \
    -u SMTP_HOST -u SMTP_PORT -u SMTP_SECURITY -u SMTP_USERNAME -u SMTP_PASSWORD -u SMTP_FROM \
    -u SMTP_TIMEOUT_MS -u PUBLIC_WEB_URL_TEMPLATE -u PASSWORD_FORGOT_IP_MAX_REQUESTS \
    -u PASSWORD_FORGOT_IP_WINDOW_SECS -u PASSWORD_FORGOT_EMAIL_MAX_REQUESTS \
    -u PASSWORD_FORGOT_EMAIL_WINDOW_SECS \
    DATABASE_URL="$APP_URL" BIND_ADDR="$HOST:$port" BASE_DOMAIN=localhost LOG_FILTER=info \
    JWT_SECRET="$JWT_SECRET" DATABASE_POOL_MAX=4 \
    TENANT_CACHE_TTL_MS="$TENANT_CACHE_TTL_MS" SHUTDOWN_DRAIN_SECS=5 "$@" \
    perl -e 'setpgrp(0, 0); exec @ARGV' "$BIN" serve >"$log" 2>&1 &
  STARTED_PID=$!
  # Register the PID before the readiness wait so the cleanup trap kills a server that never
  # became ready (a failed run once left servers listening and poisoned the next run).
  case "$name" in
    main) SERVER_PID=$STARTED_PID ;;
    dispatch) DISPATCH_PID=$STARTED_PID ;;
    *) LIMITS_PID=$STARTED_PID ;;
  esac
  disown "$STARTED_PID" # no job-control "Terminated" noise at cleanup; we kill the group ourselves
  local ready=0
  for _ in $(seq 1 60); do
    if ! kill -0 "$STARTED_PID" 2>/dev/null; then echo "[rust] $name server exited early:" >&2; cat "$log" >&2; exit 1; fi
    if curl -fsS --max-time 5 "http://$HOST:$port/readyz" >/dev/null 2>&1; then ready=1; break; fi
    sleep 0.5
  done
  [[ $ready -eq 1 ]] || { echo "[rust] $name server not ready in 30s" >&2; cat "$log" >&2; exit 1; }
}

# Main server: the contract and auth suites log in dozens of times from one address, so the
# login limits are effectively off; the contract user is the fixture admin (`setup:manage`, D16).
# N8N_ARCONTE_*: the retired Arconte webhook, left configured as in production: the server must
# ignore it (the arconte suites listen on that port and count the calls). N8N_PROVIDER_*: the provider gate of orders_n8n_rust (token >= 16
# bytes, hex HMAC key; fixed dev-only values, the tests sign with the same ones).
# REFRESH_RATE_IP_MAX_ATTEMPTS: every suite refreshes from 127.0.0.1 and shares one per-minute budget
# (30 by default); the refresh limit itself is tested on the limits server (auth_limits).
start_server main "$PORT" LOGIN_RATE_IP_MAX_ATTEMPTS=1000000 LOGIN_RATE_EMAIL_MAX_FAILURES=1000000 \
  REFRESH_RATE_IP_MAX_ATTEMPTS=1000000 \
  N8N_ARCONTE_WEBHOOK_URL="http://$HOST:$OLD_WEBHOOK_PORT/webhook/arconte" N8N_ARCONTE_TIMEOUT_MS=1500 \
  N8N_PROVIDER_TOKEN="$N8N_PROVIDER_TOKEN" N8N_PROVIDER_HMAC_KEY="$N8N_PROVIDER_HMAC_KEY" \
  CORS_ALLOWED_ORIGINS="$CORS_TEST_ORIGIN" EMAIL_INBOUND_ADDRESS="$EMAIL_INBOUND_ADDRESS_FAKE" \
  EMAIL_IMAP_CA_FILE="$IMAP_TLS_DIR/ca.pem" EMAIL_IMAP_ALLOW_PRIVATE_HOSTS=true \
  CHANNEL_SECRETS_KEY="$CHANNEL_SECRETS_KEY_FAKE" "${SMTP_SERVER_ENV[@]}" \
  CHAT_OPENROUTER_URL="http://$HOST:$OPENROUTER_STUB_PORT" CHAT_OPENROUTER_KEY="$OPENROUTER_KEY_FAKE" \
  CHAT_OPENROUTER_MODEL="stub/summary-model" CHAT_OPENROUTER_TIMEOUT_MS=2000 \
  N8N_WEBHOOK_URL="http://$HOST:$CHAT_STUB_PORT/webhook/chat" N8N_WEBHOOK_TOKEN="$N8N_WEBHOOK_TOKEN" CHAT_BATCH_WINDOW_MS=2000 \
  META_GRAPH_BASE_URL="http://$HOST:$META_STUB_PORT/v25.0" CHAT_DISPATCH_ENABLED=false \
  WEB_CHAT_SEND_IP_MAX=1000000 WEB_CHAT_SEND_SESSION_MAX=1000000 \
  WEB_CHAT_READ_IP_MAX=1000000 WEB_CHAT_READ_SESSION_MAX=1000000 \
  STORAGE_S3_ENDPOINT="$STORAGE_S3_ENDPOINT" STORAGE_S3_BUCKET="$STORAGE_S3_BUCKET" \
  STORAGE_S3_ACCESS_KEY_ID="$STORAGE_S3_ACCESS_KEY_ID" STORAGE_S3_SECRET_ACCESS_KEY="$STORAGE_S3_SECRET_ACCESS_KEY" \
  STORAGE_S3_PATH_STYLE=true
SERVER_PID=$STARTED_PID
SERVER_LOG="$LOG_DIR/main.log"
# Second server: the default S18 limits, this machine as a trusted proxy (the tests pick their
# client IP through X-Forwarded-For); its register test uses the non-admin fixture user.
# It shares the database, so its job runner also claims `chat.bot` jobs: it gets the same stand-in n8n
# as the main server (without it every job it stole failed "n8n is not configured" and burned its
# retry backoff, so the main server's bot reply arrived late or never: flaky chat_ingest_rust). It
# stays without the Arconte webhook (that is the 503 case) and without the chat batch window (only
# the enqueuing server reads it). Tiny public web-chat budgets (T64, D59; 60 s window) are what
# chat_web_rust's limits tests count against: they hard-code these numbers.
# EMAIL_IMAP_ENABLED=false: the limits and dispatch servers share the database but neither have the
# IMAP stand-in's CA nor read mailboxes, so they must not claim the `email-imap` jobs (email_imap_rust).
start_server limits "$LIMITS_PORT" TRUSTED_PROXIES=127.0.0.1 EMAIL_IMAP_ENABLED=false \
  N8N_WEBHOOK_URL="http://$HOST:$CHAT_STUB_PORT/webhook/chat" N8N_WEBHOOK_TOKEN="$N8N_WEBHOOK_TOKEN" \
  META_GRAPH_BASE_URL="http://$HOST:$META_STUB_PORT/v25.0" CHAT_DISPATCH_ENABLED=false \
  WEB_CHAT_SEND_IP_MAX=6 WEB_CHAT_SEND_SESSION_MAX=3 WEB_CHAT_READ_IP_MAX=5 WEB_CHAT_READ_SESSION_MAX=3
LIMITS_PID=$STARTED_PID

if step rls_isolation; then
echo "[rust] rls_isolation (as $APP_ROLE)"
RLS_DATABASE_URL="$APP_URL" RLS_MIGRATOR_DATABASE_URL="$MIGRATOR_URL" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test rls_isolation -- --ignored
fi

if step rbac_engine; then
echo "[rust] rbac_engine (effective capabilities, role closure, grant CHECKs; app role + migrator)"
RLS_DATABASE_URL="$APP_URL" RLS_MIGRATOR_DATABASE_URL="$MIGRATOR_URL" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test rbac_engine -- --ignored
fi

if step job_queue; then
echo "[rust] job_queue (Postgres job queue: debounce, SKIP LOCKED claim, lease recovery, retry/dead, runner, shutdown drain; app role)"
RLS_DATABASE_URL="$APP_URL" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test job_queue -- --ignored
fi

if step tenant_resolution; then
echo "[rust] tenant_resolution (host parsing, absolute-form, tenant cache TTL)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
TENANCY_CACHE_TTL_MS="$TENANT_CACHE_TTL_MS" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test tenant_resolution -- --ignored
fi

if step http_hardening; then
echo "[rust] http_hardening (malformed HTTP, 413 incl. streamed login body, 431)"
TENANCY_BASE_URL="http://$HOST:$PORT" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test http_hardening -- --ignored
fi

# The whole shared contract suite (the same tests run against the TS baseline). The adapter
# sends `Host: $CONTRACT_TENANT_HOST` because the server is reached by IP (D5).
if step api_contracts; then
echo "[rust] contract suite (target=rust)"
CONTRACT_TARGET=rust CONTRACT_BASE_URL="http://$HOST:$PORT" CONTRACT_TENANT_HOST=acme.localhost \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test api_contracts -- --ignored
fi

if step auth_rust; then
echo "[rust] auth_rust (tenant isolation, JWT claims, refresh family revocation, logout-all, register, /me RBAC)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" JWT_SECRET="$JWT_SECRET" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test auth_rust -- --ignored
fi

if step onboarding_rust; then
echo "[rust] onboarding_rust (user onboarding: invitation email with a working link and only a hash stored, single use / expiry / wrong tenant / password policy, forgot uniform for known and unknown emails and budgeted per IP and email, admin password-link and its gate, duplicate 409 with nothing stored, register replaced by the invitation, mailer not configured 503 on the limits server)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test onboarding_rust -- --ignored
fi

if step roles_rust; then
echo "[rust] roles_rust (role create/rename/delete, setup:manage gate, tenant isolation, closure, dropped routes)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test roles_rust -- --ignored
fi

if step permission_sets_rust; then
echo "[rust] permission_sets_rust (grant storage/validation, setup:manage gate, tenant isolation, /me reflection, delete effects)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test permission_sets_rust -- --ignored
fi

if step users_admin_rust; then
echo "[rust] users_admin_rust (deactivate/reactivate and close sessions of another person: setup:manage gate, tenant isolation, self and last-administrator guards, immediate access-token invalidation, logout-all and password reset, audit rows; email change: both mailboxes told, confirmation by the new address, one-use expiring links, 409 for a taken address, 503 without mail)"
# Serial and alarm 300: ~17 tests of a few seconds each (every one logs in a handful of users and builds its own tenant).
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test users_admin_rust -- --ignored --test-threads=1 --skip account::
fi

# account:: runs apart (lesson 7): its own partition and alarm inside the users_admin_rust binary.
if step account_rust; then
echo "[rust] account_rust (own account: open sessions with device and address, closing one or the others with immediate effect, every way of ending a session, last sign-in for administrators, 90-day purge job, own email change: password, pending, resend, cancel, expiry, limits, views and temporary passwords refused)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" JWT_SECRET="$JWT_SECRET" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test users_admin_rust -- --ignored --test-threads=1 account::
fi

if step login_as_rust; then
echo "[rust] login_as_rust (Ver como: tool.login-as grant, start refused for administrators/self/other tenant/inactive/no grant, the token acts as the person with actingAs in /me and no refresh token, writes record the administrator in the audits, renew while open, exit, closing sessions / deactivation / losing the grant ends it, temporary password usable, credential routes refused in the view, forged act/las refused)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" JWT_SECRET="$JWT_SECRET" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test login_as_rust -- --ignored --test-threads=1
fi

if step groups_rust; then
echo "[rust] groups_rust (group CRUD/membership, setup:manage gate, tenant isolation, /me reflection, expiration, last-admin guard)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test groups_rust -- --ignored
fi

if step muting_rust; then
echo "[rust] muting_rust (muting sets: one per group, setup:manage gate, tenant isolation, group-scoped /me effects, last-admin guard)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test muting_rust -- --ignored
fi

if step custom_objects_rust; then
echo "[rust] custom_objects_rust (object/field definitions: setup:manage gate, tenant isolation, system objects, validation, audit)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test custom_objects_rust -- --ignored
fi

if step records_rust; then
echo "[rust] records_rust (records: capability per action, visibility (OWD, hierarchy, shares, rules), tenant isolation, value rules, unique/lookup races, audit, Order)"
# 600 s: CI runners took ~295 s and hit a 300 s alarm (AGENTS.md lesson 7).
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test records_rust -- --ignored
fi

if step navigation_admin_rust; then
echo "[rust] navigation_admin_rust (navigation admin API: setup:manage gate, grants, immutable slugs, disable/enable, reorder, setup audit trail)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test navigation_admin_rust -- --ignored --test-threads=1
fi

if step settings_rust; then
echo "[rust] settings_rust (tenant default currency: setup:manage gate, validation, audit row, Product default, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test settings_rust -- --ignored --test-threads=1
fi

if step integrations_rust; then
echo "[rust] integrations_rust (channel integrations: setup:manage gate, lines, write-only credentials, ciphertext at rest, audit without values, global provider-line uniqueness, resolve_channel_line, 503 without a master key)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test integrations_rust -- --ignored --test-threads=1
fi

if step modules_rust; then
echo "[rust] modules_rust (module licences: /me modules, navigation hides unlicensed apps and tabs, admin licensed flag and 422, seed)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test modules_rust -- --ignored --test-threads=1
fi

if step chat_console_rust; then
echo "[rust] chat_console_rust (chat console: licence then tool per route, list/view filters, counts, take/return control + assignment, operator send + outbox, rating, folder, assign, read marker, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test chat_console_rust -- --ignored --test-threads=1
fi

if step chat_folders_rust; then
echo "[rust] chat_folders_rust (chat folder admin: licence then setup:manage per route, folders and rules CRUD, matcher validation, archived folder 409, audit rows, no-op PATCH, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test chat_folders_rust -- --ignored --test-threads=1
fi

if step chat_ingest_rust; then
echo "[rust] chat_ingest_rust (Meta webhook: verify token, X-Hub-Signature-256, waId normalization, idempotent wamid, line ownership, HITL routing, debounced bot call with a stand-in n8n, bot reply + outbox row, needs-human, statuses, n8n tool routes)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" CHAT_STUB_ADDR="$HOST:$CHAT_STUB_PORT" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" SERVER_LOG="$SERVER_LOG" \
JWT_SECRET="$JWT_SECRET" N8N_WEBHOOK_TOKEN="$N8N_WEBHOOK_TOKEN" \
SERVER_BIN="$BIN" APP_DATABASE_URL="$APP_URL" RESTART_ADDR="$HOST:$RESTART_PORT" \
OPENROUTER_KEY="$OPENROUTER_KEY_FAKE" CHAT_STUB_URL="http://$HOST:$CHAT_STUB_PORT/webhook/chat" \
N8N_PROVIDER_TOKEN="$N8N_PROVIDER_TOKEN" N8N_PROVIDER_HMAC_KEY="$N8N_PROVIDER_HMAC_KEY" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 900; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test chat_ingest_rust -- --ignored --test-threads=1
fi

if step chat_summary_rust; then
echo "[rust] chat_summary_rust (AI summary: auth, licence then read tool, 404 for unknown/malformed/foreign ids, prompt and configured model sent to a stand-in OpenRouter, visible messages only in order, 100-message bound, empty conversation, nothing stored, 502/504 without upstream text, 503 on the limits server without OpenRouter)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test chat_summary_rust -- --ignored --test-threads=1
fi

if step vantios_base; then
echo "[rust] vantios_rust (VantiOS chat turn: tool then text streamed in order and incrementally, trace + usage ledger with integer cost, replay by Last-Event-ID, tools filtered by the caller's permissions, FLS before the model, refused invented tools, budget pause 429 / degrade to the light model / disabled 403, cancellation keeps the partial answer, provider 429 as a retryable RUN_ERROR, not_configured on the limits server)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 \
    --skip writes:: --skip orders:: --skip stats:: --skip knowledge:: --skip permissions:: --skip attachments:: --skip voice:: --skip setup:: --skip conversations::
fi
# vantios_rust is split by module (lesson 7: the whole suite took ~212 s locally, 70% of its alarm,
# and went past 300 s on the CI runner); every part keeps its own 300 s alarm.
# writes:: alone then took ~231 s on CI (77%) and once went past 300 s, so it is split again:
# the confirmation tests run apart, and every other writes:: test (including new ones) runs first.
VANTIOS_WRITES_CONFIRM=(writes::the_owner_confirms writes::an_action_grant_revoked writes::a_capability_revoked writes::a_record_that_changed writes::an_export_card)
VANTIOS_WRITES_SKIP=()
for t in "${VANTIOS_WRITES_CONFIRM[@]}"; do VANTIOS_WRITES_SKIP+=(--skip "$t"); done
if step vantios_writes; then
echo "[rust] vantios_rust writes (actions offered and proposed only with the grant and the screen capability)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 writes:: "${VANTIOS_WRITES_SKIP[@]}"
fi
if step vantios_writes_confirm; then
echo "[rust] vantios_rust writes confirm (confirmed once and audited, revoked grant or capability, stale-state 409, export card)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 "${VANTIOS_WRITES_CONFIRM[@]}"
fi
if step vantios_orders_stats; then
echo "[rust] vantios_rust orders + stats (order actions, statistics tools)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 orders:: stats::
fi
# setup:: and conversations:: run apart (lesson 7): the first part reached 181 s (60%) with voice.
if step vantios_setup_conversations; then
echo "[rust] vantios_rust setup + conversations (Setup > VantiOS pages, profile drafts and publish, conversation diagnosis lists)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 setup:: conversations::
fi
# permissions:: runs apart (lesson 7): the first part reached 169 s (56%) once the read grants landed.
if step vantios_permissions; then
echo "[rust] vantios_rust permissions (tools offered per grant and screen capability, per-app read grants)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 permissions::
fi
# knowledge:: runs apart (lesson 7) so the first part keeps its margin under the alarm.
if step vantios_knowledge; then
echo "[rust] vantios_rust knowledge (kb.search: global and own-tenant chunks, Spanish stemming, OR fallback, never another tenant; vector stage: pgvector hybrid search by meaning, text-only fallback when the embedding call fails, ledger row per query embedding, migrate embeds once and never fails for it)"
# VANTIOS_MIGRATE_BIN / VANTIOS_MIGRATION_DATABASE_URL: the vectors test runs the real `migrate` as the owner.
VANTIOS_MIGRATE_BIN="$BIN" VANTIOS_MIGRATION_DATABASE_URL="$MIGRATOR_URL" \
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 knowledge::
fi
# attachments:: runs apart (lesson 7): its own partition and its own 300 s alarm, so the first part
# keeps its margin. It needs the main server's object storage (MinIO) and the OpenRouter stand-in.
if step vantios_attachments; then
echo "[rust] vantios_rust attachments (grant + setting, size and magic-byte validation, storage under the tenant, owner-only fetch, images/PDF/text reach the model, model without vision refused, one message per file, five per message)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 attachments::
fi
# voice:: runs apart as well (lesson 7): its own partition and 300 s alarm. It needs the stand-in
# OpenRouter for `/api/v1/audio/transcriptions` and the main server's object storage (to prove no
# audio is ever stored there).
if step vantios_voice; then
echo "[rust] vantios_rust voice (grant + setting, duration/size bounds, magic-byte validation, one transcription then the audio is discarded, ledger row, budget pause, provider failures leave nothing, the model receives text only, voice-note mark)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test vantios_rust -- --ignored --test-threads=1 voice::
fi

if step assistant_runtime_rust; then
echo "[rust] assistant_runtime_rust (assistant runtime: licence then setup:manage, draft lifecycle + generated template + validation, preview, publish replaces the previous published row, archive, duplicate, personality, chat-test against a stand-in OpenRouter with the draft prompt, chat-test-real against a stand-in n8n with the published prompt, n8n published read behind the provider gate, audit rows, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" CHAT_STUB_ADDR="$HOST:$CHAT_STUB_PORT" \
N8N_PROVIDER_TOKEN="$N8N_PROVIDER_TOKEN" N8N_PROVIDER_HMAC_KEY="$N8N_PROVIDER_HMAC_KEY" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 900; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test assistant_runtime_rust -- --ignored --test-threads=1
fi

if step chat_web_rust; then
echo "[rust] chat_web_rust (public web chat: POST /api/chat/send 202 at once + Idempotency-Key + HITL + licence + validation, GET /api/chat/messages cursor polling, unknown session empty, no leak of system lines/other channels/other tenants, per-IP and per-session 429 with Retry-After on the limits server)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" CHAT_STUB_ADDR="$HOST:$CHAT_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 900; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test chat_web_rust -- --ignored --test-threads=1
fi

# The outbound dispatcher (T66, D56) is OFF on the main and limits servers: chat_console_rust,
# chat_ingest_rust and rls_isolation assert `pending` outbox rows, which a running dispatcher would
# deliver within a second. chat_dispatch_rust gets a dedicated server with it ON, started here and
# stopped right after. Like every instance of a deployment it needs the SAME N8N and Meta
# configuration as the others (a bot job or a delivery picked up by an unconfigured instance fails
# with "not configured" and burns a retry: the lesson of the limits server, L154) and the master
# key; a 500 ms retry backoff keeps the retry test fast.
if step chat_dispatch_rust; then
echo "[rust] chat_dispatch_rust (outbound dispatcher: operator and bot replies to a stand-in Meta with the tenant's token, Web without a call, 131047 dead with no resend, 500 then retried, missing line/token failed with a clear error, bubbles, receipts delivered/read, retry route, tenant isolation)"
start_server dispatch "$DISPATCH_PORT" LOGIN_RATE_IP_MAX_ATTEMPTS=1000000 LOGIN_RATE_EMAIL_MAX_FAILURES=1000000 \
  CHANNEL_SECRETS_KEY="$CHANNEL_SECRETS_KEY_FAKE" "${SMTP_SERVER_ENV[@]}" \
  N8N_WEBHOOK_URL="http://$HOST:$CHAT_STUB_PORT/webhook/chat" N8N_WEBHOOK_TOKEN="$N8N_WEBHOOK_TOKEN" CHAT_BATCH_WINDOW_MS=1000 \
  META_GRAPH_BASE_URL="http://$HOST:$META_STUB_PORT/v25.0" CHAT_DISPATCH_ENABLED=true EMAIL_IMAP_ENABLED=false \
  CHAT_DISPATCH_POLL_MS=250 CHAT_DISPATCH_BACKOFF_BASE_MS=500 \
  WEB_CHAT_SEND_IP_MAX=1000000 WEB_CHAT_SEND_SESSION_MAX=1000000 \
  WEB_CHAT_READ_IP_MAX=1000000 WEB_CHAT_READ_SESSION_MAX=1000000
TENANCY_BASE_URL="http://$HOST:$DISPATCH_PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CHAT_STUB_ADDR="$HOST:$CHAT_STUB_PORT" META_STUB_ADDR="$HOST:$META_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 900; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test chat_dispatch_rust -- --ignored --test-threads=1
kill -- "-$DISPATCH_PID" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$DISPATCH_PID" 2>/dev/null || break; sleep 0.5; done
kill -9 -- "-$DISPATCH_PID" 2>/dev/null || true
DISPATCH_PID=""

fi
if step arconte_rust; then
echo "[rust] arconte_rust (Arconte: licence then app grant, fan-out to a stand-in OpenRouter, per-model failures and timeout, 503 without OpenRouter, 16 MiB body, history, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" OLD_WEBHOOK_ADDR="$HOST:$OLD_WEBHOOK_PORT" \
ARCONTE_UNCONFIGURED_BASE_URL="http://$HOST:$LIMITS_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test arconte_rust -- --ignored --test-threads=1
fi

if step arconte_documents_rust; then
echo "[rust] arconte_documents_rust (Arconte documents + settings: capabilities, tenant isolation, numbering, status rules, edits, list filters and counts, export formats, soft delete)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test arconte_documents_rust -- --ignored --test-threads=1
fi

if step arconte_intake_rust; then
echo "[rust] arconte_intake_rust (Arconte upload intake + reading job: per-file limits, capability, tenant isolation, direct reading with each company's key, failures, reprocess, control re-reading; the Laboratory's tests and cases of documents)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" OLD_WEBHOOK_ADDR="$HOST:$OLD_WEBHOOK_PORT" SERVER_LOG="$SERVER_LOG" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 900; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test arconte_intake_rust -- --ignored --test-threads=1
fi

if step lab_tests_rust; then
echo "[rust] lab_tests_rust (Laboratory tests: three readings by each version, confirmations, maximum, stop, a slice that died, the test's own copy, one at a time, isolation)"
# Only the main server has OpenRouter and object storage, so only it runs the lab.tests queue.
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 900; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test lab_tests_rust -- --ignored --test-threads=1
fi

if step arconte_console_rust; then
echo "[rust] arconte_console_rust (Arconte console: WhatsApp document intake with a stand-in Meta media download, linked document, reading, automatic reply in the outbox, chat console in Arconte mode: scope=arconte filters/views/counts/pagination, Arconte-only tenant acting only on conversations with documents, Sellium-only unchanged, gates, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" META_STUB_ADDR="$HOST:$META_STUB_PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test arconte_console_rust -- --ignored --test-threads=1
fi

if step email_intake_rust; then
echo "[rust] email_intake_rust (email intake: Setup mailbox + grant, signed n8n webhook, own address and alias of the global inbox, EmailIntake off by default, idempotent per message-id, discarded attachments, per-tenant limits under platform ceilings, tenant isolation, reading with the stand-in OpenRouter)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
N8N_PROVIDER_TOKEN="$N8N_PROVIDER_TOKEN" N8N_PROVIDER_HMAC_KEY="$N8N_PROVIDER_HMAC_KEY" \
EMAIL_INBOUND_ADDRESS="$EMAIL_INBOUND_ADDRESS_FAKE" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test email_intake_rust -- --ignored --test-threads=1
fi

if step email_imap_rust; then
echo "[rust] email_imap_rust (direct IMAP reading: stand-in IMAP server over TLS, new mail ingested, UIDs not re-read, mailbox never modified (read-only commands only), UIDVALIDITY reset, failing delivery keeps the cursor, credential never exposed, grant, tenant isolation, scheduled poll)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" \
OPENROUTER_STUB_ADDR="$HOST:$OPENROUTER_STUB_PORT" \
EMAIL_INBOUND_ADDRESS="$EMAIL_INBOUND_ADDRESS_FAKE" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test email_imap_rust -- --ignored --test-threads=1
fi

if step orders_rust; then
echo "[rust] orders_rust (Order records + actions: lines, numbering, state machine, stock ledger, OWD/capabilities, concurrent confirms, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test orders_rust -- --ignored
fi

if step sellium_panel_rust; then
echo "[rust] sellium_panel_rust (Sellium Panel summary: licence, per-section capabilities, record visibility, counts that move with the data, product minimum stock, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test sellium_panel_rust -- --ignored --test-threads=1
fi

if step sellium_excel_rust; then
echo "[rust] sellium_excel_rust (Sellium and Excel: export of every listed record with its filters and field permissions, import of products and customers reviewed before saving, all or nothing, idempotent, undo)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test sellium_excel_rust -- --ignored --test-threads=1
fi

if step summary_figures_rust; then
echo "[rust] summary_figures_rust (Setup summaries: chats of the month by day and channel, first answer, time to close, closed without a person, VantiOS conversations by day and cost per conversation, each permission and licence, plans read through indexes)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test summary_figures_rust -- --ignored --test-threads=1
fi

if step agent_lab_rust; then
echo "[rust] agent_lab_rust (Laboratory: its own grant, agents of the contracted modules, the model in use per tenant, the gates of the cases)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 120; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test agent_lab_rust -- --ignored --test-threads=1
fi

if step ai_usage_rust; then
echo "[rust] ai_usage_rust (AI spend and monthly caps: licences and grants, scopes, null cap is not 0, rejected bodies change nothing, audit once, company and apps add up with unknown costs, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test ai_usage_rust -- --ignored --test-threads=1
fi

if step orders_n8n_rust; then
echo "[rust] orders_n8n_rust (n8n order routes: provider gate 401, HMAC, agent header, draft owned by the agent user, preview read-only, licence, tenant isolation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
N8N_PROVIDER_TOKEN="$N8N_PROVIDER_TOKEN" N8N_PROVIDER_HMAC_KEY="$N8N_PROVIDER_HMAC_KEY" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test orders_n8n_rust -- --ignored --test-threads=1
fi

if step catalog_rust; then
echo "[rust] catalog_rust (legacy /api/products, /api/products/{slug}, /api/categories public + /api/customers/from-agent: front shapes, hidden products, tenant from Host, provider gate, upsert, validation)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
N8N_PROVIDER_TOKEN="$N8N_PROVIDER_TOKEN" N8N_PROVIDER_HMAC_KEY="$N8N_PROVIDER_HMAC_KEY" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test catalog_rust -- --ignored --test-threads=1
fi

if step cors_rust; then
echo "[rust] cors_rust (CORS only on the public catalog + web chat routes: allowed origin reflected with Vary, preflight 204, other origin none, authenticated routes never, no credentials)"
TENANCY_BASE_URL="http://$HOST:$PORT" CORS_TEST_ORIGIN="$CORS_TEST_ORIGIN" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test cors_rust -- --ignored --test-threads=1
fi

if step product_media_rust; then
echo "[rust] product_media_rust (product images on MinIO: upload/list/serve/delete at the TS legacy paths, content type from the bytes, 5 MiB limit, nothing left behind by a refusal or a failed database write, licence then capability then visibility, tenant isolation, public catalog media with presigned URLs, 503 on the limits server without storage)"
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" \
STORAGE_S3_ENDPOINT="$STORAGE_S3_ENDPOINT" STORAGE_S3_BUCKET="$STORAGE_S3_BUCKET" \
STORAGE_S3_ACCESS_KEY_ID="$STORAGE_S3_ACCESS_KEY_ID" STORAGE_S3_SECRET_ACCESS_KEY="$STORAGE_S3_SECRET_ACCESS_KEY" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 900; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test product_media_rust -- --ignored --test-threads=1
fi

if step auth_limits; then
echo "[rust] auth_limits (login rate limits, trusted proxy, register without setup:manage)"
# Serial: the tests share the contract account's in-memory login budget and get 429 when they overlap (AGENTS.md lesson 6).
LIMITS_BASE_URL="http://$HOST:$LIMITS_PORT" TENANCY_BASE_URL="http://$HOST:$PORT" \
CONTRACT_USERNAME="$CONTRACT_USERNAME" CONTRACT_PASSWORD="$CONTRACT_PASSWORD" \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test auth_limits -- --ignored --test-threads=1
fi

if step object_storage; then
echo "[rust] object_storage (S3-compatible: put/get, limits, content types, delete, presigned URLs, tenant-scoped keys; compose MinIO)"
STORAGE_TESTS_REQUIRED=1 STORAGE_S3_ENDPOINT="$STORAGE_S3_ENDPOINT" STORAGE_S3_BUCKET="$STORAGE_S3_BUCKET" \
STORAGE_S3_ACCESS_KEY_ID="$STORAGE_S3_ACCESS_KEY_ID" STORAGE_S3_SECRET_ACCESS_KEY="$STORAGE_S3_SECRET_ACCESS_KEY" \
STORAGE_S3_PATH_STYLE=true \
  perl -e 'alarm 300; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test object_storage -- --ignored
fi

if step provision_rust; then
echo "[rust] provision_rust (provision command: tenant + roles + sets + licences + navigation + new users invited by e-mail (one mail each, link redeemable, no password anywhere), idempotent re-run without output or mail, failed send reported and re-invited by the next run, missing SMTP / link settings refused with nothing written, dev_fixture / CHANGE-ME / invalid files refused with nothing written, existing users untouched)"
PROVISION_BIN="$BIN" PROVISION_MIGRATION_DATABASE_URL="$MIGRATOR_URL" \
PROVISION_SMTP_HOST="$HOST" PROVISION_SMTP_PORT="$SMTP_SINK_PORT" \
TENANCY_BASE_URL="http://$HOST:$PORT" TENANCY_ADMIN_DATABASE_URL="$ADMIN_URL" \
  perl -e 'alarm 600; exec @ARGV' cargo test --locked -p vantegrate-integration-tests --test provision_rust -- --ignored
fi

# Last: SIGTERM must stop the server gracefully (the log line proves the drain path ran).
echo "[rust] graceful shutdown on SIGTERM"
kill -TERM "$SERVER_PID"
for _ in $(seq 1 20); do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 0.5; done
if kill -0 "$SERVER_PID" 2>/dev/null; then echo "[rust] server ignored SIGTERM" >&2; exit 1; fi
grep -q "graceful shutdown complete" "$SERVER_LOG" \
  || { echo "[rust] no 'graceful shutdown complete' in server log" >&2; cat "$SERVER_LOG" >&2; exit 1; }
echo "[rust] server drained and exited on SIGTERM"
