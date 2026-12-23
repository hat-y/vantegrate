# 05. Latencia, Seguridad en CI, Operación y Política de Testing

## 1. Presupuestos de Latencia (SLOs) y Caché de Metadata
| Operación | p50 | p99 | Estrategia |
| :--- | :--- | :--- | :--- |
| Bootstrap Metadata UI | < 15 ms | < 50 ms | Caché en memoria/Redis `meta:{tenant_id}:v{meta_version}` |
| CRUD Estándar (con RLS) | < 30 ms | < 120 ms | PgBouncer en modo transacción + SQLx preparado |
| Consultas `custom_records` (JSONB) | < 45 ms | < 180 ms | Índice GIN + filtro `tenant_id` + `object_id` |
| Agente IA (TTFT) | < 800 ms | < 2.500 ms | Streaming inmediato; overhead propio del backend < 25 ms |

Invalidación de caché atómica incrementando `meta_version` en la misma transacción de escritura.

## 2. Operación, Seguridad CI y Noisy Neighbor
- **Variables de entorno:** validación *fail-fast* al arranque (`config.rs` / `env.ts`), nunca `process.env` o `std::env` dispersos.
- **Secretos de clientes:** cifrados en reposo con KMS / *Envelope Encryption* por tenant (nunca en `config_json`).
- **Seguridad en CI:** CORS restringido dinámicamente por subdominio de tenant. Dependencias: ver «Vulnerabilidades conocidas y dependencias» abajo.
- **Noisy Neighbor & Observabilidad:** rate limiting y cuotas LLM por `tenant_id`; logs JSON + trazas OpenTelemetry con `tenant_id`, `user_id`, `request_id`; tareas > 2 s en cola asíncrona con `idempotency_key` y Dead-Letter Queue.
- **Imagen de Postgres:** `pgvector/pgvector:pg17` en `docker-compose.yml`, en el servicio de CI (`.github/workflows/backend.yml`) y por defecto en `ops/compose/docker-compose.prod.yml` (`POSTGRES_IMAGE`; un host existente lo tiene fijo en su `vars.env`, hay que cambiarlo a mano). Es `postgres:17` más la extensión `vector` (búsqueda de conocimiento de VantiOS); el cambio de imagen es un reinicio y los datos quedan. Pasos de despliegue y de vuelta atrás: `docs/runbooks/pgvector.md`. Los runners de contratos (`scripts/contracts/lib-db.sh`) recrean el Postgres de compose si todavía corre `postgres:17`.
- **Embeddings de OpenRouter:** `POST /api/v1/embeddings` (`VANTIOS_EMBEDDING_MODEL`, misma clave `CHAT_OPENROUTER_KEY` que el chat), un intento sin reintento, la clave nunca se loguea; es opcional: sin clave o con la llamada caída el conocimiento se busca solo por texto y `migrate` no falla.
- **Migraciones Zero-Downtime:** patrón estricto Expand & Contract; backups PITR + exportación lógica por `tenant_id`.

### Vulnerabilidades conocidas y dependencias

- **Chequeo:** `node scripts/security/check-advisories.mjs [npm|cargo]` corre en `.github/workflows/security-advisories.yml` todos los días, a mano y cuando cambian los archivos de dependencias. Falla con vulnerabilidades altas o críticas de npm (`npm audit --omit=dev` en `apps/web`) y con cualquier vulnerabilidad de RustSec en un crate compilado dentro de `vantegrate-core-api` (`cargo audit` 0.23.0; RustSec muchas veces no publica severidad). Lo demás se imprime sin fallar.
- **No es un check requerido:** `main` sigue exigiendo solo `check` y `backend`, para que un aviso nuevo no ponga en rojo PRs que no lo causaron. Un rojo acá se atiende actualizando la dependencia.
- **Excepciones:** solo si no existe arreglo, en `scripts/security/advisory-exceptions.json` (`id`, `package`, `reason`, `expires` `AAAA-MM-DD`); vencida, vuelve a fallar.
- **Lockfiles:** CI, scripts e imagen compilan y prueban con `cargo ... --locked` (`Cargo.lock` desactualizado es un error) e instalan con `npm ci`.
- **Actions y Dependabot:** toda action va fijada por SHA con la versión en un comentario. `.github/dependabot.yml` abre actualizaciones de seguridad agrupadas de npm y cargo (requiere activar «Dependabot security updates» en el repositorio) y un PR mensual de actions.

