# vantegrate-integration-tests

Ignored-by-default test targets (plain `cargo test --workspace` stays green with no
database or server): `api_contracts` (HTTP conformance, below), `rls_isolation` (SQL as the app
role), `rbac_engine` (RBAC engine, below), `tenant_resolution` (HTTP, Host header, tenant cache), `http_hardening` (raw TCP:
malformed HTTP, body/header limits), `auth_rust` (Rust-only auth checks, below), `roles_rust` (Rust-only role hierarchy checks, below), `permission_sets_rust` (Rust-only permission set checks, below), `groups_rust` (Rust-only group checks, below), `muting_rust` (Rust-only muting set checks, below), `custom_objects_rust` (Rust-only object/field definition checks, below), `records_rust` (Rust-only record and visibility/sharing checks, below), `navigation_admin_rust` (Rust-only navigation admin checks, below) `object_storage` (S3-compatible storage against the compose MinIO: `docker compose up -d minio minio-init`, `STORAGE_S3_*` variables, `STORAGE_TESTS_REQUIRED=1` makes a missing service a failure; D43) and `auth_limits` (login rate limits, below). `scripts/contracts/run-rust.sh` runs all of
them against a throwaway database of the compose Postgres (see "Local Postgres").

## Sharded runs (CI, T10/S10)

`scripts/contracts/run-rust.sh` with no environment runs every suite (what you run locally).
`CONTRACT_SHARD=<core|records|chat|vantios_a|vantios_b|vantios_c|arconte>` runs one group (CI runs the seven in parallel,
one runner and database each); `CONTRACT_SHARD_CHECK=1` only verifies that every suite is in exactly
one shard and `CONTRACT_SHARD_LIST=1` prints the shard names. When you add a suite to the script,
wrap it in `if step <name>; then ... fi` and add `<name>` to one `SHARD_*` array in its header; the
script (and the CI `shards` job) fails loudly otherwise.

## Local Postgres (Docker / OrbStack, S20)

```sh
export PATH="$HOME/.orbstack/bin:$PATH"   # docker from OrbStack
docker compose up -d --wait               # pgvector/pgvector:pg17 (postgres:17 + the `vector` extension) on 127.0.0.1:5433, named volume
docker compose down -v                    # wipe the volume (re-runs initdb)
```

The runners force the compose project name `vantegrate` (`COMPOSE_PROJECT_NAME`, default set in
`scripts/contracts/lib-db.sh`), so from a git worktree they reuse the shared Postgres and MinIO of the
main checkout instead of a new, empty compose project (whose `minio-init` fails with
`lookup minio ... no such host`). Set `COMPOSE_PROJECT_NAME` to use a different stack.

Port 5433 on purpose: a brew Postgres on 5432 is not used by our scripts. On first start the
container's initdb hook (`backend/db/docker-initdb.sh`) runs `backend/db/bootstrap.sql` with dev
passwords from the environment (`POSTGRES_PASSWORD` default `postgres_dev`,
`VANTEGRATE_MIGRATOR_PASSWORD`, `VANTEGRATE_APP_PASSWORD`; see `docker-compose.yml`). The runners start the
service themselves when it is not running and wait until it is healthy. Dev URLs:
`postgres://vantegrate_migrator:vantegrate_migrator_dev@127.0.0.1:5433/vantegrate` (migrations,
`seed-dev`) and `postgres://vantegrate_app:vantegrate_app_dev@127.0.0.1:5433/vantegrate` (the server).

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

Creates a throwaway database on the compose Postgres (any superuser is fine for TS), migrates and seeds it from
`~/projects/braviktools-back` (read and run only), starts the server, runs the suite, then
stops the server and drops the database. Override `TS_REPO`, `CONTRACT_PORT` and the `PG*` variables of `scripts/contracts/lib-db.sh`.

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

On a throwaway database of the compose Postgres (created by the superuser, OWNED by
`vantegrate_migrator` and hardened with `backend/db/harden_database.sql`, the same file
`bootstrap.sql` includes) it: builds, runs `vantegrate-core-api migrate` as `vantegrate_migrator`, runs `seed-dev`
as `vantegrate_migrator` (loads every `tenants/*/tenant.toml` of the repo root, `SEED_TENANTS_DIR`:
dev/test fixtures `acme` and `globex` (plus the demo tenant `bravik` for braviktools-front: own users `admin@bravik.example.test` / `operator@bravik.example.test` / `vendedor@bravik.example.test`, an `operator` set "Operador de Sellium" with every Sellium permission and a restricted `sales_agent` set "Vendedor", and licences for `arconte`, `assistant-runtime`, `media`, `sellium-chat` and `sellium-orders`; the tests below that talk about the twin tenants ignore it), each with the SAME two users `admin@example.test` (role `ceo`, set `System Administrator` = `setup:manage` + every action on `customers`/`orders`/`products`) and `agent@example.test` (non-admin: role `sales_agent`, capabilities only through the group `sales_team` minus the muting set `no_order_delete`), a role tree `ceo` > `sales_manager` > `sales_agent` and a `default` profile (T9a);
a `tenant.toml` without `dev_fixture = true` is skipped with a log line, S16), starts the server **as `vantegrate_app`**, runs `rls_isolation`, `rbac_engine`,
`tenant_resolution` `http_hardening`, the WHOLE shared contract suite (`CONTRACT_TARGET=rust`,
the same tests the TS baseline passes, incl. the role tree and parent moves, permission sets, user assignments), `auth_rust`, `roles_rust`, `permission_sets_rust`, `groups_rust`, `muting_rust`, `custom_objects_rust`, `records_rust`, `navigation_admin_rust` and `auth_limits`, sends SIGTERM and checks
the main server drained and exited, then kills both servers' process groups and drops the database.
Two servers run on the same database: the main one (`CONTRACT_PORT`) with the login rate limits
effectively off (`LOGIN_RATE_*=1000000`, the suites log in dozens of times from one address) and
the contract user is the fixture admin (`setup:manage`, so it may register: D16); a second one (`CONTRACT_PORT+1`) with the default S18
limits and `TRUSTED_PROXIES=127.0.0.1`. Both run with
`TENANT_CACHE_TTL_MS=1000` (the tests read the same value as `TENANCY_CACHE_TTL_MS`). The adapter reaches the tenant through `Host: $CONTRACT_TENANT_HOST`
(the runner uses `acme.localhost`) because the server is addressed by IP (D5).

