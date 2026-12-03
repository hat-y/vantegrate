# vantegrate-integration-tests

Three ignored-by-default test targets (plain `cargo test --workspace` stays green with no
database or server): `api_contracts` (HTTP conformance, below), `rls_isolation` (SQL as the app
role) and `tenant_resolution` (HTTP, Host header). `scripts/contracts/run-rust.sh` runs all of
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
login, runs `seed-dev` (tenants `acme` and `globex`, one user each with the SAME email
`admin@example.test`), starts the server **as the app role**, runs `rls_isolation`,
`tenant_resolution` and the `foundations::` contract tests (`CONTRACT_TARGET=rust`), then kills
the server's process group and drops the database. Auth contracts (T8) are not run against Rust
yet and are not faked.

Manual: `CONTRACT_TARGET=rust CONTRACT_BASE_URL=http://127.0.0.1:3918 CONTRACT_USERNAME=...
CONTRACT_PASSWORD=... cargo test -p vantegrate-integration-tests --test api_contracts -- --ignored foundations::`.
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
and `Store::begin_tenant` scoping with no leak through a reused pooled connection.

## `tenant_resolution`

`TENANCY_BASE_URL` = running Rust server (base domain `localhost`), `TENANCY_ADMIN_DATABASE_URL` =
owner URL (inserts an inactive tenant). Covers known/unknown/inactive tenant, no subdomain,
foreign domain, health without tenant, and problem+json 404 (`TENANT_NOT_FOUND` / `NOT_FOUND`)
with `traceId` equal to the `x-request-id` header.

## Known TS baseline quirks (not asserted)

- Refresh-token reuse returns 401, but the TS service revokes the token family inside the
  transaction that then throws, so the revocation rolls back and the newest token of that
  family still works. The shared tests only assert that the reused token fails; Rust should
  revoke the family and get a Rust-only test in T8.
