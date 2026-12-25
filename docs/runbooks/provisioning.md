# Runbook: provisionar un tenant de producción

## Cambiar permisos o licencias de un cliente (flujo diario, sin deploy de código)

El `deploy/tenants/<slug>.toml` es la fuente de verdad. Editar → PR → verde → mergear → aplicado en
~30 s:

1. Editar `deploy/tenants/<slug>.toml` (grants de un conjunto, licencias, un conjunto nuevo).
2. Abrir un PR. Corre solo el workflow `tenants` (1–2 min, sin el backend completo): valida que todos
   los archivos de `deploy/tenants/` carguen y **comenta en el PR una vista previa** (por conjunto:
   `+` / `−` grants, conjuntos nuevos, `managed`), calculada contra la rama base y sin credenciales de
   producción. No hace falta que otra persona lo revise: el autor mergea su PR cuando está verde.
3. Mergear. El workflow `provision` aplica el archivo en la VM (~30 s, sin aprobación manual: usa el
   environment `provision`) y **imprime en su log el plan aplicado** (`+` / `−` grants por conjunto).
   Cada conjunto cambiado deja una fila en `setup_audit_trail` (sección `permission_sets`, actor
   vacío, nota `provision`).
4. Para ver el plan real antes de mergear (contra los datos de producción): Actions › provision ›
   Run workflow, `tenant` = slug, `dry_run` marcado, desde `main`. No escribe nada, no invita a
   nadie y no reinicia `core-api`. Por línea de comandos: `provision --file <archivo> --dry-run`
   (el plan va a stderr).

### `managed = true`

En cada `[[permission_sets]]`, `managed = true` (por defecto `false`) hace que el conjunto quede
**exactamente** como el archivo: `provision` agrega los grants que faltan y **quita los que sobran**,
y deja `permission_sets.managed_by_repo = true`. Consecuencias:

- Setup › Conjuntos de permisos muestra «Gestionado desde el repositorio»; la API rechaza editar sus
  grants y eliminarlo (409 `PERMISSION_SET_MANAGED`). Las personas asignadas, el nombre y la
  descripción se siguen editando en Setup (el nombre y la descripción del archivo vuelven a
  aplicarse en cada corrida).
- **El archivo debe listar todo**: nada se agrega por fuera. Los grants que el seed da a todo conjunto
  con `setup:manage` (herramientas de la consola y de VantiOS, apps y pestañas core de las licencias)
  tampoco se agregan a un conjunto gestionado, ni lo que Setup crearía después (grants de campos u
  objetos nuevos): van en el archivo. Un test
  (`managed_administrator_sets_list_everything_the_seeds_give_setup_managers`) falla si un conjunto
  de administrador gestionado omite alguno.
- Pasar un conjunto existente a `managed = true` **quita** lo que tenga en producción y no esté en el
  archivo: correr antes `dry_run` y revisar los `−`.
- **Campos, objetos y pestañas nuevos**: los conjuntos de administrador gestionados no reciben acceso
  por defecto a los campos, objetos o pestañas que se creen después (ese acceso por defecto es solo
  para conjuntos no gestionados). Agregar esos grants al `.toml`. Crear un campo con `fieldAccess`
  que nombre un conjunto gestionado se rechaza con 409 `PERMISSION_SET_MANAGED`.
- Los conjuntos sin `managed` siguen como siempre: solo se agregan grants, nunca se quitan (y quitar un
  grant del archivo no lo quita en producción; la vista previa lo avisa).
- **Lo que un administrador quita no vuelve:** a un conjunto sin `managed` que ya existe,
  `provision` no le agrega (ni derivado ni escrito en el archivo) los pasos de un pedido
  (`tool.sellium-orders-confirm`, `-dispatch`, `-cancel`), «Ajustar stock»
  (`tool.sellium-stock-adjust`) ni «Resumir conversaciones con IA»
  (`tool.chat-console-summarize`). Los reciben los conjuntos que la corrida crea (cliente nuevo, o
  conjunto nuevo en el archivo); para darlos a uno existente se usa Setup, o `managed = true`, que
  sigue imponiendo el archivo. «Administrador del sistema» se sigue completando con todas las
  herramientas.
  El plan que imprime la corrida (y la vista previa) lista cada grant que el archivo daba y no se
  agregó, con `!` bajo su conjunto: `! tool.sellium-orders-cancel:execute not added: …`.
