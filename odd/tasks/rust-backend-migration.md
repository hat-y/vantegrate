# Rust backend migration + Vantegrate monorepo bootstrap

Port `~/projects/braviktools-back` (Fastify + Drizzle) to Rust (Axum) inside this monorepo, bring `~/projects/VantegrateCoreApp` into `apps/web`, and verify every slice with a black-box conformance suite. Rules: `AGENTS.md`, `DESIGN.md`, `docs/architecture/01-05`.

## Specs

- **S1** Sync sources before touching them: "antes de tocar cada cosa hacete un git pull de ambos por las dudas."
- **S2** Verifiable progress: "la idea es poder ir probando y teniendo una manera de verificar lo que realmente funciona y demas." Every slice is done only when its black-box HTTP conformance tests (BASE_URL) pass against Rust, plus RLS isolation tests, plus the frontend e2e for that area.
- **S3** Backend strategy: "Greenfield: Rust nuevo, cutover único".
- **S4** Data: "No, se puede arrancar con seed limpio". Schema designed from scratch with `tenant_id`, UUIDv7, RLS; no ID mapping.
- **S5** Frontend import: "Copia limpia" and "Copia tal cual, reordenar en tareas aparte". The copy is identical to the source and its checks are the baseline before any reorganization.
- **S6** Client modules (orders, chat/console/bridge, assistant-runtime, comparator, arconte): "Portarlos a Rust al final"; their location (core crate vs `vantegrate-custom`): "Depende del módulo, lo vemos en cada uno".
- **S7** Sellium: "Un producto propio que va en core".
- **S8** Generic components now in `src/custom/` (AppLauncher, Modal, entity, forms, ResponsiveTable, navigation, tabs): "Revisar uno por uno conmigo".
- **S10** Tenant resolution at login: "Por subdominio (sapsa.vantegrate.com)".
- **S11** Users: "No: un usuario, un tenant".
- **S12** Login: "Email + password".
- **S13** Refresh reuse: "Revocar toda la familia (correcto)".
- **S9** Core/custom decisions are asked, never assumed: "Acordate de que esta core y demas, eso anda preguntandome asi lo hacemos bien".

## Tasks

| ID | Specs | Task | Route | Commit |
|---|---|---|---|---|
| T1 | S1, S5 | F0a: `git init`, commit existing docs baseline | inline | 51fcd60 ✅ |
| T2 | S5 | F0b: copy frontend tracked files as-is to `apps/web/`, record source commit, run baseline checks (typecheck, lint, test) | inline | 93c82c9 ✅ (L7) |
| T3 | S3 | F0c: Cargo workspace skeleton (`vantegrate-core-{types,auth,store,metadata,api}`, `vantegrate-custom`) + CI filtered by paths | inline | d781b30 ✅ (L9) |
| T4 | S2 | F1a: TS baseline — do not touch TS; record known failures (L10) | inline | no commit ✅ (L11) |
| T5 | S2, S3, S10, S11 | F1b: contract scope (endpoints the frontend consumes) + ADR-0001 deliberate diffs (RFC 9457, UUIDv7, `/api/v1`, tenant from JWT) | inline | 03d45ca ✅ (L12) |
| T6 | S2 | F1c: conformance suite harness (`backend/tests/api_contracts/`, BASE_URL) green against TS | worker | 459183f ✅ (L13, L14) |
| T7 | S2, S4 | F2: Rust foundations (config, RFC 9457, TenantContext + `SET LOCAL`, SQLx migrations with RLS, seed with 2 tenants, health) + `rls_isolation` tests first | | |
| T8 | S2 | F3: auth (login, refresh rotation, logout, me, argon2, same cookies) | | |
| T9 | S2 | F4: RBAC (roles, permission sets, groups, muting, sharing, `/permissions/:profile`, `/setup/*`) | | |
| T10 | S2 | F5: metadata engine slices (definitions → records CRUD → filters/cursor → views → audit) | | |
| T11 | S2 | F6: navigation from DB (`meta_apps`, `meta_tabs`) | | |
| T12 | S6, S7, S9 | F7: client modules, core vs custom decided per module with the user | ask | |
| T13 | S2 | F8: frontend adaptation (typeshare types, problem+json, `/api/v1`, e2e against Rust) | | |
| T14 | S7, S8, S9 | Frontend core/custom reorganization, reviewed one by one with the user | ask | |
| T16 | S2 | Fix the 35 pre-existing `apps/web` lint errors, then make lint a CI gate in `.github/workflows/web.yml` | inline | |
| T17 | S2 | Harden the conformance harness per review advisories L14 (client timeout, process-group kill, percent-decode edge, named TTL constants, problem+json strictness vs ADR D2) | inline | |
| T15 | S3 | F9: cutover checklist (conformance 100%, RLS, e2e, clippy, cargo test, typeshare --check, staging rehearsal) | | |

