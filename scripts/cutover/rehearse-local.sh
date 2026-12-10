#!/usr/bin/env bash
# Local rehearsal of the bravik-tool cutover (T15, L187): the REAL Docker image, the REAL
# `provision` command and the production tenant file, against a throwaway database.
#
#   docker build backend/Dockerfile -> throwaway DB on the compose Postgres (lib-db.sh, owned by
#   vantegrate_migrator + hardened) -> `migrate` and `provision --file` run FROM THE IMAGE (with a
#   rehearsal copy of deploy/tenants/bravik-tool.toml whose admin email is a valid test address) ->
#   `serve` from the image as the NON-superuser vantegrate_app role -> curl smoke checks with
#   Host: bravik-tool.localhost.
# Runbook: docs/runbooks/cutover-bravik-tool.md. Needs docker (OrbStack), curl and perl.
# The first failed check prints "FAIL: ..." and the script exits non-zero. A trap always removes the
# container, the throwaway database and the scratch directory (logs are printed on failure).
#
# Env overrides: REHEARSE_PORT (3961), REHEARSE_IMAGE (default: built here as
# vantegrate-core-api:rehearsal), SKIP_BUILD=1 (reuse REHEARSE_IMAGE as is), DOCKER_DB_HOST
# (host.docker.internal: how the container reaches the compose Postgres published on the host),
# plus the lib-db.sh variables (PGPORT_NAME, VANTEGRATE_*_PASSWORD, ...).
# The built image is left in place (it is a build cache); remove it with `docker rmi` when done.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../contracts/lib-db.sh
source "$REPO_ROOT/scripts/contracts/lib-db.sh"

PORT="${REHEARSE_PORT:-3961}"
IMAGE="${REHEARSE_IMAGE:-vantegrate-core-api:rehearsal}"
DOCKER_DB_HOST="${DOCKER_DB_HOST:-host.docker.internal}"
SLUG="bravik-tool"
HOST_HEADER="$SLUG.localhost"
DB_NAME="rehearse_$(date +%s)_$$"
CONTAINER="vantegrate-rehearse-$$"
SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/cutover-rehearsal.XXXXXX")"
BODY="$SCRATCH/body.json"
ADMIN_EMAIL="admin@$SLUG.example.test"
NEW_PASSWORD="Rehearsal-New-Pass-1!"
JWT_SECRET_REHEARSAL="rehearsal-secret-that-is-at-least-32-chars-long-0123"
STARTED=0
STATUS=""

log() { echo "[rehearse] $*"; }

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ $rc -ne 0 && $STARTED -eq 1 ]]; then
    echo "[rehearse] --- container logs (last 60 lines) ---" >&2
    kill_after 30 docker logs --tail 60 "$CONTAINER" >&2 2>&1 || true
  fi
  kill_after 60 docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  if drop_database "$DB_NAME"; then log "dropped database $DB_NAME"; else
    echo "[rehearse] WARNING: could not drop database $DB_NAME" >&2
  fi
  if [[ $rc -ne 0 ]]; then echo "[rehearse] scratch kept at $SCRATCH (provision.err, build log)" >&2; else rm -rf "$SCRATCH"; fi
  exit $rc
}
trap cleanup EXIT INT TERM

fail() { echo "FAIL: $*" >&2; exit 1; }

# --- tiny JSON helpers on core perl (no jq/python dependency) -------------------------------
# json_obj k1 v1 k2 v2 ...  -> a JSON object of strings
json_obj() {
  perl -MJSON::PP -e 'my %h = @ARGV; print JSON::PP->new->canonical->encode(\%h)' -- "$@"
}
# json_get dotted.path FILE -> the value ("true"/"false" for booleans, "" when absent)
json_get() {
  perl -MJSON::PP -e '
    local $/; open my $fh, "<", $ARGV[1] or exit 1;
    my $d = eval { decode_json(<$fh>) }; exit 0 if $@;
    for my $k (split /\./, $ARGV[0]) {
      if (ref $d eq "ARRAY") { $d = $d->[$k] } elsif (ref $d eq "HASH") { $d = $d->{$k} } else { $d = undef }
    }
    if (ref $d) { print JSON::PP->new->canonical->encode($d) }
    elsif (JSON::PP::is_bool($d)) { print $d ? "true" : "false" }
    elsif (defined $d) { print $d }' "$1" "$2"
}