- Guardia de último admin: si el archivo dejaría al cliente sin un usuario activo con `setup:manage`,
  `provision` aborta ese tenant con un error claro y no escribe nada.
- `provision` nunca borra un conjunto que salió del archivo.

### Primer despliegue de esta función (orden obligatorio)

1. Mergear el PR. El `provision` disparado por el push puede fallar contra la imagen vieja (todavía
   sin la columna `managed_by_repo`): es inofensivo, no escribió nada.
2. Esperar `backend-cd` (despliega la imagen nueva y aplica la migración `0070`).
3. Por cada cliente: Actions › provision › Run workflow con `dry_run` marcado y revisar los `−`
   (lo que se va a quitar de los conjuntos `managed = true`).
4. Con los `−` revisados, volver a correr el workflow sin `dry_run`.

### Alta única de la configuración en GitHub (la hace una persona con permisos de admin del repo)

El workflow `provision` usa un environment propio, sin revisores, que solo acepta `main`:

1. Settings › Environments › New environment: `provision`. Sin «Required reviewers». Deployment
   branches: «Selected branches» → `main`.
2. Cargar en ese environment `VM_HOST`, `VM_USER` y `SSH_PRIVATE_KEY` (los mismos valores que ya usa
   `production` para `backend-cd`): `gh secret set <NAME> --env provision` para cada uno.
3. El deploy de código (`backend-cd`) sigue detrás de `production` con su aprobación.

Hasta que esos valores existan, el workflow `provision` falla en «Validate required secrets».

## Alta de un cliente nuevo (flujo normal)

1. Escribir `deploy/tenants/<slug>.toml` (ver «Archivo de tenant»): licencias, perfiles, permission
   sets y el admin inicial con su email real. Copiar uno existente (`clisa.toml`) es lo más rápido.
2. Abrir un PR. El check `tenants` (job `tenants`) carga todos los archivos de `deploy/tenants/` y falla si
   alguno no es válido (slug distinto del nombre del archivo, módulo desconocido, `CHANGE-ME`, etc.).
3. Mergear. El workflow `provision` corre solo para cada archivo agregado o modificado, en el
   environment `provision` (sin aprobación manual), copia el archivo a la VM,
   corre `provision` y reinicia `core-api` para que tome licencias y permisos. El log muestra solo
   `invitations sent: N` y el plan de los conjuntos.
4. El admin recibe el mail de invitación (48 h) con el link a `https://<slug>.my.vantegrateos.com`.
   Si vence sin usarse, volver a correr el workflow (Actions › provision › Run workflow, `tenant`
   = slug) reenvía la invitación.
5. Dominio: no hay nada que hacer. El DNS es comodín y `ops/platform/Caddyfile` sirve
   `*.my.vantegrateos.com` con TLS on demand: en el primer acceso a `https://<slug>.my.vantegrateos.com`
   Caddy le pregunta a la API (`/internal/tenant-status`) si el tenant existe y está activo, y recién
   ahí emite el certificado (el primer acceso tarda unos segundos más). Un host que no es tenant no
   obtiene certificado. `/opt/platform/Caddyfile` nunca se edita a mano: cambios por PR, los despliega
   `platform-cd`.

Cuidados:

- El workflow necesita en la VM el binario y el compose que invitan por mail: desplegar con
  `backend-cd` antes del primer merge de un tenant. Con un binario viejo no se filtra nada, pero
  no sale ninguna invitación (`invitations sent: 0`).
- `provision` comparte la cola de concurrencia `backend-cd`: GitHub deja una sola corrida pendiente
  por grupo. Si se mergean dos tenants seguidos, o un tenant mientras corre un deploy, revisar en
  Actions que cada `provision` haya terminado; si alguno quedó cancelado, lanzarlo a mano.
