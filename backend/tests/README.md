# vantegrate-integration-tests

Six ignored-by-default test targets (plain `cargo test --workspace` stays green with no
database or server): `api_contracts` (HTTP conformance, below), `rls_isolation` (SQL as the app
role), `tenant_resolution` (HTTP, Host header, tenant cache), `http_hardening` (raw TCP:
malformed HTTP, body/header limits), `auth_rust` (Rust-only auth checks, below) and `auth_limits` (login rate limits, below). `scripts/contracts/run-rust.sh` runs all of
them against a throwaway database.

## `api_contracts`

Black-box HTTP conformance suite. It only speaks HTTP to a running
server, so the same tests verify the TS baseline (`braviktools-back`) and, later, the Rust
backend. Tests are `#[ignore = "requires CONTRACT_BASE_URL"]`, so plain `cargo test --workspace`
stays green without a server.

## Environment

| Variable | Meaning |
|---|---|
| `CONTRACT_BASE_URL` | Server root, e.g. `http://127.0.0.1:3917` |
| `CONTRACT_TARGET` | `ts` (default) or `rust` |
| `CONTRACT_USERNAME` / `CONTRACT_PASSWORD` | Seeded login user |

All target differences from `docs/adr/0001-rust-api-contract-differences.md` (path prefix,
error envelope, ID format, login identifier) live in `api_contracts/adapter.rs`. Test bodies
must not branch on the target; add a new difference to the ADR first, then to the adapter.

## Against the TS baseline

```sh
scripts/contracts/run-ts-baseline.sh
```

Creates a throwaway database on local Postgres, migrates and seeds it from
`~/projects/braviktools-back` (read and run only), starts the server, runs the suite, then
stops the server and drops the database. Override `TS_REPO`, `CONTRACT_PORT`, `PGUSER_NAME`.

## Against a running server (manual)

```sh
CONTRACT_TARGET=ts CONTRACT_BASE_URL=http://127.0.0.1:3917 \
CONTRACT_USERNAME=... CONTRACT_PASSWORD=... \
  cargo test -p vantegrate-integration-tests --test api_contracts -- --ignored
```

## Against Rust

```sh
scripts/contracts/run-rust.sh
```

On a throwaway database of the local Postgres 17 (owner/superuser `PGUSER_NAME`, default
`facundogayoso`, used only for `createdb`/role setup; `PGPASSWORD`, `PGHOST_NAME`, `PGPORT_NAME`,
`CONTRACT_PORT` override) it: builds, runs `vantegrate-core-api migrate`, gives the app role a
login, runs `seed-dev` (loads every `tenants/*/tenant.toml` of the repo root, `SEED_TENANTS_DIR`:
dev/test fixtures `acme` and `globex`, one user each with the SAME email `admin@example.test`;
a `tenant.toml` without `dev_fixture = true` is skipped with a log line, S16), starts the server **as the app role**, runs `rls_isolation`,
`tenant_resolution`, `http_hardening`, the WHOLE shared contract suite (`CONTRACT_TARGET=rust`,
the same tests the TS baseline passes), `auth_rust` and `auth_limits`, sends SIGTERM and checks
the main server drained and exited, then kills both servers' process groups and drops the database.
Two servers run on the same database: the main one (`CONTRACT_PORT`) with the login rate limits
effectively off (`LOGIN_RATE_*=1000000`, the suites log in dozens of times from one address) and
`REGISTER_ADMIN_EMAILS` = the contract user; a second one (`CONTRACT_PORT+1`) with the default S18
limits, `TRUSTED_PROXIES=127.0.0.1` and no register admin. Both run with
`TENANT_CACHE_TTL_MS=1000` (the tests read the same value as `TENANCY_CACHE_TTL_MS`). The adapter reaches the tenant through `Host: $CONTRACT_TENANT_HOST`
(the runner uses `acme.localhost`) because the server is addressed by IP (D5).

Manual: `CONTRACT_TARGET=rust CONTRACT_BASE_URL=http://127.0.0.1:3918 CONTRACT_TENANT_HOST=acme.localhost
CONTRACT_USERNAME=... CONTRACT_PASSWORD=... cargo test -p vantegrate-integration-tests --test api_contracts -- --ignored foundations::`.
Rust-only checks (RFC 9457 shape, UUIDv7) run inside the adapter.

## Database roles (why RLS tests must not run as a superuser)

Superusers and roles with `BYPASSRLS` skip row-level security, so a test connected as the local
login user (a superuser) proves nothing. Migration `0001` creates `vantegrate_app` as
`NOLOGIN NOSUPERUSER NOBYPASSRLS` with `SELECT` on `tenants` and DML on `users`; setup then runs
`ALTER ROLE vantegrate_app LOGIN PASSWORD '...'` (no credential lives in a migration). The role
is cluster-wide and survives dropping the throwaway database. The server (`DATABASE_URL`) and
`rls_isolation` (`RLS_DATABASE_URL`) connect as it; `migrate`/`seed-dev`
(`MIGRATION_DATABASE_URL`) use the owner. `connection_is_not_a_superuser_and_cannot_bypass_rls`
fails the suite if that ever stops being true.

## `rls_isolation`