# req METHOD PATH [JSON_BODY] [BEARER_TOKEN] [HOST]: sets STATUS, body in $BODY.
req() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}" host="${5:-$HOST_HEADER}"
  local args=(-sS --max-time 20 -o "$BODY" -w '%{http_code}' -X "$method" -H "Host: $host")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(-H 'Content-Type: application/json' --data "$data")
  STATUS="$(curl "${args[@]}" "http://127.0.0.1:$PORT$path")" \
    || fail "curl could not reach $method $path (is the container up?)"
}

expect_status() { # NAME EXPECTED
  [[ "$STATUS" == "$2" ]] \
    || fail "$1: expected HTTP $2, got $STATUS; body: $(head -c 600 "$BODY")"
}
expect_field() { # NAME DOTTED.PATH EXPECTED
  local got
  got="$(json_get "$2" "$BODY")"
  [[ "$got" == "$3" ]] || fail "$1: expected $2 = '$3', got '$got'; body: $(head -c 600 "$BODY")"
}
ok() { echo "[rehearse] ok: $*"; }

# --- prerequisites ---------------------------------------------------------------------------
for tool in docker curl perl; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is required on PATH"
done
perl -MJSON::PP -e 1 2>/dev/null || fail "perl JSON::PP is required"
[[ -f "$REPO_ROOT/deploy/tenants/$SLUG.toml" ]] || fail "deploy/tenants/$SLUG.toml not found"
if curl -sS --max-time 2 -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
  fail "port $PORT is already in use (set REHEARSE_PORT)"
fi

# --- 1. image --------------------------------------------------------------------------------
if [[ "${SKIP_BUILD:-0}" == "1" ]]; then
  log "SKIP_BUILD=1: reusing image $IMAGE"
  kill_after 60 docker image inspect "$IMAGE" >/dev/null 2>&1 || fail "image $IMAGE does not exist"
else
  log "building $IMAGE from backend/Dockerfile (the first build compiles the workspace: minutes)"
  kill_after 3000 docker build -f "$REPO_ROOT/backend/Dockerfile" -t "$IMAGE" "$REPO_ROOT/backend" \
    >"$SCRATCH/build.log" 2>&1 \
    || { tail -n 40 "$SCRATCH/build.log" >&2; fail "docker build failed (full log: $SCRATCH/build.log)"; }
fi

# --- 2. throwaway database -------------------------------------------------------------------
ensure_postgres || fail "the compose Postgres is not available"
log "creating database $DB_NAME (owner $MIGRATOR_ROLE, hardened like bootstrap.sql)"
create_hardened_database "$DB_NAME" || fail "cannot create the throwaway database"
MIGRATOR_URL="postgres://$MIGRATOR_ROLE:$MIGRATOR_PASSWORD@$DOCKER_DB_HOST:$PGPORT_NAME/$DB_NAME"
APP_URL="postgres://$APP_ROLE:$APP_ROLE_PASSWORD@$DOCKER_DB_HOST:$PGPORT_NAME/$DB_NAME"

# --- 3. migrate, from the image --------------------------------------------------------------
log "migrate (image, as $MIGRATOR_ROLE)"
kill_after 300 docker run --rm --add-host host.docker.internal:host-gateway \
  -e MIGRATION_DATABASE_URL="$MIGRATOR_URL" "$IMAGE" migrate \
  || fail "migrate failed"
ok "migrate"

# --- 4. provision bravik-tool, from the image ------------------------------------------------
# The file name must be <slug>.toml. Same content as the production file except the user email
# (whatever the production file holds, placeholder or real) so the rehearsal never uses it.
TENANT_DIR="$SCRATCH/tenants"
mkdir -p "$TENANT_DIR"
sed -E "s/^([[:space:]]*email[[:space:]]*=[[:space:]]*)\"[^\"]*\"/\\1\"$ADMIN_EMAIL\"/" \
  "$REPO_ROOT/deploy/tenants/$SLUG.toml" >"$TENANT_DIR/$SLUG.toml"