Manual: `CONTRACT_TARGET=rust CONTRACT_BASE_URL=http://127.0.0.1:3918 CONTRACT_TENANT_HOST=acme.localhost
CONTRACT_USERNAME=... CONTRACT_PASSWORD=... cargo test -p vantegrate-integration-tests --test api_contracts -- --ignored foundations::`.
Rust-only checks (RFC 9457 shape, UUIDv7) run inside the adapter.

## Database roles (S19; why RLS tests must not run as a superuser)

Superusers and roles with `BYPASSRLS` skip row-level security, so a test connected as a superuser
proves nothing. Two fixed roles are created ONCE per environment by a superuser through
`backend/db/bootstrap.sql` (container initdb locally, a `psql` step in CI, ops/Terraform in prod),
never by migrations:

- `vantegrate_migrator`: LOGIN, owns the database and schema `public`, NOSUPERUSER NOCREATEROLE
  NOCREATEDB NOBYPASSRLS. Runs migrations and `seed-dev` (`MIGRATION_DATABASE_URL`). FORCE RLS
  applies to it too, so seed goes through `Store::begin_tenant`.
- `vantegrate_app`: LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT. Only the
  per-table GRANTs of the migrations (`tenants` SELECT; `users` DML; `refresh_tokens` without
  DELETE). No CREATE on schema `public`, no TEMP on the database, `search_path = public`. The
  server (`DATABASE_URL`) and `rls_isolation` (`RLS_DATABASE_URL`) connect as it.

Run it by hand against an existing server (passwords are psql variables, never in the file;
idempotent):

```sh
psql -w -X -v ON_ERROR_STOP=1 -h HOST -U SUPERUSER -d vantegrate \
  -v migrator_password="$VANTEGRATE_MIGRATOR_PASSWORD" -v app_password="$VANTEGRATE_APP_PASSWORD" \
  -f backend/db/bootstrap.sql
```

`backend/tests/bootstrap_sql.sh` checks on a scratch database that `bootstrap.sql` exits non-zero (3) when `migrator_password` or `app_password` is missing and 0 when both are given, then that `vantegrate_app` can connect to the scratch database but not to `postgres`/`template1`, that the migrator and the superuser flows still connect and that a second run is idempotent (T20, ADR-0001 D19; not part of `run-rust.sh`; run it by hand).

`connection_is_not_a_superuser_and_cannot_bypass_rls` fails the suite if the app connection is
ever privileged. The migrator checks need `RLS_MIGRATOR_DATABASE_URL`.

## `rls_isolation`

`RLS_DATABASE_URL` = app-role URL, `RLS_MIGRATOR_DATABASE_URL` = migrator URL of a migrated + seeded database. Covers: no cross-tenant reads,
insert with another tenant's id rejected (SQLSTATE 42501), update/delete touch 0 foreign rows, no
`app.tenant_id` => 0 rows, same email in both tenants but unique per tenant (case-insensitive),
`Store::begin_tenant` scoping with no leak through a reused pooled connection (the tenant context
comes from `Store::find_active_tenant`: `TenantContext` cannot be constructed elsewhere), and the
role split (S19): `CREATE TEMP TABLE` denied (42501), `search_path` pinned, exact app role attributes,
no DDL for the app role (CREATE/ALTER/DROP/TRUNCATE/CREATE POLICY, all 42501), no DELETE on
`refresh_tokens`, `tenants` read-only, migrator without SUPERUSER/CREATEROLE/BYPASSRLS/CREATEDB
but owning the tables and schema, and the migrator under FORCE RLS via `begin_tenant`.

## `rbac_engine`

