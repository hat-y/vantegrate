# Checks para sesiones largas de agentes

Un `scripts/check.sh` que corre en un clone limpio y que CI exige en cada PR, más los contratos siempre exigidos, para que un PR de un agente no entre sin verificación. Incluye `REVIEW.md` y las instrucciones de `AGENTS.md` sobre qué significa terminado.
Rama `chore/agent-ready-checks`. Relacionado: PR #112 (CODEOWNERS), ruleset 29942688 en `main`, `odd/tasks/email-intake.md` (primera tarea con tests de aceptación).

## Specs

- **S1 · check.sh.** "Add a `scripts/check.sh` that works on Ubuntu from a fresh clone, starts its own services and exits non-zero if anything fails. It must finish in **under 8 minutes**. Measure it and tell me the time."
- **S2 · CI.** "It runs `check.sh` on every PR in a job named `check`, plus whatever is too slow for the hook." Decisión: "check + contratos siempre (Recomendado)": se exigen `check` (check.sh en todo PR) y `backend` (contratos), quitando el filtro de paths del backend.
- **S3 · REVIEW.md.** "A short REVIEW.md that says what failure means here, asks for a file and line as evidence, skips what CI already checks, and caps nits at five."
- **S4 · Instrucciones.** "CLAUDE.md only has what you can't see from the code, plus the command to run the tests. No folder tours and no all caps, and every rule says why." "Add a skill at `.claude/skills/verify/SKILL.md` for really running the project." Decisión del usuario sobre el harness: "Seguir con Gentle Shell": Pi lee `AGENTS.md`, así que la definición de terminado y el «cómo correr el proyecto» van ahí.
- **S5 · CODEOWNERS.** "CODEOWNERS lists every file that decides what passes (hook, settings, `check.sh`, CI workflows, acceptance tests, REVIEW.md, CODEOWNERS itself)".

## Tasks

- [x] T1 · S1, S2 · `scripts/check.sh` + workflow `check.yml` (job `check`), renombrar los jobs `check` existentes, backend sin filtro de paths, medir tiempos · worker · commits 4998eb0, 015447c, b9c3430
- [ ] T2 · S3, S4, S5 · `REVIEW.md`, `AGENTS.md` (terminado, comando de checks, cómo correr el proyecto, correcciones npm/clippy), CODEOWNERS de los tests de aceptación · inline
- [ ] T3 · S2 · Ruleset de `main` exige `check` y `backend` (después del merge, cuando ya reporten) · inline

## Log

- **L1** (pedido original, extracto): ver S1–S5; el pedido completo es el prompt «Set up this repo for long-running sessions» de esta sesión. Decisiones previas: "Seguir con Gentle Shell"; "Sí, 1 a 5 ahora"; el usuario pausó el setup para priorizar el correo y lo retomó: "Setup del repo (Recomendado)".
- **L2** Decisión: "check + contratos siempre (Recomendado)". Hoy hay tres jobs llamados `check` (`web.yml:13`, `backend.yml:136` aggregator, `tenants.yml:32`) con filtro de paths; un check requerido con ese nombre quedaría ambiguo o trabaría PRs que no tocan esos paths (el #112 no recibió checks).
- **L3** T1 hecho (commits 4998eb0 y 015447c `scripts/check.sh`; b9c3430 workflows y docs). Medido en un clone limpio de la rama bajo TMPDIR, `target` de cargo frío (el registro de `~/.cargo` y el caché de npm ya estaban calientes), macOS: **frío 3m10s, exit 0**: npm ci 5s, typecheck 5s, lint 10s, `TZ=UTC npm test` 34s, fmt 1s, clippy 30s, `cargo test --workspace` 1m44s, typeshare 1s, tests de preview 0s. **Tibio 1m06s, exit 0** (clippy 1s, cargo test 5s, web test 41s). Bajo el presupuesto de 8 min; en ubuntu-latest sin caché será más lento, el job `check` tiene `timeout-minutes: 15`. Guarda de tiempo probada: `CHECK_TIMEOUT_SECONDS=8` mata el paso en curso, saltea el resto y sale 1. Primer intento en frío: exit 1 porque el `python3` de macOS es 3.9 y `preview.py` pide 3.11 (tomllib); 015447c elige un Python 3.11+ o falla con mensaje. Ningún paso necesita Postgres/MinIO, no se levanta nada. Jobs renombrados: web.yml `check`->`web`, backend.yml agregador `check`->`backend` (sin filtro de paths en `pull_request`; el push a main conserva los paths), tenants.yml `check`->`tenants`; nuevo `check.yml` con el job `check`. Docs actualizados: `docs/architecture/02-monorepo-core-custom.md`, `05-latency-testing-ops.md`, `docs/runbooks/provisioning.md`. Validación: yaml.safe_load de los 4 workflows OK, `bash -n scripts/check.sh` exit 0; actionlint y shellcheck no están instalados. Pendiente fuera de T1: la lección 9 de `AGENTS.md` dice «El job `check` corre `npm test`» (ahora lo hace `check` vía check.sh y el job `web`); es de T2.
