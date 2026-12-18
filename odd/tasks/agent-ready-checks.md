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

- [ ] T1 · S1, S2 · `scripts/check.sh` + workflow `check.yml` (job `check`), renombrar los jobs `check` existentes, backend sin filtro de paths, medir tiempos · worker
- [ ] T2 · S3, S4, S5 · `REVIEW.md`, `AGENTS.md` (terminado, comando de checks, cómo correr el proyecto, correcciones npm/clippy), CODEOWNERS de los tests de aceptación · inline
- [ ] T3 · S2 · Ruleset de `main` exige `check` y `backend` (después del merge, cuando ya reporten) · inline

## Log

- **L1** (pedido original, extracto): ver S1–S5; el pedido completo es el prompt «Set up this repo for long-running sessions» de esta sesión. Decisiones previas: "Seguir con Gentle Shell"; "Sí, 1 a 5 ahora"; el usuario pausó el setup para priorizar el correo y lo retomó: "Setup del repo (Recomendado)".
- **L2** Decisión: "check + contratos siempre (Recomendado)". Hoy hay tres jobs llamados `check` (`web.yml:13`, `backend.yml:136` aggregator, `tenants.yml:32`) con filtro de paths; un check requerido con ese nombre quedaría ambiguo o trabaría PRs que no tocan esos paths (el #112 no recibió checks).
