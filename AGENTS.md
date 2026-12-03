# AGENTS.md — Contrato Operativo de Vantegrate Core

Este repositorio aloja **Vantegrate Core**, un monorepo multi-tenant (modelo Bridge) para un equipo de 8 desarrolladores con frontend en Next.js, backend objetivo en Rust (Axum + Tokio) y soporte multiplataforma (Web, Tauri 2.0 Desktop/Mobile y UniFFI).

## Reglas Innegociables (Siempre Activas)
1. **Inmutabilidad de `core/`:** nunca edites archivos en `apps/web/src/core/`, `backend/crates/vantegrate-core-*` ni `packages/design-tokens/` al trabajar para un cliente específico (`tenants/<slug>/`). Toda mejora transversal se promueve por PR al upstream con aprobación de Core Leads.
2. **Aislamiento Multi-Tenant Obligatorio:** ninguna consulta SQL puede omitir `TenantContext` ni saltarse PostgreSQL RLS (`SET LOCAL app.tenant_id`).
3. **Tipos y Contratos Únicos:** nunca definas DTOs manualmente en el frontend; todo contrato nace en `vantegrate-core-types` (vía [1Password typeshare](https://github.com/1Password/typeshare) u OpenAPI) y los errores HTTP siguen [RFC 9457](https://redocly.com/blog/problem-details-9457).
4. **Identificadores y Dinero:** usa siempre **UUIDv7** para IDs, `TIMESTAMPTZ` UTC para fechas y `NUMERIC`/centavos (nunca `float`) para dinero.
5. **Cero Valores Hardcodeados en UI:** prohibido escribir colores hex/RGB directos o saltarse las primitivas de `core/design-system/`.
6. **Cero Tests Cosméticos:** nunca escribas unit tests con mocks tautológicos ni pruebes detalles privados de implementación.

## Enrutamiento de Lectura Progresiva (Carga Solo lo que Necesites)
Antes de modificar código, abre **únicamente** el documento de la capa que vas a tocar:

- **UI, CSS, Layout, CLS o Responsive (`apps/web/`, `packages/design-tokens/`):** leer `DESIGN.md`.
- **Trabajo para un cliente (`tenants/sapsa/`, `tenants/porala/`, `custom/`), Feature Flags o i18n:** leer `docs/architecture/01-multi-tenant-bridge.md`.
- **Estructura del monorepo, `CODEOWNERS` o workflows CI:** leer `docs/architecture/02-monorepo-core-custom.md`.
- **Tablas `meta_*`, JSONB, migraciones SQL, RLS u offline sync:** leer `docs/architecture/03-database-metadata-rls.md`.
- **OAuth 2.1, Permission Sets, API `/api/v1/`, MCP o Skills de Agentes:** leer `docs/architecture/04-auth-permissions-mcp.md`.
- **SLOs de latencia, caché, seguridad CI, observabilidad o dónde poner tests:** leer `docs/architecture/05-latency-testing-ops.md`.

## Verificación Antes de Cerrar Cualquier PR
Ejecuta siempre las compuertas deterministas correspondientes a las carpetas tocadas:
- Frontend: `pnpm typecheck`, `pnpm lint` (incluye reglas de `DESIGN.md`), y tests afectados.
- Backend: `cargo clippy -- -D warnings`, `cargo test` (incluye suite RLS contra Postgres real) y `typeshare --check`.