`RLS_DATABASE_URL` (app role) and `RLS_MIGRATOR_DATABASE_URL` (owner; FORCE RLS applies to it, so
fixtures go through `Store::begin_tenant` like production code). Every test creates its own tenants,
so they are independent. Covers (T9a, ADR-0002, S21-S23): the effective-capability query for a
direct set, OR-ing of overlapping sets, an expired set (excluded) and a future one (included), a set
reached through a group, group-scoped muting (S25: a group's muting set removes actions, whole
resources and `setup:manage` for every member of that group and nobody else; the same permission
from a direct set or from another group survives), expired vs unexpired group assignments (an
expired group contributes neither grants nor muting; re-assigning renews), two tenants with the same
email/set key isolated, roles adding no capabilities and nothing flowing up the tree (no Management
Access); the `role_ancestors` closure after inserts and moves compared with a recursive walk of
`parent_role_id`, cycles and unknown ids refused; and the grant-table CHECKs accepting exactly what
`vantegrate_core_types::grants` allows (every action bit per resource type, empty/unknown/negative
masks, key shapes). `rls_isolation` additionally pins, for every RBAC table (migrations `0005`/`0006`):
ENABLE+FORCE RLS with the `allow_all` + `tenant_isolation` pair, `tenant_id NOT NULL`, per-tenant
visibility and none without context, no write privilege for the app role except the role tree and (T9b2, migration `0008`) permission sets, their grants and user set assignments (SELECT only elsewhere, nothing at
all on `profiles`; `roles` also INSERT/UPDATE/DELETE and `role_ancestors` INSERT/DELETE, migration `0007`, T9b1, exercised by `the_app_role_writes_roles_only_inside_its_tenant_and_never_updates_the_closure`), cross-tenant `tenant_id` rejected by RLS and cross-tenant parents rejected by
the composite foreign keys. The pure encoding is unit tested in `vantegrate-core-types` (`grants`).

## `tenant_resolution`

`TENANCY_BASE_URL` = running Rust server (base domain `localhost`), `TENANCY_ADMIN_DATABASE_URL` =
superuser URL of the throwaway database (inserts/updates tenants), `TENANCY_CACHE_TTL_MS` = the server's `TENANT_CACHE_TTL_MS`.
Covers known/unknown/inactive tenant, no subdomain, foreign domain, health without tenant, host
edge cases (`acme.localhost.:3000` resolves; empty/garbage port and IPv6 never do), absolute-form
target vs `Host` (disagreement fails closed), a deactivated tenant (or a late-created one after a
negative lookup) taking effect within the cache TTL, and problem+json 404 (`TENANT_NOT_FOUND` / `NOT_FOUND`)
with `traceId` equal to the `x-request-id` header.

