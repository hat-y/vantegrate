# ADR-0001: Deliberate contract differences between the TS baseline and the Rust API

- Status: accepted
- Date: 2026-12-03
- Scope: `backend/` (Rust, Axum) vs `braviktools-back@3ab369b` (Fastify). Route scope: `docs/contracts/ts-baseline-routes.md`.

## Context

The Rust backend is a greenfield rewrite with a single cutover and a clean seed (no data migration). The TS baseline is single-tenant, mixes `bigserial` and UUIDv4 IDs, and returns a custom error envelope. `AGENTS.md` requires tenant isolation through RLS, UUIDv7, RFC 9457 errors and generated contracts. A plain 1:1 port is therefore impossible, and the conformance suite (`backend/tests/api_contracts/`) must know which differences are intended so that it does not report them as regressions — or miss real ones.

## Decision

Everything not listed here keeps the TS behavior: paths after the prefix, methods, request bodies, response field names and shapes, status codes on success, pagination and filter semantics.

| # | Area | TS baseline | Rust | How the conformance suite treats it |
|---|---|---|---|---|
| D1 | Prefix | `/api/...` | `/api/v1/...` for every business route; `/health`, `/livez`, `/readyz` unversioned at the root | The suite maps `/api/<x>` to `/api/v1/<x>` through one per-target path function |
| D2 | Errors | `{statusCode, error, message, code, issues?}` | `application/problem+json` (RFC 9457): `type`, `title`, `status`, `detail`, `instance`, `traceId`, `errors[]`, plus the TS `code` kept as an extension member | Assert status and `code` on both targets; assert problem+json shape only on Rust |
| D3 | IDs | `bigserial` and UUIDv4 | UUIDv7 everywhere | Assert "is an ID of the target's format", never literal values; Rust IDs must be UUID version 7 |
| D4 | Tenancy | none | Every table has `tenant_id UUID NOT NULL` with `FORCE ROW LEVEL SECURITY`; each request runs in a transaction with `SET LOCAL app.tenant_id` | Rust-only isolation tests (`backend/tests/rls_isolation/`): two tenants, zero cross rows |
| D5 | Tenant resolution | n/a | The tenant comes from the request host subdomain (`sapsa.vantegrate.com`, `sapsa.localhost:3000`); login body is `{email, password}` (TS uses `{username, password}`). Host parsing fails closed: one optional trailing dot, optional numeric port (1-5 digits), no bracketed IPv6; repeated or non-UTF-8 `Host` headers and an absolute-form request target whose host names a different tenant than `Host` resolve no tenant (`TENANT_NOT_FOUND`) | The adapter builds the login body per target; Rust-only tests: same credentials on another subdomain fail with 401; `tenant_resolution` host/absolute-form cases |
| D6 | Users | global `users` | One user belongs to exactly one tenant; email is unique per tenant, case-insensitive (`UNIQUE (tenant_id, lower(email))`) | Rust-only |
| D7 | JWT claims | `sub`, profile/permissions | Adds `tenant_id`, `profile_id`, `org_slug` (doc 04); a token is rejected on a host whose tenant differs from its `tenant_id` | Rust-only |
| D8 | Timestamps | mixed | `TIMESTAMPTZ`, serialized as ISO-8601 UTC | Assert parseable ISO-8601 with offset on both |
| D11 | Malformed HTTP | Fastify answers its own JSON error envelope for unparsable requests | A request hyper cannot parse (garbage request line, `Content-Length: abc`, header block beyond hyper's internal buffer) is rejected **inside hyper's HTTP/1 parser, before any tower service or middleware runs**: the answer is a bare `400` (or `431`) with an empty body, `Content-Length: 0`, `Connection: close`, no `application/problem+json`, no `traceId`/`x-request-id`. axum/hyper expose no hook for it; replacing the parser is out of proportion. Every error produced by our own code, including router 404/405, timeouts, size limits and panics, is problem+json. Observed against hyper 1.13 | Rust-only `http_hardening` tests pin the actual bare-`400` behavior (and that nothing leaks); never asserted on the TS target |
| D12 | Resource limits | none | Handler timeout 30 s -> `408 REQUEST_TIMEOUT`; body over 1 MiB (declared `Content-Length` or streamed) -> `413 PAYLOAD_TOO_LARGE`; header names+values over 16 KiB -> `431 REQUEST_HEADER_FIELDS_TOO_LARGE`; panic in a handler -> generic `500 INTERNAL_ERROR`. All problem+json, all configurable (`REQUEST_TIMEOUT_MS`, `MAX_BODY_BYTES`, `MAX_HEADER_BYTES`) | Rust-only (`http_hardening`, `core-api` hardening tests) |
| D10 | Refresh reuse | Reuse of a rotated refresh token returns 401, but the family revocation is rolled back with the failing transaction, so the newest token keeps working (bug) | Reuse returns 401 **and** revokes the whole family in a committed write: the newest token of that family also stops working | Shared test asserts the 401; a Rust-only test asserts the newest token is rejected afterwards |
| D13 | `GET /api/v1/auth/me` (temporary, until T9) | `{user:{username, role_key, displayName, permissions[]}}` with `role_key` from `roles` and `permissions` sorted | `{user:{email, displayName, role_key, permissions}}`: `email` replaces `username` (S17, D5); until RBAC lands (T9) `role_key` is `null` and `permissions` is `[]`. T9 fills both and removes the temporary part of this row | Adapter `assert_me_user`: TS asserts a non-empty `role_key`; Rust asserts `null` / `[]` (update it in T9) |
| D14 | Login/logout details | Login finds a user by `username`; an inactive user is not a concept; logout reads the refresh token from the JSON body only | Login finds the user by `lower(email)` inside the Host's tenant; an inactive user (`is_active = false`) answers like an unknown email (401 `UNAUTHORIZED`, same body) and always costs one argon2 verification (dummy hash for unknown/inactive). Logout keeps the TS body-only contract and revokes the whole family of the presented token inside the Host's tenant; a token of another tenant is invisible (RLS) and answers `200 {ok:true}` without revoking anything. Every 4xx body, including `VALIDATION_ERROR` for a missing/empty member or a body that is not valid JSON, is problem+json with `errors[].pointer` (e.g. `/email`) | Shared tests assert status, `code`, cookies; Rust-only `auth_rust` asserts tenant behavior |
| D9 | Money | integer cents | integer cents (`BIGINT`) plus ISO-4217 `currency_code` where money appears | Assert cents on both; `currency_code` only on Rust |

Unchanged on purpose: cookie names and flags (`vantegrate_session`, `vantegrate_refresh`, `HttpOnly; Secure; SameSite=Lax; Path=/`), access TTL 15 min, refresh rotation by family, argon2id password hashes (PHC strings), and the n8n provider bearer/HMAC semantics.

## Consequences

- The frontend BFF must change its base path (D1) and error parsing (D2) at cutover — tracked as T13.
- Every HTTP-level difference is centralized in the suite's target adapter (path mapping, error normalization, ID format), so a test body never branches on the target.
- Adding a difference requires amending this ADR first.