if grep -Eqi '^[[:space:]]*email[[:space:]]*=.*CHANGE-ME' "$TENANT_DIR/$SLUG.toml"; then fail "the rehearsal copy still holds a CHANGE-ME placeholder"; fi
grep -q "$ADMIN_EMAIL" "$TENANT_DIR/$SLUG.toml" || fail "the rehearsal copy lost the admin email"
chmod 755 "$TENANT_DIR"; chmod 644 "$TENANT_DIR/$SLUG.toml" # the container runs as uid 10001

run_provision() {
  kill_after 300 docker run --rm --add-host host.docker.internal:host-gateway \
    -e MIGRATION_DATABASE_URL="$MIGRATOR_URL" -v "$TENANT_DIR:/tenants:ro" \
    "$IMAGE" provision --file "/tenants/$SLUG.toml" 2>"$SCRATCH/provision.err"
}
log "provision --file deploy/tenants/$SLUG.toml (rehearsal copy, admin $ADMIN_EMAIL)"
PROVISION_OUT="$(run_provision)" || { cat "$SCRATCH/provision.err" >&2; fail "provision failed"; }
[[ "$(printf '%s\n' "$PROVISION_OUT" | wc -l | tr -d ' ')" == "1" ]] \
  || fail "provision must print exactly one email<TAB>password line, got: $(printf '%s' "$PROVISION_OUT" | head -c 200)"
PRINTED_EMAIL="${PROVISION_OUT%%$'\t'*}"
ONE_TIME_PASSWORD="${PROVISION_OUT#*$'\t'}"
[[ "$PRINTED_EMAIL" == "$ADMIN_EMAIL" ]] \
  || fail "provision printed '$PRINTED_EMAIL', expected the admin $ADMIN_EMAIL"