### Trabajos en segundo plano (cola en Postgres, T38, ADR-0001 D44)

- **Una sola cola:** tabla `jobs` (tenant-scoped, RLS + FORCE como el resto) con `queue`, `dedupe_key`, `payload`, `run_at`, `attempts/max_attempts`, lease en `locked_until` y estado `pending → running → done | dead`. Productores: `TenantTx::enqueue_job` y `enqueue_debounced` (mismo `(tenant, queue, grupo)` dentro de la ventana se agrega al `payload` array del job pendiente; `max_batch` cierra el lote y el siguiente ítem abre otro job). Handlers por nombre de cola en `vantegrate-core-api::background`; el runner vive en `vantegrate-core-jobs`.
- **Sin camino cross-tenant:** el worker lista tenants activos y reclama **por tenant** dentro de `begin_tenant` (`FOR UPDATE SKIP LOCKED`); no hay rol extra ni función `SECURITY DEFINER`. El rol de la app solo cambia columnas mutables (nunca `tenant_id`, `queue`, `dedupe_key`).
- **Garantías:** entrega *at-least-once* (los handlers deben ser idempotentes), un grupo nunca corre dos jobs a la vez ni fuera de orden, reintentos con backoff exponencial + jitter hasta `max_attempts` y luego `dead` con `last_error`; si un worker cae, el lease vence y otro reclama el job (el worker viejo queda fenced por el número de intento). Con SIGTERM el runner deja de reclamar, espera a los handlers hasta `SHUTDOWN_DRAIN_SECS` y devuelve los que sigan corriendo sin contar el intento.
- **Operación:** los `done` se purgan a las 24 h y los `dead` a los 7 días (job periódico del runner); `dead` es la Dead-Letter Queue de arriba: revisar `last_error` y reencolar a mano. Tests: suite `job_queue` + `rls_isolation::jobs` contra Postgres real.

