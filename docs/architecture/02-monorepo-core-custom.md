# 02. Monorepo Gobernado (Equipo de 8) y Patrón Core vs. Custom

## Decisión de Monorepo
Para un equipo de 8 desarrolladores donde contratos de API, metadata, Design Tokens y agentes de IA cambian juntos, un monorepo gobernado habilita PRs atómicos y evita el antipatrón de monolito distribuido ([CodeRabbit](https://www.coderabbit.ai/blog/monorepo-vs-polyrepo); [GainHQ](https://gainhq.com/blog/monorepo-vs-polyrepo/)).

## Estructura del Repositorio
```text
vantegrate/
├── .github/
│   ├── CODEOWNERS
│   └── workflows/               # CI filtrado por paths (web vs backend vs tokens)
├── AGENTS.md
├── DESIGN.md
├── docs/
│   ├── architecture/            # Módulos cortos para agentes y equipo
│   ├── adr/                     # Architectural Decision Records
│   ├── user-guide/core/         # Manual base del producto
│   └── llms.txt                 # Índice Markdown para agentes
├── packages/design-tokens/      # W3C DTCG + Style Dictionary
├── tenants/                     # SOLO configuración por cliente (sapsa/, porala/, bravik/; dev: acme/, globex/)
├── apps/web/
│   ├── src/core/                # [READ-ONLY] AppShell, auth, registry, primitivas
│   │   └── modules/<módulo>/    # Módulos de producto (chat, orders, assistant, arconte, media...) habilitados por licencia
│   └── tests/                   # Tests E2E (Playwright) y pruebas de integración UI
└── backend/                     # Cargo Workspace (espejo en TS durante prototipo)
    ├── crates/
    │   ├── vantegrate-core-types/    # Structs + typeshare
    │   ├── vantegrate-core-auth/     # JWT, TenantContext, RBAC
    │   ├── vantegrate-core-store/    # Postgres + SQLx/SeaORM + RLS
    │   ├── vantegrate-core-metadata/ # Motor de metadata y validación
    │   ├── vantegrate-core-api/      # Axum routers + OpenAPI + MCP
    │   └── vantegrate-custom/        # Extensiones por cliente vía traits
    └── tests/                   # Tests de integración reales (Postgres + RLS + MCP)
```

## Decisiones Core vs. Custom (T14)
1. **Módulos de producto en core con licencia:** el código de producto (Sellium chat/orders, assistant-runtime, Arconte, catálogo, media) vive en `apps/web/src/core/modules/<módulo>/`. Cada tenant lo ve solo si tiene la licencia del módulo (`tenant_features`) y la app activa. `apps/web/src/custom/` fue eliminado (T14 completo).
2. **`tenants/<slug>/` es solo configuración:** TOML/metadata (grants, licencias, branding). No contiene código de frontend ni `src/custom/tenants/` (esa ruta no existe ni existirá).
3. **Override de cliente por registro:** un componente específico de un cliente se registra en el registry existente con clave `"<slug>:Componente"` (p. ej. `"sapsa:SapsaDashboard"`) y se carga con `next/dynamic` / `import()` dinámico, para que un cliente nunca descargue código de otro.
4. **Contratos desde Rust:** `custom/types/customObjects.ts` y los DTOs de clientes se reemplazan por tipos generados con typeshare desde `vantegrate-core-types` (se agrega en Rust lo que falte).
5. **Guardia en lint:** `apps/web/eslint.config.mjs` prohíbe cualquier import de `@/custom/**` en `src/` y `tests/` (imports, re-exports, `import()` y `vi.mock`), para que `custom/` no vuelva. Ya no hay excepciones (el bloque "T14 baseline" se eliminó). Test: `apps/web/tests/unit/architecture/`.
6. **Orden de migración:** (1) regla de lint con la lista actual como excepción + CODEOWNERS; (2) romper el ciclo de la consola de chat; (3) borrar los shims de `custom/` y apuntar los imports a core; (4) tipos y clientes por typeshare; (5) mover los módulos a `core/modules/<módulo>/` (assistant, orders, arconte, chat) y lo genérico a `core/lib`, `core/hooks`, `core/navigation`; (6) eliminar `custom/`. Los seis pasos están **hechos**; `apps/web/src/custom/` ya no existe. Las decisiones de qué es core y qué custom se consultan una por una (nunca se asumen).

## Flujo de Contratos (typeshare)
Los DTOs nacen en `backend/crates/vantegrate-core-types` con `#[typeshare]` y se generan a TypeScript en `packages/api-types/src/index.ts` (paquete `@vantegrate/api-types`, solo tipos; `apps/web` lo resuelve con un alias de `tsconfig`/`vitest`, sin pnpm workspace). El archivo generado nunca se edita a mano.
- Regenerar: `scripts/typeshare/generate.sh`; verificar drift: `scripts/typeshare/generate.sh --check` (CI `backend.yml` falla si hay diferencia). `typeshare-cli` está fijado en `mise.toml`.
- Mapeo: `u64`/`i64` (contadores, segundos) -> `number` con `#[typeshare(serialized_as = "u32"|"i32")]`; UUID y fechas ya viajan como `String` (UUIDv7 / RFC 3339 UTC); `serde_json::Value` -> `unknown` (`typeshare.toml`); dinero siempre `NUMERIC`/centavos serializado como string, nunca `float`.
- Limitación: typeshare emite `Option<T>` como `campo?: T`, aunque Rust serializa `null`; trátese como `T | null | undefined` al consumir.

## Gobernanza Obligatoria
1. **Propiedad con `.github/CODEOWNERS`:** cambios en `core/` y `design-tokens/` requieren aprobación de Core Leads; cambios en `tenants/<slug>/` (solo configuración) fluyen con revisión del equipo del cliente ([Modexa](https://medium.com/@Modexa/monorepo-vs-polyrepo-the-real-tradeoffs-at-scale-01e8290937bc)).
2. **CI filtrado por rutas (`paths:`):** cambios en `apps/web/**` usan caché de pnpm/Turborepo y jamás disparan compilación de Rust; cambios en `backend/**` usan caché de Cargo/`sccache` ([Devico](https://devico.io/blog/typescript-monorepo-architecture)). El workflow `backend.yml` separa `lint`, `unit` y `contracts` (fragmentos en paralelo de `scripts/contracts/run-rust.sh`) y los une en el estado único `backend` (sin filtro de rutas en los PR; `check.yml` corre `scripts/check.sh` en todo PR); ver `05-latency-testing-ops.md` §3.
   Los archivos de cliente de producción (`deploy/tenants/**`) tienen su propio workflow liviano, `tenants.yml` (valida que carguen y comenta una vista previa de permisos en el PR; job `tenants`, sin credenciales de producción), y `backend.yml` ya no corre por ellos. `provision.yml` los aplica al mergear en el environment `provision` (sin revisores, solo `main`); ver `docs/runbooks/provisioning.md`.
3. **Dependencias unidireccionales:** `apps/web/src/custom/` no existe y ningún archivo puede importarlo (lo hace cumplir la regla de lint de T14); en Rust, los handlers nunca ejecutan SQL directo saltando `vantegrate-core-store` ([Thomas Tartrau](https://tartrau.fr/blog/en/layered-architecture-rust-api-axum-sqlx)).