[[ ${#ONE_TIME_PASSWORD} -eq 32 ]] \
  || fail "the one-time password should have 32 characters, got ${#ONE_TIME_PASSWORD}"
ok "provision printed one one-time password for $PRINTED_EMAIL"

SECOND_OUT="$(run_provision)" || { cat "$SCRATCH/provision.err" >&2; fail "second provision run failed"; }
[[ -z "$SECOND_OUT" ]] || fail "second provision run must print nothing (idempotent), got: $(printf '%s' "$SECOND_OUT" | head -c 100)"
ok "provision is idempotent (second run prints nothing)"

# --- 5. serve, from the image ----------------------------------------------------------------
# Minimal variables: no n8n, no Meta, no storage, dispatcher off, bot batch window far away so no
# bot job fires during the checks (the web chat message is stored and queued, nothing answers).
log "serve (image, as $APP_ROLE) on 127.0.0.1:$PORT"
kill_after 120 docker run -d --name "$CONTAINER" --add-host host.docker.internal:host-gateway \
  -p "127.0.0.1:$PORT:3000" \
  -e DATABASE_URL="$APP_URL" -e JWT_SECRET="$JWT_SECRET_REHEARSAL" -e BASE_DOMAIN=localhost \
  -e CHAT_DISPATCH_ENABLED=false -e CHAT_BATCH_WINDOW_MS=600000 -e SHUTDOWN_DRAIN_SECS=5 \
  "$IMAGE" serve >"$SCRATCH/container.id" \
  || fail "docker run (serve) failed"
STARTED=1

ready=0
for _ in $(seq 1 60); do
  state="$(kill_after 30 docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)"
  [[ "$state" == "true" ]] || fail "the container exited before becoming ready"
  STATUS="$(curl -sS --max-time 5 -o "$BODY" -w '%{http_code}' -H "Host: $HOST_HEADER" \
    "http://127.0.0.1:$PORT/readyz" 2>/dev/null)" || STATUS=""
  if [[ "$STATUS" == "200" ]]; then ready=1; break; fi
  sleep 1
done
[[ $ready -eq 1 ]] || fail "/readyz never answered 200 (last status: '$STATUS')"
ok "GET /readyz 200 (Host: $HOST_HEADER)"

# --- 6. smoke checks ---------------------------------------------------------------------------
# Tenancy: a tenant that was not provisioned does not resolve; the provisioned one does.
req POST /api/v1/auth/login "$(json_obj email "$ADMIN_EMAIL" password "$ONE_TIME_PASSWORD")" "" "acme.localhost"
expect_status "login on an unprovisioned tenant host" 404
expect_field "login on an unprovisioned tenant host" code TENANT_NOT_FOUND
ok "an unprovisioned tenant host answers 404 TENANT_NOT_FOUND"

# Login with the printed one-time password.
req POST /api/v1/auth/login "$(json_obj email "$ADMIN_EMAIL" password "$ONE_TIME_PASSWORD")"
expect_status "login with the one-time password" 200
TOKEN="$(json_get accessToken "$BODY")"
[[ -n "$TOKEN" ]] || fail "login answered 200 without accessToken: $(head -c 300 "$BODY")"
ok "login with the printed one-time password"

# /me: must change the password; licences; admin.
req GET /api/v1/auth/me "" "$TOKEN"
expect_status "/me before the change" 200
expect_field "/me before the change" user.mustChangePassword true
expect_field "/me before the change" user.email "$ADMIN_EMAIL"
expect_field "/me modules" modules '["assistant-runtime","media","sellium-chat","sellium-orders"]'
ok "/me: mustChangePassword true, licences assistant-runtime, media, sellium-chat, sellium-orders (no arconte)"

# Gate: a records route is refused until the password changes.
req GET /api/v1/objects/Customer/records "" "$TOKEN"
expect_status "records route while the password is temporary" 403
expect_field "records route while the password is temporary" code PASSWORD_CHANGE_REQUIRED
ok "records route 403 PASSWORD_CHANGE_REQUIRED"

# Change the password (current = printed one).
req POST /api/v1/auth/password "$(json_obj currentPassword "$ONE_TIME_PASSWORD" newPassword "$NEW_PASSWORD")" "$TOKEN"
expect_status "change password" 200
expect_field "change password" ok true
ok "POST /api/v1/auth/password 200"

req GET /api/v1/auth/me "" "$TOKEN"
expect_status "/me after the change" 200
expect_field "/me after the change" user.mustChangePassword false
ok "/me: mustChangePassword false"

# The old password stops working, the new one works (fresh token for the rest of the checks).
req POST /api/v1/auth/login "$(json_obj email "$ADMIN_EMAIL" password "$ONE_TIME_PASSWORD")"
expect_status "login with the replaced one-time password" 401
req POST /api/v1/auth/login "$(json_obj email "$ADMIN_EMAIL" password "$NEW_PASSWORD")"
expect_status "login with the new password" 200
TOKEN="$(json_get accessToken "$BODY")"
[[ -n "$TOKEN" ]] || fail "login with the new password answered 200 without accessToken"
ok "old password 401, new password 200"

req GET /api/v1/objects/Customer/records "" "$TOKEN"
expect_status "records route after the change" 200
ok "records route 200 after the change"

# Public catalog on the tenant host (no token; what braviktools-front calls).
req GET /api/products
expect_status "public /api/products" 200
req GET /api/categories
expect_status "public /api/categories" 200
ok "public /api/products and /api/categories 200 on Host $HOST_HEADER"

# Web chat: send (202 queued) + poll (the message is there). The widget sends no token.
SESSION_ID="rehearsal-$$-$(date +%s)"
CHAT_TEXT="hola desde el ensayo de cutover"
req POST /api/chat/send "$(json_obj sessionId "$SESSION_ID" channel Web chatInput "$CHAT_TEXT" displayName Ensayo)"
expect_status "web chat send" 202
expect_field "web chat send" status queued
[[ -n "$(json_get conversationId "$BODY")" ]] || fail "web chat send: no conversationId: $(head -c 300 "$BODY")"
req GET "/api/chat/messages?sessionId=$SESSION_ID"
expect_status "web chat poll" 200
expect_field "web chat poll" messages.0.content "$CHAT_TEXT"
expect_field "web chat poll" messages.0.author client
[[ -n "$(json_get latestCursor "$BODY")" ]] || fail "web chat poll: latestCursor is empty: $(head -c 300 "$BODY")"
ok "web chat: send 202 queued, poll returns the client message and a cursor"

# Console route with the admin token (licence + chat tools granted by provision).
req GET /api/chat/conversations "" "$TOKEN"
expect_status "console conversations list" 200
ok "console GET /api/chat/conversations 200"

log "ALL CHECKS PASSED (image $IMAGE, database $DB_NAME)"
