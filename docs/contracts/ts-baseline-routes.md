# TS baseline route inventory

Source: `braviktools-back@3ab369b`, dumped with Fastify `printRoutes()` against a throwaway migrated database (HEAD and the global `OPTIONS *` omitted). 153 routes. This is the contract scope the Rust backend must cover before cutover (S3); deliberate differences live in `docs/adr/0001-rust-api-contract-differences.md`.

## T7 Foundations (3)

| Method | Path |
|---|---|
| `GET` | `/api/health` |
| `GET` | `/api/livez` |
| `GET` | `/api/readyz` |

## T8 Auth (6)

| Method | Path |
|---|---|
| `POST` | `/api/auth/login` |
| `POST` | `/api/auth/logout` |
| `POST` | `/api/auth/logout-all` |
| `POST` | `/api/auth/refresh` |
| `POST` | `/api/auth/register` |
| `GET` | `/api/auth/me` |

## T9 RBAC and sharing (35)

| Method | Path | Rust |
|---|---|---|
| `GET` | `/api/roles/tree` | T9b1: kept (`/api/v1/roles/tree`) |
| `GET` | `/api/roles/:key/permissions` | **dropped** (ADR-0001 D23: roles grant nothing) → router 404 |
| `PUT` | `/api/roles/:key/permissions` | **dropped** (ADR-0001 D23: roles grant nothing) → router 404 |
| `PUT` | `/api/roles/:key/parent` | T9b1: kept (D23: no `ADMIN_HAS_NO_PARENT`) |
| `POST` | `/api/permission-sets` | T9b2: kept (ADR-0001 D24) |
| `GET` | `/api/permission-sets` | T9b2: kept (ADR-0001 D24) |
| `GET` | `/api/permission-sets/:key` | T9b2: kept (ADR-0001 D24) |
| `PUT` | `/api/permission-sets/:key` | T9b2: kept (ADR-0001 D24) |
| `DELETE` | `/api/permission-sets/:key` | T9b2: kept (ADR-0001 D24) |
| `GET` | `/api/permission-sets/:key/assignments` | T9b2: kept (ADR-0001 D24) |
| `POST` | `/api/permission-set-groups` | T9c1: kept (ADR-0001 D26) |
| `GET` | `/api/permission-set-groups` | T9c1: kept (ADR-0001 D26) |
| `GET` | `/api/permission-set-groups/:key` | T9c1: kept (ADR-0001 D26) |
| `PUT` | `/api/permission-set-groups/:key` | T9c1: kept (ADR-0001 D26) |
| `DELETE` | `/api/permission-set-groups/:key` | T9c1: kept (ADR-0001 D26) |
| `POST` | `/api/permission-set-groups/:key/components` | T9c1: kept (ADR-0001 D26) |
| `DELETE` | `/api/permission-set-groups/:key/components` | T9c1: kept (ADR-0001 D26) |
| `GET` | `/api/permission-set-groups/:key/assignments` | T9c1: kept (ADR-0001 D26) |
| `POST` | `/api/objects/:apiName/records/:recordId|:id/shares` | T9d: kept (ADR-0001 D30) |
| `GET` | `/api/objects/:apiName/records/:recordId|:id/shares` | T9d: kept (ADR-0001 D30) |
| `DELETE` | `/api/objects/:apiName/records/:recordId|:id/shares/:userId` | T9d: kept (ADR-0001 D30) |
| `POST` | `/api/objects/:apiName/sharing-rules` | T9d: kept (ADR-0001 D30) |
| `GET` | `/api/objects/:apiName/sharing-rules` | T9d: kept (ADR-0001 D30) |
| `GET` | `/api/objects/:apiName/sharing-rules/:id` | T9d: kept (ADR-0001 D30) |
| `PUT` | `/api/objects/:apiName/sharing-rules/:id` | T9d: kept (ADR-0001 D30) |
| `DELETE` | `/api/objects/:apiName/sharing-rules/:id` | T9d: kept (ADR-0001 D30) |
| `GET` | `/api/users` | T9b2: kept (ADR-0001 D24) |
| `POST` | `/api/users/:id/permission-sets/:key` | T9b2: kept (ADR-0001 D24) |
| `PATCH` | `/api/users/:id/permission-sets/:key` | T9b2: kept (ADR-0001 D24) |
| `DELETE` | `/api/users/:id/permission-sets/:key` | T9b2: kept (ADR-0001 D24) |
| `POST` | `/api/users/:id/permission-set-groups/:key` | T9c1: kept (ADR-0001 D26) |
| `DELETE` | `/api/users/:id/permission-set-groups/:key` | T9c1: kept (ADR-0001 D26) |
| `PATCH` | `/api/users/:id/permission-set-groups/:key` | T9c1: **additive** Rust-only route (no TS counterpart; ADR-0001 D26): group membership expiration |
| `POST` | `/api/users/:id/muting-permission-sets/:key` | **dropped** (ADR-0001 D22: muting is group-scoped) → router 404 |
| `DELETE` | `/api/users/:id/muting-permission-sets/:key` | **dropped** (ADR-0001 D22: muting is group-scoped) → router 404 |
| `POST` | `/api/muting-permission-sets` | T9c2: kept (ADR-0001 D27): the group is named by key in `permissionSetGroupKey` (TS: `permissionSetGroupId` holding the key); one muting set per group |
| `GET` | `/api/muting-permission-sets` | T9c2: **additive** Rust-only route (ADR-0001 D27); optional `?permissionSetGroupKey=` |
| `GET` | `/api/muting-permission-sets/:key` | T9c2: **additive** Rust-only route (ADR-0001 D27) |
| `PUT` | `/api/muting-permission-sets/:key` | T9c2: **additive** Rust-only route (ADR-0001 D27): replaces label/description/mutes |
| `DELETE` | `/api/muting-permission-sets/:key` | T9c2: **additive** Rust-only route (ADR-0001 D27) |