- Cada corrida reaplica el archivo: lo editado a mano en Setup para lo que el archivo declara se
  pierde (en los conjuntos `managed = true`, también los grants que el archivo no lista). Los cambios
  permanentes de permisos van en el archivo, por PR.

## Comando

Comando (T15, ADR-0001 D67):

```
MIGRATION_DATABASE_URL=postgres://vantegrate_migrator:...@host/db \
BASE_DOMAIN=... SMTP_USERNAME=... SMTP_PASSWORD=... \
  vantegrate-core-api provision --file deploy/tenants/<slug>.toml [--dry-run]
```

`--dry-run` imprime el plan (por conjunto: `+` / `−` grants, conjuntos nuevos, cambio de `managed`) y
no escribe nada (ni tenant, ni usuarios, ni auditoría, ni correo; no necesita SMTP). Una corrida
normal imprime el mismo plan ya aplicado en stderr (stdout sigue siendo solo `invited<TAB>email`).

Corre como rol migrador (el rol de la app no puede escribir `tenants`). No usa `SEED_PASSWORD` ni
`dev_fixture`: `seed-dev` es solo para desarrollo y tests.

Necesita además el correo y el dominio, con las mismas variables que `core-api` (en producción las
pasa el servicio `provision` del compose desde `vars.env`): `SMTP_USERNAME` y `SMTP_PASSWORD`
(más `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `SMTP_SECURITY` si no es Gmail), `BASE_DOMAIN` y,
opcional, `PUBLIC_WEB_URL_TEMPLATE` (con `{slug}`; por defecto `https://{slug}.<BASE_DOMAIN>`).
Sin SMTP configurado el comando **falla antes de tocar la base** nombrando la variable que falta:
no se crean usuarios que nadie podría usar.

## Archivo de tenant

`deploy/tenants/<slug>.toml` (el nombre del archivo debe ser el slug). Mismo esquema que
`tenants/<slug>/tenant.toml` pero **sin** `dev_fixture` (un archivo con `dev_fixture = true` se
rechaza). Reglas que el comando exige antes de tocar la base:

- `modules = [...]` explícito (licencias; `[]` = ninguna).
- Al menos un usuario (el admin inicial, con el permission set que tenga `setup:manage`).
- Ningún email termina en `CHANGE-ME`: reemplazar el placeholder (`admin@CHANGE-ME` en
  `deploy/tenants/bravik.toml`) por la dirección real **antes** de la primera corrida.
- Sin contraseñas en el archivo (cualquier clave desconocida es un error).

## Qué hace

En **una transacción por tenant** y con el mismo código que `seed-dev`: crea o reconcilia el
tenant, perfiles, roles, permission sets, grupos y muting, objetos del sistema, navegación core,
herramientas de la consola de chat y licencias (`tenant_modules`), y crea los usuarios listados.

- Usuario nuevo: se crea sin contraseña (hash argon2id de un valor aleatorio que nadie conoce) y con
  `must_change_password = true`, y **recibe por correo la misma invitación que manda Setup ›
  Usuarios** (enlace de un solo uso, válido 48 h, `https://<slug>.<BASE_DOMAIN>/restablecer-contrasena`).
  El enlace se guarda (solo su hash) en la misma transacción que el usuario y el correo sale después
  del commit. Al abrir el enlace la persona elige su contraseña, se limpia `must_change_password`
  y puede entrar. No se imprime ni se guarda ningún secreto: stdout es una línea
  `invited<TAB>email` por cada correo enviado (los mensajes van a stderr).
- Usuario existente: no se toca (ni contraseña, ni rol, ni asignaciones) y no recibe correo. Una
  sola excepción: si nunca canjeó la invitación (sigue con `must_change_password`), tuvo un enlace y
  hoy no tiene ninguno vigente (venció a las 48 h o el correo no salió), la corrida le emite un
  enlace nuevo y se lo manda; nada más de ese usuario cambia.
- Si un correo no se puede enviar (SMTP caído, rechazado): los datos ya están guardados; el comando
  lista en stderr `invitation not sent to <email>: ...`, sale con código distinto de cero y retira
  el enlace de ese usuario. **Volver a correr el mismo comando** (arreglado el correo) lo reinvita
  solo a él; los que ya recibieron su correo no reciben otro mientras su enlace siga vigente.
- Idempotente: una segunda corrida inmediata no cambia nada, no manda correos ni imprime nada. Cada corrida reaplica
  nombre del tenant, perfiles, permission sets y sus grants, grupos y licencias desde el archivo:
  editar eso a mano en la UI se pierde en la próxima corrida; para cambios permanentes, editar el
  archivo.

## Primer ingreso

La persona abre el enlace del correo y elige su contraseña (`POST /api/v1/auth/password/reset`:
al menos 12 caracteres, política habitual): se limpia `must_change_password`, se revocan sus
sesiones y ya inicia sesión sin pasar por `PASSWORD_CHANGE_REQUIRED`. Un enlace usado o vencido
responde 410; para volver a invitarla, corré `provision` de nuevo (si venció) o usá Setup ›
Usuarios › reenviar enlace. Los usuarios creados por versiones anteriores con contraseña de un solo
uso no tienen enlaces: `provision` no los toca.

## Credenciales de Meta (migración 0081) y marcha atrás

Los secretos del canal de Meta (secreto de la app, token de acceso, token de verificación) viven
solo en `external_credentials` (`meta_cloud_app_secret`, `meta_cloud_access_token`,
`meta_cloud_verify_token`), cifrados, y se escriben con `setup:manage` más
`tool.external-credentials:execute`. La migración 0081 copia el cifrado de `channel_credentials` sin
descifrar (conserva `key_id` y el contexto con el que se selló) y aborta con error si algún tenant
tiene credenciales y ningún usuario que las posea, o si `external_credentials` ya tenía otro valor en
una de esas claves (hay que quitar la fila genérica y volver a desplegar).

- `channel_credentials` se conserva solo lectura para el rol de la app; se elimina en una migración
  posterior, cuando el traspaso esté verificado en producción.
- **Marcha atrás:** la imagen anterior lee la tabla vieja. Un token rotado después del deploy solo
  existe en `external_credentials`: tras volver a la imagen anterior hay que volver a cargarlo. Antes
  hay que devolverle al rol de la app la escritura en la tabla vieja (`GRANT INSERT, UPDATE ON
  channel_credentials TO vantegrate_app`), que 0081 le quita.
- No rotes credenciales de Meta mientras el deploy está en curso: la imagen anterior no puede
  guardarlas y sigue leyendo el valor viejo.
- Los endpoints genéricos de Credenciales externas rechazan escribir o quitar claves `meta_cloud_*`
  (422 `CREDENTIAL_MANAGED_BY_CHANNEL`); se cambian desde Integraciones de canales.

## Verificación

`scripts/contracts/run-rust.sh` ejecuta la suite `provision_rust` contra un servidor SMTP de prueba
(primer run: un correo por usuario nuevo con enlace a `https://<slug>...`, sin contraseña en la
salida, canje del enlace y login sin `PASSWORD_CHANGE_REQUIRED`; segundo run sin cambios, correos ni
salida; envío fallido informado, exit distinto de cero y reinvitación en la corrida siguiente;
SMTP o dominio faltante rechazado sin escribir en la base; rechazo de `dev_fixture` y `CHANGE-ME`;
usuarios existentes intactos).

## Desde GitHub (workflow `provision`)

Actions › provision › Run workflow (tenant `bravik`; `dry_run` para ver solo el plan), en el entorno
`provision` (sin aprobación; solo desde `main`).
Copia `deploy/tenants/<slug>.toml` a `/opt/vantegrate-core/tenants/`, corre `provision` y recrea
`core-api`. `provision` invita por correo a los usuarios nuevos con las variables SMTP de `vars.env`
(el servicio `provision` del compose las recibe); el stdout ya no lleva secretos, solo
`invited<TAB>email`.
