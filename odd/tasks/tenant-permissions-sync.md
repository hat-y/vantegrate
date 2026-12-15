# Permisos de clientes desde el repo, sin deploy

Los conjuntos de permisos de cada cliente se cambian editando `deploy/tenants/<slug>.toml` en un PR propio, sin revisión obligatoria, y se aplican al mergear en ~2–3 min sin deploy de código.
Rama `feat/tenant-permissions-sync`.

## Specs

- **S1 · Cambiar permisos sin deploy.** "me gustaria que vos puedas tocar facilmente eso de los permisos sin necesidad de hacer deploys y eso, como podriamos hacer?" y "acordate que tambien tengo companieors que trabajan con nosotros asi que eso hay que evaluar como hacerle la vida mas facil". Decisión: "Sí, armalo": el `.toml` del cliente es la fuente de verdad; al mergear, `provision` lo aplica.
- **S2 · Conjuntos gestionados se sincronizan.** Un conjunto con `managed = true` en el `.toml` queda exactamente como el archivo: `provision` agrega lo que falta y **quita** lo que sobra (grants). Los no gestionados siguen como hoy (solo se agrega, nunca se quita). Nunca se deja a un cliente sin administrador (`setup:manage`).
- **S3 · No se editan a mano.** En Setup › Conjuntos de permisos, un conjunto gestionado se ve «Gestionado desde el repositorio» y la API rechaza editar sus grants (409 en español, RFC 9457); los no gestionados se editan como hoy.
- **S4 · Sin revisión obligatoria y rápido.** "Y yo creo que no haria falta que otro companiero lo mire no? Porque asi retrasaria y cuanto tardaria cada deploy de eso?": el autor mergea su PR; un CI liviano para PRs que solo tocan `deploy/tenants/` (validar los `.toml` + vista previa del cambio como comentario, sin secretos de producción) en ~1–2 min; el backend completo no corre por esos PRs.
- **S5 · Sin aprobación manual para provision.** Decisión: "Sacarla para provision": `provision` usa un environment propio sin revisores (solo `main`); el deploy de código sigue con la aprobación de `production`.
- **S6 · Vista previa real al aplicar.** `provision --dry-run` imprime el plan (por cliente y conjunto: + / − grants) sin escribir; `provision` registra el plan aplicado y deja una fila de auditoría por conjunto cambiado (actor: provision).

## Tasks

- [x] T1 · S2, S3, S6 · Backend: `managed` en el `.toml` y en `permission_sets` (migración desde 0070), sync con borrado, `--dry-run`, auditoría, 409 al editar gestionados, guardia de último admin · worker (Risk: item 2)
- [x] T2 · S3 · UI: estado «Gestionado desde el repositorio» y edición bloqueada · worker
- [x] T3 · S4, S5 · CI: workflow liviano para `deploy/tenants/**` con comentario de vista previa; `backend.yml` sin esa ruta; `provision.yml` con environment propio · worker (Risk: item 5)
- [x] T4 · S5 · Environment `provision` creado (sin revisores, rama `main`); `VM_HOST`/`VM_USER` cargados por el agente, `SSH_PRIVATE_KEY` por el usuario (2026-12-15 16:52 UTC)

## Log

- **L1** (pedido): "Eso tambien, me gustaria que vos puedas tocar facilmente eso de los permisos sin necesidad de hacer deploys y eso, como podriamos hacer?" — "Cual es la mejor porque acordate que tambien tengo companieors que trabajan con nosotros asi que eso hay que evaluar como hacerle la vida mas facil" — "Y yo creo que no haria falta que otro companiero lo mire no? Porque asi retrasaria y cuanto tardaria cada deploy de eso?"
- **L2** Decisiones: "Sí, armalo"; "Sacarla para provision".
- **L3** Evidencia: `provision` solo agrega grants (clisa siguió con `vantios-sellium-read` tras quitarlo del `.toml`; se quitó a mano por SQL con fila de auditoría el 2026-12-15). Los secretos de VM están solo en el environment `production` (revisores obligatorios + política de rama). Numeración: 0065–0066 credenciales externas, 0067–0069 «Ver como»; esta feature desde 0070 (lección 12). La vista previa en PR no usa secretos de producción (un PR podría exfiltrarlos): muestra el diff del `.toml` contra `main`; el plan real lo imprime `provision` al aplicar.
- **L4** Implementado (fc012d7, d89abdf, 04a3d15, aad2186). Revisión nativa aprobada; verificador independiente sin defectos bloqueantes. Diff producción vs archivos (todos los grants de los 6 conjuntos de clisa y bravik): solo faltaba `tab.arconte.process` en el admin de bravik (agregado); el primer provision solo agrega `tool.external-credentials` (ya puesto por 0069). Orden de la primera vez: merge → backend-cd (0070) → provision `dry_run` por cliente → aplicar.