`RLS_DATABASE_URL` = app-role URL of a migrated + seeded database. Covers: no cross-tenant reads,
insert with another tenant's id rejected (SQLSTATE 42501), update/delete touch 0 foreign rows, no
`app.tenant_id` => 0 rows, same email in both tenants but unique per tenant (case-insensitive),
`Store::begin_tenant` scoping with no leak through a reused pooled connection (the tenant context
comes from `Store::find_active_tenant`: `TenantContext` cannot be constructed elsewhere), and the
role hardening of migration `0004`: `CREATE TEMP TABLE` is denied (42501) and `search_path` is
pinned to `public` for the app role.

## `tenant_resolution`

`TENANCY_BASE_URL` = running Rust server (base domain `localhost`), `TENANCY_ADMIN_DATABASE_URL` =
owner URL (inserts/updates tenants), `TENANCY_CACHE_TTL_MS` = the server's `TENANT_CACHE_TTL_MS`.
Covers known/unknown/inactive tenant, no subdomain, foreign domain, health without tenant, host
edge cases (`acme.localhost.:3000` resolves; empty/garbage port and IPv6 never do), absolute-form
target vs `Host` (disagreement fails closed), a deactivated tenant (or a late-created one after a
negative lookup) taking effect within the cache TTL, and problem+json 404 (`TENANT_NOT_FOUND` / `NOT_FOUND`)
with `traceId` equal to the `x-request-id` header.

## `auth_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (owner; a superuser bypasses RLS, so its queries
filter `tenant_id` explicitly), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` and the server's
`JWT_SECRET`; runs against the MAIN server. Covers (T8b, ADR-0001 D10/D13-D17): refresh rotation
inside the family; reuse -> 401 with the whole family (also the newest token) revoked in a committed
write; expired / foreign-tenant / inactive-user refresh tokens; inactive-user login identical to an
unknown email; 400 `VALIDATION_ERROR` problem+json with `errors[].pointer` on
login/logout/refresh/register; NUL in email/password/display name -> 400; empty `Bearer `;
`exp == now`; a token whose `sub` belongs to another tenant -> 401; `logout-all` scoped to the user
and the tenant; `register` per tenant (same email in two tenants, case-insensitive duplicate -> 409,
argon2id hash, UUIDv7, tenant from the Host). And (T8a): credentials of a user that exists in one tenant fail with 401 on the other
tenant's host; the same email logs in per tenant to different users, case-insensitively; JWT
claims (`tenant_id`, `org_slug`, `profile_id: null`, 900 s, HS256); a token of one tenant is 401
on another tenant's host (and a token naming the wrong tenant is rejected even though its `sub`
exists there; expired and wrong-secret tokens too); `Authorization` wins over the cookie and needs
the `Bearer` scheme; refresh tokens are stored as sha256 in a new family per login, never in
plaintext, and logout revokes the family only within the Host's tenant. `rls_isolation` also
covers `refresh_tokens` (migration `0005`).

## `auth_limits`

`LIMITS_BASE_URL` = the second server (default S18 limits, `TRUSTED_PROXIES=127.0.0.1`, no
`REGISTER_ADMIN_EMAILS`), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`. Every test picks its own client
IP through `X-Forwarded-For`, so they do not share a per-IP window. Covers (ADR-0001 D15/D16): the
11th attempt per IP in a minute -> 429 problem+json `RATE_LIMITED` with `Retry-After`; successes
count and do not reset the IP window; the 6th attempt after 5 failures per email+tenant -> 429 (also
for unknown emails, case-insensitive, other tenant/email independent); a locked account refuses the
correct password; a success clears the email failure counter; rightmost-untrusted `X-Forwarded-For`
(a forged leftmost value does not change the bucket); register is 403 when no admin is configured.
Pure rules (windows, bounds, trusted-proxy parsing, config) are unit tests in `vantegrate-core-auth`
and `vantegrate-core-api`.

## `http_hardening`

`TENANCY_BASE_URL` = running Rust server. Raw TCP. Pins hyper's bare `400` for malformed HTTP
(ADR-0001 D11: it happens below our middleware, so it is not problem+json) and asserts problem+json
for 413 (declared body over the limit, and a streamed chunked login body over the limit) and 431
(headers over the limit). Timeout (408), streamed
bodies and panics are covered in process by `vantegrate-core-api/tests/hardening.rs`; graceful
shutdown by `tests/shutdown.rs` and `tests/signals.rs`, and end to end by the SIGTERM step of
`run-rust.sh`.

## Known TS baseline quirks (not asserted)

- Refresh-token reuse returns 401, but the TS service revokes the token family inside the
  transaction that then throws, so the revocation rolls back and the newest token of that
  family still works. The shared tests only assert that the reused token fails; Rust revokes
  the family (ADR-0001 D10) and `auth_rust` asserts the newest token is rejected.
- Registering a duplicate username is not mapped by the TS service and answers a 500; the shared
  test only asserts "not a success" on TS (adapter `assert_duplicate_identifier`, ADR-0001 D16).

The shared tests that change state for a whole user (`logout-all`) or need a second user
(`register` 403) create their own user through `register`, because the seeded contract user is
shared by tests running in parallel.