## Log

- **L1** (user, original request): "Necesito que hagamos una lectura de lo que tenemos en este proyecto asi sabemos como vamos a trabajar. Lo necesario es armar un plan. Ahora que backend tenemos pensado ir agarrando para rust es basicamente ~/projects/braviktools-back/ si no me equivoco, pero ahora vayamos planeando lo que agarramos y como lo transformos, ya que la idea es poder ir probando y teniendo una manera de verificar lo que realmente funciona y demas. El frontend es ~/projects/VantegrateCoreApp/ por cierto antes de tocar cada cosa hacete un git pull de ambos por las dudas."
- **L2** (user decisions): strategy "Greenfield: Rust nuevo, cutover único"; data "No, se puede arrancar con seed limpio"; frontend "Copia limpia"; client modules "Portarlos a Rust al final".
- **L3** (user): "Dale si me gusta como lo planteamos. Acordate de que esta core y demas, eso anda preguntandome asi lo hacemos bien te parece? asi hacemos bien el plan?"
- **L4** (user decisions): Sellium "Un producto propio que va en core"; copy "Copia tal cual, reordenar en tareas aparte"; generic components "Revisar uno por uno conmigo"; backend client modules "Depende del módulo, lo vemos en cada uno".
- **L5** (evidence): braviktools-back `main` == `origin/main` at 3ab369b; `pull` blocked by user's uncommitted `infra/n8n/workflow-sellium.json` + untracked `workflow-preview-vantos.json` (left untouched). VantegrateCoreApp up to date at d41c18c. TS tests failing at HEAD: `tests/unit/modules/orders/orders.test.ts:231`, `tests/unit/roles/hierarchy.test.ts:29`.
- **L6** (evidence): frontend core/custom mixing — Sellium code in `src/core/` (`navigation/sellium.ts`, `pages/sellium/`, `components/sellium/comparator`, `setup/components/ChatFoldersPage`, `registry/registry.custom.ts`); generic components in `src/custom/`. Frontend uses npm; monorepo docs assume pnpm.
- **L7** (evidence, T2 baseline): `apps/web` = 699 tracked files of VantegrateCoreApp@d41c18c (incl. force-tracked `.impeccable/`, `.codegraph/.gitignore`). `npm ci` 0, `typecheck` 0, `vitest` 172 files passed / 1 skipped (1730 tests passed, 1 skipped), `eslint` exit 1 with 73 problems (35 errors, 38 warnings) — identical count in the source repo, so pre-existing, not caused by the copy. Nested `apps/web/.github/workflows/deploy.yml` will not run from the monorepo (T3).
- **L8** (user decision, T3): install Rust with "mise, versión fijada en el repo". Environment: no Docker; local Postgres 17 (brew) running on :5432 for test databases.
- **L9** (evidence, T3): `mise.toml` pins `rust 1.100.1` (clippy, rustfmt). Side effect: bare `mise install` also installed the user's global tools (flutter 3.44.6, java) and failed on `npm:@salesforce/cli` (sigstore TUF fetch "bad protocol version"); use `mise install rust` and `MISE_AUTO_INSTALL=0` from now on. Workspace with 6 crates: `cargo fmt --check` ok, `clippy -D warnings` ok, `cargo test` ok (0 tests), binary runs. CI: `.github/workflows/web.yml` (Node 24, typecheck + test; lint deferred to T16; production Dockerfile uses node 20) and `backend.yml` (mise-action, fmt, clippy, test) filtered by paths; neither has run on GitHub yet (no remote).
- **L10** (user decisions): failing TS tests "No tocar TS; anotarlos como fallas conocidas"; uncommitted n8n changes in braviktools-back "Hacé stash antes de cada pull y después restauralo". Native review of d781b30..4743336 approved (lineage review-1abb2b900f5efb35); advisory R1-001 (workflow permissions) fixed in 639496d; R3-001 (mise-action discovering root `mise.toml` from `backend/`) stays open until CI first runs. The verbatim import commit 93c82c9 (106k lines) was not natively reviewed: it is byte-identical to VantegrateCoreApp@d41c18c (L7).
- **L11** (evidence, T4): braviktools-back@3ab369b against a throwaway DB on local Postgres 17 (created, migrated, dropped): migrations ok, `vitest` 177 files passed / 3 skipped, 1776 tests passed / 15 skipped / 1 todo, exit 0. **No failing tests**: the "2 failing tests" in L5 came from a stale explorer claim and are retracted. Skipped: perf/EXPLAIN benches behind env flags, `owner_id` on dropped `customers`, a view-preferences partial unique index, the filter-tree route wiring behind `FEATURE_FILTER_TREE_ENABLED`, an inbound-batcher in-flight case, categories by slug (not implemented), and one bridge `it.todo`. Pull procedure per L10 worked (stash -u, pull, pop; user changes intact).
- **L12** (evidence + user decisions, T5): route inventory `docs/contracts/ts-baseline-routes.md` = 153 routes (T7 3, T8 6, T9 35, T10 25, T12 84), dumped from a throwaway migrated DB. ADR `docs/adr/0001-rust-api-contract-differences.md` lists D1-D9. Note for T11/T13: `/api/setup/*` and `/api/permissions/:profile` are Next BFF handlers in `apps/web/src/app/api/`, not backend routes. Context backstop reached: next multi-step units are delegated.
- **L13** (evidence, T6): worker built `backend/tests` (`vantegrate-integration-tests`) with the target adapter `api_contracts/adapter.rs` (ADR D1-D3 + login body) and 16 tests (3 foundations, 13 auth); `scripts/contracts/run-ts-baseline.sh` (throwaway DB, migrate, seed, TS server, suite, cleanup). Parent re-ran: runner exit 0, 16 passed; fmt/clippy/test green (16 ignored without server); no leftover DBs; no target branching in test bodies. TS facts not in ADR-0001: login body is `username` (not email); wrong password -> 401 `UNAUTHORIZED`; Zod failures -> 400 `VALIDATION_ERROR`; `/me` = `{user:{username, role_key, displayName, permissions[] sorted}}`; logout with unknown token -> 200 `{ok:true}`; refresh reuse returns 401 but the family revocation is rolled back (TS bug), so it is not asserted in the shared test.
- **L14** (review, T6): native review of 639496d..459183f approved (lineage review-5d82a4169b547f9a, lenses resilience/readability/reliability). Advisories (non-blocking): R2-001/R2-002 bare `900` TTL literals and refresh Max-Age lower bound only; R2-003 runner perl alarm undocumented; R3-001 `assert_error` uninformative on non-JSON and requires `errors[]` + `traceId` on Rust; R3-002 `percent_decode` skips an escape at end of string; R3-003 auth tests share one seeded user in parallel; R4-001 reqwest client without timeout; R4-002 trap kills only the tsx PID (orphan node child may hold port 3917). Tracked as T17.
- **L15** (user decisions, T7/T8): login "Email + password" (ADR D5 amended: body `{email, password}`); refresh reuse "Revocar toda la familia (correcto)" (ADR D10 added).
- **L16** (evidence, T7): worker delivered core-api (typed config, JSON logs + request_id, RFC 9457 for every error incl. router 404/405, Host-subdomain tenancy -> `TENANT_NOT_FOUND` 404, `/health` `/livez` `/readyz`), core-store (`Store::begin_tenant` with parameterized `set_config(..., true)`, UUIDv7 in Rust), migrations 0001-0003 (`tenants`, `users` with `UNIQUE (tenant_id, lower(email))`, ENABLE+FORCE RLS), non-superuser role `vantegrate_app`, seed acme/globex with the same email. RED: 6/7 RLS tests failed before policies; second RED: doc 03's RESTRICTIVE-only policy denies every row, fixed with a PERMISSIVE `allow_all` base + RESTRICTIVE `tenant_isolation`. Parent re-ran `run-rust.sh`: rls_isolation 7/7, tenant_resolution 4/4, contract foundations 3/3; fmt/clippy/test green; no leftover DBs. Open: doc 03 snippet is wrong (owned by core-leads); seed fixtures location; role provisioning for prod; CI unverified (no remote).