## 3. Organización Modular de `tests/` y Política de Qué Tests SÍ y NO se Permiten
Basado en el **Testing Trophy** ([Dev.to](https://dev.to/craftedwithintent/understanding-the-testing-pyramid-and-testing-trophy-tools-strategies-and-challenges-k1j)): el objetivo es **máxima confianza con la menor cantidad de tests lentos o frágiles**.

### Dónde vive cada test (modularizado por propósito)
```text
backend/
├── crates/<crate>/src/*.rs       # Unit tests SOLO para lógica pura compleja (#[cfg(test)])
└── tests/                        # Suite de integración modular (contra Postgres real en CI)
    ├── rls_isolation/            # Bloqueante: tenant_a vs tenant_b (0 filas cruzadas)
    ├── metadata_validation/      # Validación de meta_fields sobre JSONB
    ├── permissions_rbac/         # Permission Sets + Groups + Field-Level Security
    └── api_mcp_contracts/        # Contratos HTTP RFC 9457 + seguridad de tools MCP

apps/web/
├── src/**/__tests__/             # Solo helpers puros complejos (parsers, formateadores)
└── tests/
    └── e2e/                      # Playwright: 3 a 5 flujos críticos + chequeo CLS <= 0.1 y Reflow
```

### CI del backend: trabajos en paralelo y fragmentos de contratos (T10, S10)
`.github/workflows/backend.yml` ya no corre todo en serie (23-33 min). Trabajos paralelos, sin quitar ninguna compuerta: `lint` (`cargo fmt --check`, `clippy -D warnings`, `typeshare --check`), `unit` (`cargo test --workspace`) y `contracts`, una matriz de fragmentos de `scripts/contracts/run-rust.sh` (cada uno con su Postgres `pgvector/pgvector:pg17`, bootstrap, migrate, seed y servidores). El trabajo `backend` depende de todos (`if: always()`, falla ante cualquier resultado distinto de `success`) y es el estado de los contratos que exige la protección de rama, junto con `check` (`.github/workflows/check.yml`, que corre `scripts/check.sh`: web, `cargo fmt/clippy/test`, typeshare y tests de tenants, en todo PR). `backend.yml` corre en todo PR, sin filtro de rutas, para que `backend` siempre reporte.
- **Fragmentos:** `CONTRACT_SHARD=<core|records|chat|vantios_a|vantios_b|vantios_c>` corre solo ese grupo de pasos; sin la variable (o `all`) corre TODO, como siempre en local (lección 3). Cada paso del script es un bloque `if step <nombre>; then ... fi` y el mapa `SHARD_*` del encabezado asigna cada paso a un fragmento. El setup, la migración y la comprobación final de SIGTERM corren en todos.
- **Nada queda fuera:** el script verifica al arrancar que cada paso está en exactamente un fragmento (falla si falta, si se repite o si el mapa nombra un paso inexistente). `CONTRACT_SHARD_CHECK=1 scripts/contracts/run-rust.sh` hace solo esa verificación (sin base de datos) y el trabajo `shards` de CI la corre; la matriz sale de `CONTRACT_SHARD_LIST=1`, así que un fragmento nuevo no exige tocar el workflow. **Un suite nuevo:** agregar su bloque `if step` y su nombre en un fragmento; si se olvida el segundo, el CI falla enseguida.
- **Balance:** el reparto sale de las duraciones de CI (`records_rust` ~295 s, partes de `vantios_rust` 60-180 s, `chat_console_rust` 120-180 s). Si un fragmento pasa del 60 % de su tiempo objetivo, mover pasos en el mapa (lección 7 sigue valiendo para cada `alarm`).
- **Caché de Rust:** `unit` y los fragmentos comparten `shared-key: backend-test` (restauran dependencias; las crates del workspace se compilan en cada trabajo); solo `unit` guarda la caché. `lint` usa su propia clave.

### Qué tests SÍ se permiten (Alto Valor)
1. **Aislamiento RLS y Seguridad:** tests reales con dos tenants sintéticos verificando que ninguna query, filtro JSONB ni tool MCP filtre datos cruzados.
2. **Contratos y Reglas de Negocio:** validación de esquemas dinámicos, resolución de Permission Sets, compatibilidad de `/api/v1/`, respuestas RFC 9457 y lógica pura compleja (cálculos financieros, resolución de conflictos offline).
3. **E2E Críticos (máx. 5 flujos):** login OAuth/PKCE, carga de AppShell por metadata del tenant, CRUD custom, aprobación de una tool mutante del agente y auditoría automática de `CLS <= 0.1` + Reflow mobile (`375px`).
4. **Evals de Skills:** solo para skills en `skills/core/`.

### Qué tests están PROHIBIDOS (Tests Cosméticos / Basura)
- **Mocks tautológicos:** tests que mockean una base de datos o servicio solo para comprobar que el mock devolvió lo que el propio test hardcodeó.
- **Tests de detalles de implementación:** verificar clases CSS internas, nombres de funciones privadas, getters/setters o que un componente React "se montó sin crashear" (eso ya lo cubren TypeScript y Playwright).
- **Perseguir cobertura artificial:** prohibido exigir "80% de unit tests" por métrica vacía.
- **Tests *flaky* tolerados:** si un test falla intermitentemente, se arregla en 48 h o se elimina; prohibido reintentar en bucle en CI.