## `auth_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (superuser, test-side only; a superuser bypasses RLS, so its queries
filter `tenant_id` explicitly), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD` and the server's
`JWT_SECRET`; runs against the MAIN server. Covers (T8b, ADR-0001 D10/D13-D17): refresh rotation
inside the family; reuse -> 401 with the whole family (also the newest token) revoked in a committed
write; expired / foreign-tenant / inactive-user refresh tokens; inactive-user login identical to an
unknown email; 400 `VALIDATION_ERROR` problem+json with `errors[].pointer` on
login/logout/refresh/register; NUL in email/password/display name -> 400; empty `Bearer `;
`exp == now`; over-long email (> 254 bytes), password (> 1024 bytes) and displayName (> 200 chars) -> 400 with pointers, values at the limit accepted (D18); a token whose `sub` belongs to another tenant -> 401; `logout-all` scoped to the user
and the tenant; `register` per tenant (same email in two tenants, case-insensitive duplicate -> 409,
argon2id hash, UUIDv7, tenant from the Host). And (T8a): credentials of a user that exists in one tenant fail with 401 on the other
tenant's host; the same email logs in per tenant to different users, case-insensitively; JWT
claims (`tenant_id`, `org_slug`, `profile_id: null`, 900 s, HS256); a token of one tenant is 401
on another tenant's host (and a token naming the wrong tenant is rejected even though its `sub`
exists there; expired and wrong-secret tokens too); `Authorization` wins over the cookie and needs
the `Bearer` scheme; refresh tokens are stored as sha256 in a new family per login, never in
plaintext, and logout revokes the family only within the Host's tenant. `rls_isolation` also
covers `refresh_tokens` (migration `0004`). And (T9a, ADR-0001 D13/D16/D20/D21): `/me` returns the
role node key and the exact effective capabilities of the fixture admin (setup:manage + 18 object
actions) and agent (10 capabilities, `orders:delete` muted), `null`/`[]` for a user without role or
sets; `register` is 403 `missing capability setup:manage` for the agent and 201 for a user that is
given `setup:manage` (loaded per request, no new token), 403 again when the assignment expires or is
removed; `roleKey` assigns an existing role of the tenant and an unknown one is 409 `UNKNOWN_ROLE`.

## `roles_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (superuser, test-side only: closure comparison, so
its queries filter `tenant_id`), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`; runs against the MAIN
server. Every test creates roles with fresh keys, so tests are independent and run in parallel.
Covers (T9b1, ADR-0001 D23, ADR-0002, S23, S24; the shared `api_contracts::roles` tests cover the
routes that also exist on TS: `GET /roles/tree`, `PUT /roles/:key/parent` with `SELF_PARENT`,
`CYCLE_DETECTED`, unknown parent/role, validation, 401/403): `POST /roles` (201 with the role,
409 `CONFLICT` for a duplicate key, 404 for an unknown parent, 400 `VALIDATION_ERROR` with
pointers for a bad key or blank name, nothing created), `PATCH /roles/:key` (rename only, 404,
400), `DELETE /roles/:key` (204; 409 `ROLE_HAS_CHILDREN` and 409 `ROLE_HAS_USERS` leave the
child attached and the user's role intact; 404 the second time); every role route is 401
without a session and 403 `missing capability setup:manage` for the fixture agent, and the denied
writes had no effect; tenant isolation (acme cannot see, move, rename, delete or use as parent a
globex role, a globex token is 401 on acme's host, the same key exists independently in both);
the `role_ancestors` closure equals a recursive walk of `parent_role_id` (one REPEATABLE READ
snapshot) after creates, subtree moves, refused cycles/self/unknown parents and deletes; and the
dropped routes (`GET/PUT /roles/:key/permissions`, the two user muting routes of D22, the
unversioned `/api/roles/tree`) answer the router's 404 problem+json, `GET /roles` is 405.

## `permission_sets_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (superuser, test-side only: grant storage and group fixtures, so its queries filter `tenant_id`), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`; runs against the MAIN server. Every test uses fresh keys and users. Covers (T9b2, ADR-0001 D24, ADR-0002, S21, S23; the shared `api_contracts::permission_sets` tests cover the routes that also exist on TS: set CRUD, 409/404/400 paths, assignments with expiration, `GET /users`, 401/403 on all ten routes): grants stored as `(resource_type, resource_key, actions_mask)` (merged per resource, `orders:write` = create + edit) and rendered back sorted, PUT semantics (`description: null`, `grants: []`, blank label); invalid grants (`UNKNOWN_PERMISSION` vs `VALIDATION_ERROR`, reserved names, NUL, wrong JSON type, over 500 grants) and over-long/NUL text create nothing; the fixture agent is 403 `missing capability setup:manage` (and anonymous 401) on every route and cannot grant itself `setup:manage` (no set, no assignment, `/me` unchanged); tenant isolation (globex cannot read, edit, delete or list acme's sets and users, cannot assign across tenants, the same key is free in both); `/me` of the affected user reflecting an assignment, a grant edit, an expiration (1.5 s ahead, then gone; the row stays listed), a PATCH that revives it, a revoke and a set delete on the next request with the same token; malformed keys (NUL, upper case, dots, non-ASCII, 5000 characters) are 404 `PERMISSION_SET_NOT_FOUND` and malformed ids (NUL, not a UUID, nil, 5000 characters) 404 `USER_NOT_FOUND` on every route that takes them, never 5xx; deleting a set removes its grants, assignments and its group component while the group and its other sets stay in force; the user catalog shape, sort order and null role. Last-administrator guard (T22, S26, ADR-0001 D25; each test builds its OWN tenant by superuser SQL, so acme/globex admins never count): the only `setup:manage` source cannot be deleted, revoked from its last holder or have `setup:manage` removed from its grants (409 `LAST_SETUP_MANAGER`, nothing changed; inactive holders and expired assignments do not count), a near-future expiration is allowed and a past one stays 400, a second active source makes the same writes succeed, and two admins revoking each other at once (12 rounds) leave exactly one. The check is `TenantTx::ensure_setup_manager_remains`; T9c (groups, components, muting, group assignments) and user deactivation must call it and extend these tests. `rls_isolation` pins the exact write grants of migration `0008` (`INSERT/DELETE` on sets, grants and assignments, column-level `UPDATE`) and that they work only inside the tenant.

## `groups_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (superuser, test-side only, every query filters `tenant_id`), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`; runs against the MAIN server. The shared `api_contracts::groups` tests (TS and Rust) cover routes 11-18 and 31-32: group lifecycle with components, `DUPLICATE_GROUP`/`GROUP_NOT_FOUND`/`SET_NOT_FOUND`/400, membership join/leave and the assignments list, 401/403 on all routes. Covers here (T9c1, ADR-0001 D26, S25, S26): the seeded group renders its muting set key read-only and a new one `null`; `initialSets` is all-or-nothing and bad keys/labels/descriptions create nothing; `PUT` with `description: null`; the fixture agent is 403 (anonymous 401) on every route and denied writes change nothing; tenant isolation (globex cannot see, edit, delete or join acme's groups, sets and users; the same key is free in both); `/me` of a member follows a component add, a component removal and a group delete on the next request; membership expiration (past -> 400 `EXPIRATION_IN_PAST`, malformed -> 400, a 1.5 s expiration lapses and the row stays listed, PATCH revives/clears it, unassign is idempotent, PATCH of a non-member 404 `GRANT_NOT_FOUND`); malformed group/set keys (NUL, upper case, non-ASCII, 5000 characters) and user ids are 4xx, never 5xx. Last-administrator guard (each test builds its OWN tenant by SQL): the only manager through a group cannot lose it by component removal, group delete, unassign, a future expiration (PATCH and re-join) -> 409 `LAST_SETUP_MANAGER` and nothing changed, while label edits, adding a component and unrelated groups pass; with a second permanent manager the same writes succeed; L53: a permanent manager removed while only an expiring one remains is refused, and with no permanent manager at all unrelated writes pass. `rls_isolation` pins the exact write grants of migration `0009` (`INSERT/DELETE` on groups, components and group memberships, column-level `UPDATE`) and (T9c2, migration `0010`) `INSERT/DELETE` on `muting_permission_sets` and `muting_permission_set_grants`, `UPDATE` only of a muting set's `label`, `description` and `updated_at`.

## `muting_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (superuser, test-side only, every query filters `tenant_id`), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`; runs against the MAIN server. The shared `api_contracts::muting` tests (TS and Rust; the adapter maps `permissionSetGroupId` (TS, holds the key) to `permissionSetGroupKey`) cover route 33: create, `DUPLICATE_MUTING_SET`, `GROUP_NOT_FOUND`, `MUTED_KEY_NOT_IN_GROUP`, a malformed mute -> 400, 401/403. Covers here (T9c2, ADR-0001 D27, S22, S25, S26): create/list (also filtered by group, unknown group 404)/read/PUT (label, `description: null`, mutes replaced and re-validated, failed PUT keeps the old mutes)/DELETE with duplicated mutes merged and sorted, the group's `mutingSetKey` following, one per group (`409 GROUP_HAS_MUTING_SET`, free again after DELETE); validation with `errors[].pointer` (key, label, NUL description, empty/NUL group key, malformed `/mutes/<i>`, `UNKNOWN_PERMISSION`, `MUTED_KEY_NOT_IN_GROUP` incl. a partially granted `customers:write`) and nothing written; the fixture agent 403 / anonymous 401 on all five routes with denied writes changing nothing; tenant isolation (globex cannot read, edit, delete or list acme's muting set, cannot create a muting set for acme's group; the same keys are free and independent in globex); group-scoped effects through `/me` (members of the group lose the muted permissions; the same permission through a direct set or another group survives; a member of another group only is untouched; PUT narrowing and DELETE restore it); deleting the group takes the muting set along and removing a component leaves the stored mute; last-administrator guard in its own tenant (muting `setup:manage` at create or by PUT -> 409 `LAST_SETUP_MANAGER` with nothing changed, label edits pass, with a second permanent manager the PUT succeeds and the first loses access, DELETE is never refused); malformed keys (NUL, upper case, non-ASCII, 500 characters, `..`), filters and bodies (wrong types, `null`, arrays) are 4xx, never 5xx.

## `custom_objects_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (superuser, test-side only, every query filters `tenant_id`), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`; runs against the MAIN server. The shared `api_contracts::custom_objects` tests (TS and Rust, 9) cover routes 1-15: object lifecycle (create, read by id and api name, list with `includeInactive`, patch, disable/restore with `OBJECT_ALREADY_DISABLED`/`ACTIVE`), field lifecycle, `OBJECT_ALREADY_EXISTS`, `CUSTOM_REQUIRED_SUFFIX`, `SYSTEM_FLAG_NOT_ALLOWED`, `BUILTIN_FIELD_NOT_DECLARABLE`, `FIELD_ALREADY_EXISTS`, `LOOKUP_TARGET_NOT_FOUND` (422), picklist without options (400), system object and `Name` field protection (`BUILTIN_*` 403), idempotent `seed-builtin`, discovery (`/objects`, `/objects/:apiName/schema`, `OBJECT_INACTIVE`), non-UUID ids -> 404, 401/403 on all 13 admin routes and 401 on discovery. Covers here (T10a, ADR-0001 D28, S23, S24, S27): the fixture agent is 403 `missing capability setup:manage` (anonymous 401) on all 13 admin routes with denied writes changing nothing, and may use discovery; tenant isolation (globex cannot read, patch, disable, add fields to or discover acme's objects, the same api name is free in both and independent, a token of one tenant is 401 on the other host); Category, Customer, Product and Order exist in BOTH seeded tenants with their own ids, `permissionResource` (`categories`, `customers`, `products`, `orders`), private OWD, the `Name` field and 4/7/12/6 fields, with Product.familyId pointing at Category; `seed-builtin` on a tenant without definitions (made by SQL) creates 4 objects and 29 fields once, is a no-op the second time, never overwrites an admin edit and puts back a field removed behind the API; a custom object holding a system resource key (`Customers`) is 409 and makes the seed 409 with nothing written; object and field input is validated with `errors[].pointer` before the database (types, blank/NUL/over-long text, api-name rules incl. 77/78 characters and reserved `Setup`/`Tab`/`App`/`Tool`, unknown members, non-object bodies, config rules, `isUnique` without `isIndexed`, default values against their own type, patch of immutable members); OWD default and edit; patch bumps `version`; disabled objects (fields listable, no new fields, `OBJECT_INACTIVE` vs `includeInactive=true|1`, inactive fields hidden by default); one audit row per definition change with actor and before/after snapshots and none for rejected writes; pagination bounds and malformed ids/keys (NUL, non-ASCII, 5000 characters) are 4xx, never 5xx. `rls_isolation` (module `definitions`) pins, for `object_definitions`, `field_definitions` and `custom_object_record_audit` (migration `0011`): FORCE RLS with the policy pair and `tenant_id NOT NULL`, the exact app-role grants (SELECT/INSERT only, column-level UPDATE of label/plural_label/description/owd/is_active/version on objects and label/display_order/config/is_active on fields, no DELETE, audit append-only), per-tenant visibility incl. the seeded system objects in both tenants, cross-tenant writes and foreign-key pointers rejected, and the CHECKs mirroring the TS rules (api-name regexes, `__c` only on custom objects, field kinds, unique needs indexed unless lookup, OWD values, reserved capability keys, duplicate names and capability keys). The pure rules (api names, the eight field-type strategies' config and value validation, the builtin dataset) are unit tests in `vantegrate-core-metadata`.


## `navigation_admin_rust`

Navigation admin API (T34 = T11c, ADR-0001 D40; no TS baseline): `/api/v1/admin/navigation` behind
`setup:manage`: gate (401/403, nothing written), create/edit/disable/enable apps and tabs (system
apps included, no DELETE), grants to every `setup:manage` set on a new app or component tab (no
back-fill, none for object tabs), immutable slugs (400 naming the member), duplicates (409),
`objectApiName` unknown/inactive (422), full-list reorder (422 `INVALID_ORDER`, order unchanged) and the
`setup_audit_trail` row per accepted change (none for a refused or no-op request). The tests share
one tenant's app list, so `run-rust.sh` runs the suite with `--test-threads=1`; each test sweeps the
`na-*` rows it created (superuser SQL) before and after. Needs `TENANCY_BASE_URL`,
`TENANCY_ADMIN_DATABASE_URL`, `CONTRACT_USERNAME` and `CONTRACT_PASSWORD`. The audit table's RLS and
append-only grants are pinned in `rls_isolation::setup_audit`.

## `records_rust`

`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` (superuser, test-side only, every query filters the tenant or a record id), `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`; runs against the MAIN server. Each test creates its own custom object (and the users and permission sets it needs, registered through the admin API), so tests are independent and parallel. The shared `api_contracts::records` tests (TS and Rust, 4) cover routes 17-21 on the system object `Customer` (on the TS baseline a custom object cannot take records: its schema demands `Name__c` while the service canonicalizes the key to `Name`): create/read/patch (incl. the equal-value no-op)/delete/restore with `RECORD_ALREADY_DELETED` and `RECORD_NOT_ACTIVE_DELETED`, `UNKNOWN_FIELD`/`RESERVED_FIELD`/`EMPTY_PATCH`/`VALIDATION_ERROR`, unknown and malformed record ids (`RECORD_NOT_FOUND`) and 401 on all five routes; the adapter method `records_actor` returns the admin token on TS and, on Rust (capabilities come from permission sets, S21), a fresh registered user holding the four actions on the object (the fixture admin stays untouched: `auth_rust` counts its permissions). Covers here (T10b, ADR-0001 D29, S21, S24, S27): `access` (the capability of every action: a user with only `read`, `create`, `edit` or `delete` passes exactly its own routes and is 403 on the others, restore needs `delete`, `setup:manage` and a grant on another object do not help, 401 without a session; owner-only visibility: a peer holding every action but no bypass gets the same 404 `RECORD_NOT_FOUND` as for a missing id on get/patch/delete/restore, `view_all` reads but cannot write, `modify_all` reads and writes without changing the owner, a deleted record stays invisible; tenant isolation: another tenant's object and, with the same api name, its record ids are 404 on every route and the row belongs to one tenant), `rules` (every field kind rejects its bad values and accepts its good ones on create and patch with `/data/<field>` pointers and nothing stored, several errors are all reported, defaults, required and `null` clearing, `Tx`/`Tx__c`, unique fields incl. its own value, case, deleted/restored records and `DUPLICATE_VALUE`, 16 parallel creates and 8 parallel patches of one unique value yield exactly one winner and no duplicate row, lookups in the same tenant only and a create/delete race without 5xx, malformed bodies/NUL/ids/api names are 4xx with problem+json and store nothing) and `lifecycle` (soft delete keeps the row and the last editor, restore records its actor, a disabled object has no usable records, exactly one audit row per create/update/delete/restore with full snapshots, actor and object version and none for rejected writes or no-op patches, `?fields=` projection with `INVALID_FIELD`/`INVALID_FIELDS_LIMIT`, Order records are 422 `ORDER_BRIDGE_PENDING` with nothing stored while the capability is still checked first). `rls_isolation` (module `records`) pins migration `0012`: FORCE RLS with the policy pair and `tenant_id NOT NULL`, the exact app-role grants (SELECT/INSERT, column-level UPDATE of `data`, `last_modified_by`, `updated_at`, `deleted_at` only, no DELETE), per-tenant visibility and write checks, the composite foreign keys to the object and the owner and the JSON-object CHECK. The pure rules (payload keys, defaults, validation, patch merge, projection) are unit tests in `vantegrate-core-metadata` (`records`).

### Visibility, shares and sharing rules (T9d, in `records_rust`)

Same environment as above; the modules `visibility`, `sharing` and `sharing_rules` (ADR-0001 D30, S24, ADR-0002 option C). Shared `api_contracts::sharing` (TS and Rust, 2 tests) covers routes 19-26 where the shapes allow (the adapter hides the criteria shape, the TS 200-with-error-body for a missing rule and the TS 500 for a share with an unknown user). Rust-only: `visibility` (a manager, direct or indirect, reaches the records a subordinate owns on get/patch/delete/restore while the same role, a sibling role, a subordinate, an unrelated role and a user without a role do not, and nobody below reaches the manager's; OWD `private`/`public_read`/`public_read_write` x a stranger incl. changing it back; `view_all` reads but never writes, `modify_all` does both; moving a role changes visibility at once; every invisible record is the same 404 `RECORD_NOT_FOUND`), `sharing` (read vs edit shares on every write route, revocation, `SHARE_ALREADY_EXISTS`/`SHARE_NOT_FOUND`/`UNKNOWN_TARGET`, who may share: owner, `modify_all`, `setup:manage` without object grants; others 403 when they see the record and 404 when they do not, validation and malformed ids never 5xx, parallel shares of one user yield one winner, shares survive a soft delete), `sharing_rules` (criteria evaluated in the visibility query: matching, a changed or cleared field loses/regains access, `active` and update/delete, `read` vs `edit`, `role` (that role and the roles above) vs `role_and_subordinates` (above and below) targets, ~30 injection attempts (quotes, operators, nested JSON, unknown/NUL fields) are all 400 `VALIDATION_ERROR` and values with quotes or `%` match only literally, the `setup:manage` gate, rule ids scoped to their object and tenant, `UNKNOWN_TARGET` for other tenants' users and roles, malformed bodies). `rls_isolation` (module `sharing`) pins migration `0013`: FORCE RLS with the policy pair, the exact app-role grants (no UPDATE on shares, column-level UPDATE on rules), tenant isolation, the unique pair and the shape CHECKs and composite foreign keys. The pure criteria rules are unit tests in `vantegrate-core-metadata` (`sharing`).

T23 (S29, odd L68, ADR-0001 D29/D30 updates), module `hierarchy`: a manager above a user reaches, at the SAME level, a record manually shared with that user or matched by a rule that targets them (a read share never lets the manager edit; an edit share does), while the user's peers, the superiors of the peers and the peers' subordinates do not; a lookup to a record the caller cannot read is the same 422 `LOOKUP_TARGET_MISSING` (same detail and pointer) as a missing one, accepted after a share or with `view_all`; 320 parallel rule creates leave exactly 300 and the rest `RULE_LIMIT_REACHED`; create, update and delete of a rule write one `custom_object_record_audit` row each (`target_type` `sharing_rule`, actor, old/new snapshots, none for a refused write); a rule keeps working when the key of its target role is changed in SQL (stored by role id) and then returns the new key; the fixture admin holds all six actions on `categories`, `customers`, `orders` and `products`.

### List route (T10c, in `records_rust` and `api_contracts`)

Same environment as above; modules `list_visibility`, `list_filters` and `list_paging` (ADR-0001 D31, S24, S29). Shared `api_contracts::records_list` (TS and Rust, 3 tests) covers the cursor envelope (newest first, `nextCursor`, the legacy `{items,total,page,pageSize}` envelope), filters / `q` / `fields` and the stable error codes. Rust-only: `list_visibility` (every listing, total and cursor page shows exactly what the visibility predicate allows; shares, rules and OWD widen a list like a read; `read` capability and active non-Order object; cross-tenant isolation for the same apiName), `list_filters` (every operator of every field kind, bad filters 422 with the TS codes and nothing half done, the `filterLogic` tree and its errors, `q` escaping of `%`, `_` and `\`, `fields`, hostile input never a 5xx or SQL error) and `list_paging` (cursor pages cover every row once, sorts with NULLs last, sort-key checks, forged or mismatched cursors 400, legacy envelope, bad paging parameters, page stability under concurrent creates and deletes). Unit tests of the pure rules live in `vantegrate-core-metadata` (`list`) and of the generated SQL (nothing from the request in the text, everything bound) in `vantegrate-core-store` (`list_records`).

Perf probe (manual, not a committed test): seed ~20k records with ONE `INSERT ... SELECT generate_series(...)` into a throwaway database, enable `auto_explain` (`session_preload_libraries`, `auto_explain.log_analyze`) on it, query as a non-admin, and compare with the 180 ms `custom_records` p99 SLO (`docs/architecture/05-latency-testing-ops.md`); results are in ADR-0001 D31. Wrap every command in `perl -e 'alarm N; exec @ARGV' ...`, start servers only in the background and kill them afterwards.

T26 (module `fls`): `Name` is readable without a grant but not writable, the schema needs object `read` (403) unless the caller holds `setup:manage`, and a `setup:manage` holder only through a group gets new fields by default. T28: schema order 404/403/`OBJECT_INACTIVE` (an inactive object is 403 to callers without access), builtin `Customer` keeps `Name` readable and other fields closed, an invisible record never leaks its `Name`, and a view may name `Name` without a field grant.

T29 (module `fls`): a new object gives every set holding `setup:manage` full object access (creating, editing, listing, deleting and reaching another administrator's records); a user without it, or a set that gains it later, gets 403. `access` and `list_visibility` prove that `setup:manage` is no record capability with such a late administrator.

### Saved list views (T10d2, module `views` of `records_rust`)

Per-user views under `/api/v1/objects/:apiName/views` (ADR-0001 D33): defaults, flat filters stored as an `and` tree, newest change first, one default per (user, object) with the previous one demoted (its version moves), `ETag`/`If-Match` (stale, weak, malformed tags -> 412 and nothing changes; `*` and tag lists match), another user's or another object's view -> 404, object `read` required (403 on every route), every 422 case with its code and pointers on POST and PATCH storing nothing, and responses dropping columns, sort keys and filter leaves on fields the caller cannot read while the stored entries stay. T27 adds the 100-views-per-(user, object) limit (409 `VIEW_LIMIT_REACHED`, per user and object, nothing stored or demoted), 16 concurrent default POSTs on a fresh pair (201/409, exactly one default), unreadable == missing byte for byte, and a hand-edited row narrowed without leaks. `api_contracts::views` holds the CRUD shapes and the `VIEW_*`/`OBJECT_NOT_FOUND` codes both targets share. `rls_isolation::views` pins migration 0014 (policy pair, exact grants, isolation, composite FKs, shape CHECKs, one default) and the store (demotion, version bumps, scoped delete).

### Field-level security (T10d1, module `fls` of `records_rust`)

Same environment as above (ADR-0001 D32, S28, S29). Fail-closed like Salesforce: a field is readable only with `<resource>.<field>:read` or `:edit`, writable only with `:edit`; `view_all`/`modify_all` never bypass it. Each test builds its own object (`A`, `B` text, `Qty` indexed number) with a record and users that differ only by field grants. Covered: a none/read/edit matrix over GET, list projection, filter, sort, `q`, create, patch and the schema route (`editable` flag); an unreadable field answers exactly like an unknown one on `?fields=`, filters, `filterLogic` leaves and sort (same code, no existence leak) and `q` never looks in it (nor matches everything when no readable text field exists); `403 FIELD_PERMISSION` with `/data/<field>` pointers for non-editable writes with nothing stored (also for a no-op value); a required field without default that the user cannot edit rejects the create (Salesforce); a user with object capabilities and no field grant sees `data: {}` plus the system fields; a `Tx__c` grant equals a `Tx` grant; the fixture admin holds read+edit on the 29 builtin fields.

Field creation (module `field_access` of `custom_objects_rust`): a new field and a new object's `Name` give `read` + `edit` to every set holding `setup:manage` (S29); `fieldAccess` names more sets (`edit` implies `read`, overrides the default for the same set, is audited), and bad entries are 400/404 with nothing created. Because every field created by any test also lands in the `system_administrator` set, the pinned administrator capability counts (`auth_rust`, `rls_isolation`) count only the setup and builtin-object resources.

Fixtures: since fail-closed FLS, the `records_rust` helper `grant_on` also grants `read` + `edit` on every field the object has at that moment (read from SQL), so the other modules, which test capabilities and visibility, keep their meaning; a field added after the grant needs another `grant_on`. The shared `api_contracts` adapter does the same for `records_actor` (Rust only) and `assert_schema_fields_without_field_grants` states the one shared-test difference: a custom object's schema is empty for a caller without field grants on Rust and complete on TS (fail-open). `rls_isolation` pins the fixture admin at `1 + 4*6 + 2*29` effective capabilities (T23 had `1 + 4*6`; +58 = read and edit on 29 builtin fields).

## `orders_rust`

Orders (T57, ADR-0001 D47, S27, S33) over HTTP (`TENANCY_BASE_URL`, `TENANCY_ADMIN_DATABASE_URL` for ledger/stock reads by the ids the test made, `CONTRACT_USERNAME`/`CONTRACT_PASSWORD`). Every test makes its own customer and products, so the tests run in parallel on `acme`/`globex` and never assume absolute counts. Modules: `create` (lines, `ORD-YYYY-NNN` numbering per tenant and year, price snapshot, totals, validation that stores nothing, read-only `orderNumber`/`status` on create and PATCH, list, tenant isolation), `transitions` (each valid and each invalid transition, audit rows, unknown actions), `stock` (confirm with ledger rows, shortage 409 changing nothing, cancel/rollback restore, draft cancel/ship/deliver do not move stock, concurrent confirms never oversell), `lines` (`add-item`/`remove-item`, draft only, `ORDER_EMPTY`, concurrent line edits), `access` (404 for an invisible order on every action, the step grants, `orders:edit` for the lines and `orders:modify_all` for rollback, field security with `orderNumber` always readable), `steps` (a grant per step, `steps` in the order, dispatching what one sees), `read_only` (who holds only the ready read-only sets opens Sellium and Arconte and is refused by every changing route listed in `fixtures/sellium_arconte_routes.txt`).

## `auth_limits`

`LIMITS_BASE_URL` = the second server (default S18 limits, `TRUSTED_PROXIES=127.0.0.1`),
`CONTRACT_USERNAME`/`CONTRACT_PASSWORD`. Every test picks its own client
IP through `X-Forwarded-For`, so they do not share a per-IP window. Covers (ADR-0001 D15/D16): the
11th attempt per IP in a minute -> 429 problem+json `RATE_LIMITED` with `Retry-After`; successes
count and do not reset the IP window; the 6th attempt after 5 failures per email+tenant -> 429 (also
for unknown emails, case-insensitive, other tenant/email independent); a locked account refuses the
correct password; a success clears the email failure counter; 30 parallel wrong-password logins for one email (distinct forwarded IPs) give exactly 5 x 401 and the rest 429 (the slot is reserved before the password check), and 30 parallel logins from one IP give 10 x 401 and the rest 429; over-long login email/password -> 400 and never a limiter key (D18); rightmost-untrusted `X-Forwarded-For`
(a forged leftmost value does not change the bucket); register is 403 for a valid login without `setup:manage` (the fixture agent; D16).
The 31st `POST /auth/refresh` per IP in a minute -> 429 `RATE_LIMITED` + `Retry-After` (valid or not, before the token is touched; separate from the login budget; ADR-0001 D15/D17). In-process unit tests (no database, no server) pin the slot refund when a login ends in a 5xx after reserving it (`vantegrate-core-api` `auth`, `vantegrate-core-auth` `rate_limit`), the fail-closed 500 problem+json when `ConnectInfo` is missing (never a shared `0.0.0.0` bucket), and JWT `nbf` (`jwt`).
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