Routes marked T9b2 use `email` instead of `username` and validate grants against the grant grammar, not a catalog (D24).

Additive Rust routes with no TS equivalent (T9b1, ADR-0001 D23): `POST /api/v1/roles`, `PATCH /api/v1/roles/:key`, `DELETE /api/v1/roles/:key`.

## T10 Metadata engine (25)

| Method | Path | Rust |
|---|---|---|
| `POST` | `/api/admin/custom-objects/seed-builtin` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `GET` | `/api/admin/custom-objects/objects` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `POST` | `/api/admin/custom-objects/objects` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `GET` | `/api/admin/custom-objects/objects/by-api-name/:apiName` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `GET` | `/api/admin/custom-objects/objects/:id` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `PATCH` | `/api/admin/custom-objects/objects/:id` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `POST` | `/api/admin/custom-objects/objects/:id/disable` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `POST` | `/api/admin/custom-objects/objects/:id/restore` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `GET` | `/api/admin/custom-objects/objects/:id/fields` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `POST` | `/api/admin/custom-objects/objects/:id/fields` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `PATCH` | `/api/admin/custom-objects/objects/:id/fields/:fieldId` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `POST` | `/api/admin/custom-objects/objects/:id/fields/:fieldId/disable` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `POST` | `/api/admin/custom-objects/objects/:id/fields/:fieldId/restore` | T10a: kept (`/api/v1/...`, `setup:manage`, ADR-0001 D28) |
| `GET` | `/api/objects` | T10a: kept (any session, ADR-0001 D28) |
| `GET` | `/api/objects/:apiName/records` | T10c: kept (`/api/v1/...`, `object/<resource>` read, visibility on every row/total/page, `filterLogic` always on, ADR-0001 D31) |
| `POST` | `/api/objects/:apiName/records` | T10b: kept (`/api/v1/...`, `object/<resource>` create, owner-only visibility stub, ADR-0001 D29) |
| `GET` | `/api/objects/:apiName/records/:recordId|:id` | T10b: kept (`/api/v1/...`, `object/<resource>` read (+ `?fields=`), owner-only visibility stub, ADR-0001 D29) |
| `PATCH` | `/api/objects/:apiName/records/:recordId|:id` | T10b: kept (`/api/v1/...`, `object/<resource>` edit, owner-only visibility stub, ADR-0001 D29) |
| `POST` | `/api/objects/:apiName/records/:recordId|:id/delete` | T10b: kept (`/api/v1/...`, `object/<resource>` delete, owner-only visibility stub, ADR-0001 D29) |
| `POST` | `/api/objects/:apiName/records/:recordId|:id/restore` | T10b: kept (`/api/v1/...`, `object/<resource>` delete, owner-only visibility stub, ADR-0001 D29) |
| `GET` | `/api/objects/:apiName/schema` | T10a: kept (any session, ADR-0001 D28) |
| `GET` | `/api/objects/:apiName/views` | T10d2: kept (`/api/v1/...`, object `read`, caller-scoped, FLS, ETag/If-Match, ADR-0001 D33) |
| `POST` | `/api/objects/:apiName/views` | T10d2: kept (`/api/v1/...`, object `read`, caller-scoped, FLS, ETag/If-Match, ADR-0001 D33) |
| `PATCH` | `/api/objects/:apiName/views/:id` | T10d2: kept (`/api/v1/...`, object `read`, caller-scoped, FLS, ETag/If-Match, ADR-0001 D33) |
| `DELETE` | `/api/objects/:apiName/views/:id` | T10d2: kept (`/api/v1/...`, object `read`, caller-scoped, FLS, ETag/If-Match, ADR-0001 D33) |

Routes 1-15 (T10a), 16 (T10c), 17-21 (T10b) and the views routes (T10d2) are implemented: the system objects Category, Customer, Product and Order exist in every tenant (S27); full record visibility (T9d) is in place and the list route 16 (T10c: query engine, cursor/legacy paging, sort, filters, `filterLogic`, `q`, `fields`) runs under it. Field-level security is fail-closed (T10d1) and saved views are per user with ETag/If-Match (T10d2, ADR-0001 D33); Order records (T12) are still open.

## T12 Client modules (84)

| Method | Path |
|---|---|
| `POST` | `/api/admin/products/:productId/media` |
| `GET` | `/api/admin/products/:productId/media` |
| `POST` | `/api/arconte/process` |
| `GET` | `/api/arconte/runs` |
| `GET` | `/api/arconte/runs/:runId` |
| `POST` | `/api/assistant-runtime-configs` |
| `GET` | `/api/assistant-runtime-configs` |
| `POST` | `/api/assistant-runtime-configs/published/personality` |
| `GET` | `/api/assistant-runtime-configs/:id|:botId` |
| `PATCH` | `/api/assistant-runtime-configs/:id|:botId` |
| `POST` | `/api/assistant-runtime-configs/:id|:botId/preview` |
| `POST` | `/api/assistant-runtime-configs/:id|:botId/publish` |
| `GET` | `/api/assistant-runtime-configs/:id|:botId/published` |
| `POST` | `/api/assistant-runtime-configs/:id|:botId/chat-test` |
| `POST` | `/api/assistant-runtime-configs/:id|:botId/chat-test-real` |
| `POST` | `/api/assistant-runtime-configs/:id|:botId/archive` |
| `POST` | `/api/assistant-runtime-configs/:id|:botId/duplicate` |
| `GET` | `/api/categories` |
| `GET` | `/api/core/products` |
| `POST` | `/api/core/products` |
| `GET` | `/api/core/products/:id` |
| `PATCH` | `/api/core/products/:id` |
| `DELETE` | `/api/core/products/:id` |
| `GET` | `/api/core/media/:id|:mediaId` |
| `DELETE` | `/api/core/media/:id|:mediaId` |
| `GET` | `/api/comparator/models/candidates` |
| `GET` | `/api/comparator/models/judges` |
| `POST` | `/api/comparator/models/validate` |
| `PATCH` | `/api/comparator/models/:modelId/role` |
| `POST` | `/api/comparator/runs` |
| `GET` | `/api/comparator/runs` |
| `GET` | `/api/comparator/runs/:id` |
| `POST` | `/api/comparator/runs/:id/judge` |
| `POST` | `/api/comparator/runs/:id/human` |
| `POST` | `/api/comparator/agent` |
| `POST` | `/api/comparator/agent/usage` |
| `POST` | `/api/comparator/judge/multi` |
| `POST` | `/api/comparator/judge/flow` |
| `POST` | `/api/chat/send` |
| `POST` | `/api/chat/messages` |
| `GET` | `/api/chat/messages` |
| `POST` | `/api/chat/display-name` |
| `PATCH` | `/api/chat/display-name` |
| `POST` | `/api/chat/needs-human` |
| `PATCH` | `/api/chat/needs-human` |
| `GET` | `/api/chat/conversations` |
| `POST` | `/api/chat/conversations/:id/summarize` |
| `GET` | `/api/chat/conversations/:id/messages` |
| `POST` | `/api/chat/conversations/:id/messages` |
| `GET` | `/api/chat/conversations/:id/events` |
| `GET` | `/api/chat/conversations/:id/escalation-reason` |
| `PUT` | `/api/chat/conversations/:id/human-in-the-loop` |
| `PATCH` | `/api/chat/conversations/:id/display-name` |
| `POST` | `/api/chat/conversations/:id/close-intervention` |
| `POST` | `/api/chat/conversations/:id/rating` |
| `PATCH` | `/api/chat/conversations/:id/folder` |
| `GET` | `/api/chat/folders` |
| `GET` | `/api/chat/folders/admin` |
| `POST` | `/api/chat/folders/admin` |
| `PATCH` | `/api/chat/folders/:id` |
| `GET` | `/api/chat/folder-rules` |
| `POST` | `/api/chat/folder-rules` |
| `PATCH` | `/api/chat/folder-rules/:id` |
| `DELETE` | `/api/chat/folder-rules/:id` |
| `GET` | `/api/customers` |
| `POST` | `/api/customers` |
| `POST` | `/api/customers/from-agent` |
| `GET` | `/api/customers/:id` |
| `PATCH` | `/api/customers/:id` |
| `DELETE` | `/api/customers/:id` |
| `GET` | `/api/products` |
| `GET` | `/api/products/:slug` |
| `GET` | `/api/orders` |
| `POST` | `/api/orders` |
| `POST` | `/api/orders/from-agent` |
| `POST` | `/api/orders/preview` |
| `GET` | `/api/orders/:id` |
| `POST` | `/api/orders/:id/items` |
| `DELETE` | `/api/orders/:id/items/:itemId` |
| `POST` | `/api/orders/:id/confirm` |
| `POST` | `/api/orders/:id/cancel` |
| `POST` | `/api/orders/:id/ship` |
| `POST` | `/api/orders/:id/deliver` |
| `POST` | `/api/orders/:id/rollback` |
