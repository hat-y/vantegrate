# Runbook: cutover de bravik (TS -> Rust)

Alcance (T15, decisiones L187): **greenfield** (no se migra ningún dato del TS), **solo el tenant
`bravik`** (demo; sapsa/porala después), alta con el comando `provision`, Docker en el mismo
lugar que el deploy TS actual (VM de OCI, Caddy de la plataforma, **una sola instancia** de la API:
los rate limits y la caché de tenants son por proceso, S18).

Referencias: `ops/README.md` (build, CD, variables), `docs/runbooks/provisioning.md` (`provision`),
`ADR-0001` (D41-D68). Convenciones: `my.vantegrateos.com` = dominio base sin esquema ni puerto (los tenants
viven en `<slug>.my.vantegrateos.com`, S10); el host del tenant es `bravik.my.vantegrateos.com`.

**Principio de seguridad del cutover:** el TS sigue corriendo y atendiendo tráfico hasta el paso 7.
Todo lo anterior (pasos 0-6) es aditivo y no cambia lo que ve ningún usuario ni el front, n8n o Meta
actuales. El corte son los pasos 7-9 (cambios externos, a cargo del usuario); el rollback es volver a
apuntar esos tres actores al TS (sección Rollback).

Comandos en la VM, en `/opt/vantegrate-core`:

```sh
cd /opt/vantegrate-core
C="sudo docker compose --env-file vars.env -f docker-compose.prod.yml"
```

---

## 0. Ensayo local (antes de tocar la VM)

En tu máquina, con OrbStack:

```sh
scripts/cutover/rehearse-local.sh
```

Construye la imagen real de `backend/Dockerfile`, crea una base descartable, corre `migrate` y
`provision --file deploy/tenants/bravik.toml` (copia de ensayo con un email válido) desde la
imagen, levanta `serve` y verifica con `curl` (Host `bravik.localhost`): `/readyz`, login con la
contraseña de un solo uso, `/me` con `mustChangePassword`, 403 `PASSWORD_CHANGE_REQUIRED`, cambio de
contraseña, rutas de records, catálogo público y chat web (send 202 + poll).
**Verificación:** termina con `ALL CHECKS PASSED` y exit 0. Si falla, no sigas.

## 1. Preparación

### 1.1 Secretos

Generar cada valor una vez y guardarlo en el gestor de secretos (nunca en el repo ni en logs de CI):

```sh
openssl rand -hex 32      # JWT_SECRET (>= 32 caracteres)
openssl rand -hex 32      # N8N_PROVIDER_TOKEN (>= 20 caracteres; sin token la API rechaza todo n8n)
openssl rand -hex 32      # N8N_PROVIDER_HMAC_KEY (opcional; hex >= 32 caracteres; omitir = solo bearer)
openssl rand -base64 32   # CHANNEL_SECRETS_KEY (base64 de exactamente 32 bytes)
openssl rand -hex 24      # POSTGRES_PASSWORD
openssl rand -hex 24      # VANTEGRATE_MIGRATOR_PASSWORD
openssl rand -hex 24      # VANTEGRATE_APP_PASSWORD
```

- `JWT_SECRET` **debe ser el mismo** que usa `braviktools-front` (paso 7.3): el front verifica la
  sesión localmente con ese secreto.
- Perder `CHANNEL_SECRETS_KEY` deja ilegibles los tokens de Meta guardados (hay que volver a cargarlos
  en el paso 9). Hacer backup en el gestor de secretos.
- Hex mantiene las contraseñas seguras para usar dentro de `DATABASE_URL`.

**Verificación:** `openssl rand -base64 32 | base64 -d | wc -c` imprime `32` (misma forma que la clave).

### 1.2 OCIR y secretos de GitHub

El CD (`.github/workflows/backend-cd.yml`) publica la imagen en OCIR y despliega por SSH. Crear en este
repositorio los secretos con los mismos nombres y valores que braviktools-back: `OCIR_REGION`,
`OCIR_NAMESPACE`, `OCIR_USERNAME`, `OCIR_AUTH_TOKEN`, `VM_HOST`, `VM_USER`, `SSH_PRIVATE_KEY`.
Variables opcionales: `IMAGE_NAME`, `BACKEND_PUBLIC_HOST`. Los secretos de runtime NO van a GitHub.

**Verificación:** `gh secret list` (en el repo) muestra los siete nombres.

### 1.3 DNS y TLS

El front, n8n y Meta llegan a `bravik.my.vantegrateos.com`.

**Decisión (L190, L192): un subdominio por tenant bajo `my.vantegrateos.com`; para el cutover de la demo se usa la
Opción B (sin tocar código ni el challenge DNS de Caddy). El dominio es `vantegrateos.com` (DNS en Hostinger); demo.vantegrateos.com ya apunta a la VM.**

- **Opción A (más adelante, cuando haya más tenants): wildcard.** Registro `A`/`AAAA` `*.my.vantegrateos.com` y
  `my.vantegrateos.com` hacia la VM + certificado wildcard (Caddy con challenge DNS) para `*.my.vantegrateos.com`.
- **Opción B (solo bravik ahora): host por tenant.** Registro `A` `bravik.my.vantegrateos.com` +
  certificado normal de Caddy para ese host. Cada tenant nuevo suma un host.

En ambos casos el Caddy de la plataforma debe hacer `reverse_proxy core-api:3000` (alias en la red
`vantegrate_default`) **conservando el `Host` original** (el tenant sale del Host) y enviando
`X-Forwarded-For`. Desde el paso 7.0 el host del tenant también sirve `apps/web`: el Caddy reparte por
path entre la API y la web con `ops/caddy/tenant-host.caddy` (fuente de verdad; ver 7.0). Mientras dure la
convivencia, el host de bravik apunta a la API Rust y el TS conserva su host actual; el switch real
del front es el paso 7 (no tocar el Caddy del TS todavía).

**Verificación:**

```sh
dig +short bravik.my.vantegrateos.com               # IP de la VM
curl -sSI https://bravik.my.vantegrateos.com/readyz  # tras el paso 4: HTTP/2 200, certificado válido
```

### 1.4 `vars.env`

La primera corrida del CD crea `/opt/vantegrate-core/vars.env` desde `ops/compose/vars.template` y se
detiene. Completarlo en la VM (modo 0640):

```sh
sudo install -d /opt/vantegrate-core
sudoedit /opt/vantegrate-core/vars.env
sudo chmod 0640 /opt/vantegrate-core/vars.env
```

Valores:

| Variable | Valor |
|---|---|
| `POSTGRES_PASSWORD`, `VANTEGRATE_MIGRATOR_PASSWORD`, `VANTEGRATE_APP_PASSWORD` | los de 1.1 |
| `DATABASE_URL` | `postgres://vantegrate_app:<VANTEGRATE_APP_PASSWORD>@postgres:5432/vantegrate` |
| `MIGRATION_DATABASE_URL` | `postgres://vantegrate_migrator:<VANTEGRATE_MIGRATOR_PASSWORD>@postgres:5432/vantegrate` |
| `JWT_SECRET` | el de 1.1 (compartido con el front) |
| `BASE_DOMAIN` | dominio base, sin esquema ni puerto (ej. `vantegrate.com`) |
| `TRUSTED_PROXIES` | CIDR de la red `vantegrate_default` (cubre Caddy y la web, y no cambia si se recrean): `sudo docker network inspect vantegrate_default --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}'`. **Obligatorio en producción:** vacío = todos los usuarios comparten el bucket de rate limit del proxy. |
| `N8N_PROVIDER_TOKEN` | el de 1.1 |
| `N8N_PROVIDER_HMAC_KEY` | el de 1.1, o vacío para solo bearer |
| `CHANNEL_SECRETS_KEY` | el de 1.1 |
| `N8N_WEBHOOK_URL` | URL del webhook del flujo padre del bot en n8n (el que hoy recibe el `userMsg`) |
| `META_GRAPH_BASE_URL` | `https://graph.facebook.com/v25.0` (**https obligatorio**; vacío = ese valor por defecto) |
| `CHAT_OPENROUTER_URL` / `CHAT_OPENROUTER_KEY` | solo si se usa el resumen con IA (si no, `POST .../summarize` responde 503) |
| `STORAGE_S3_*` | solo si se usan imágenes de producto (licencia `media`); proveedor S3-compatible externo |

`CORE_API_IMAGE` lo escribe el CD. No definir `SEED_PASSWORD` ni `SEED_TENANTS_DIR` (son de `seed-dev`).

**Verificación:**

```sh
sudo stat -c '%a %U' /opt/vantegrate-core/vars.env       # 640
$C config --quiet && echo compose ok                      # falla si falta una variable obligatoria
```

## 2. Imagen y stack

Correr el CD (workflow dispatch o tag `backend-v*`). Sincroniza el compose y `backend/db` a la VM,
publica la imagen en OCIR por digest, ejecuta `migrate` y levanta `core-api`. Como el primer intento
solo crea `vars.env`, repetirlo después de 1.4.

**Verificación:** el run de GitHub Actions termina en verde y en la VM:

```sh
grep CORE_API_IMAGE vars.env                 # referencia por @sha256:...
$C ps                                        # postgres healthy (core-api puede quedar para el paso 4)
```

## 3. Base de datos: roles, migrate

### 3.1 Bootstrap (roles)

Con volumen vacío, el initdb de Postgres corre `backend/db/bootstrap.sql` solo (crea
`vantegrate_migrator` y `vantegrate_app` NOBYPASSRLS con las contraseñas de `vars.env`). Para un
Postgres externo, ejecutarlo como superusuario:

```sh
psql -w -X -v ON_ERROR_STOP=1 -d vantegrate \
     -v migrator_password="$VANTEGRATE_MIGRATOR_PASSWORD" \
     -v app_password="$VANTEGRATE_APP_PASSWORD" -f backend/db/bootstrap.sql
```

**Verificación:**

```sh
$C exec postgres psql -U postgres -d vantegrate -Atc \
  "select rolname, rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname like 'vantegrate_%' order by 1"
# vantegrate_app|f|f|f
# vantegrate_migrator|f|f|f
```

Si el volumen ya existía antes de definir las contraseñas, initdb no vuelve a correr: re-ejecutar el
`psql` de arriba (es idempotente).

### 3.2 Migraciones

(El CD ya las corrió en el paso 2; repetirlas es seguro.)

```sh
$C --profile tools run --rm migrate
```

**Verificación:** exit 0 y, sin tablas pendientes:

```sh
$C exec postgres psql -U postgres -d vantegrate -Atc "select max(version), bool_and(success) from _sqlx_migrations"
# 32|t   (o la última migración del release; success = t)
```

## 4. Levantar la API

```sh
$C up -d --no-deps core-api
```

**Verificación:**

```sh
$C ps                                                      # core-api healthy
$C logs --tail 30 core-api                                 # sin errores de configuración
sudo docker exec "$($C ps -q core-api)" curl -fsS http://127.0.0.1:3000/readyz && echo
curl -sS -o /dev/null -w '%{http_code}\n' https://bravik.my.vantegrateos.com/readyz   # 200 por el borde
```

Cualquier `TRUSTED_PROXIES`/`BASE_DOMAIN` mal escrito falla al arrancar con un mensaje que no incluye el
valor del secreto.

## 5. Provisionar `bravik`

### 5.1 Archivo del tenant

El archivo se copia a mano (el CD no sincroniza tenants; no contiene secretos). **El nombre del archivo
debe ser `<slug>.toml`** (`provision` compara el nombre sin extensión con el `slug`; `tenant.toml` se
rechaza) y no puede contener `CHANGE-ME` ni `dev_fixture`. Reemplazar el email del admin inicial por la
dirección real **antes** de la primera corrida:

```sh
sudo install -d -m 0755 /opt/vantegrate-core/tenants
scp deploy/tenants/bravik.toml <VM>:/tmp/bravik.toml
sudo install -m 0644 /tmp/bravik.toml /opt/vantegrate-core/tenants/bravik.toml
sudoedit /opt/vantegrate-core/tenants/bravik.toml           # admin@CHANGE-ME -> email real
grep -c CHANGE-ME /opt/vantegrate-core/tenants/bravik.toml   # 0
```

> `ops/README.md` y el comentario del compose mencionan `/tenants/<slug>/tenant.toml`: no coincide con
> la regla del comando (verificada en `vantegrate-core-store/src/seed.rs`); en la VM usar
> `tenants/bravik.toml`. Corregir ese README es un seguimiento.

### 5.2 Correr `provision`

```sh
$C --profile tools run --rm provision --file /tenants/bravik.toml > /tmp/bravik.admin 2>/tmp/provision.err
cat /tmp/provision.err
```

La salida estándar es **una línea `email<TAB>contraseña`**: la contraseña de un solo uso (32
caracteres) del admin. Se imprime una única vez y solo se guarda su hash.

1. Pasarla al gestor de secretos y entregarla por un canal seguro (no por el chat del proyecto ni logs).
2. Borrar el archivo temporal: `shred -u /tmp/bravik.admin` (o `rm -P`).

**Verificación:**

```sh
$C exec postgres psql -U postgres -d vantegrate -Atc \
  "select t.slug, (select count(*) from tenant_modules m where m.tenant_id=t.id), (select count(*) from users u where u.tenant_id=t.id) from tenants t"
# bravik|5|1
$C --profile tools run --rm provision --file /tenants/bravik.toml   # 2da corrida: no imprime nada
```

(Si `psql` como `postgres` no ve filas por RLS, usar `-U vantegrate_migrator`, dueño de las tablas.)

### 5.3 Primer login: cambio de contraseña forzado

El usuario queda con `must_change_password = true`. Con el email y la contraseña de un solo uso, en
`https://bravik.my.vantegrateos.com` (el front del Setup, `apps/web`) el login lo lleva a
`/account/password` hasta elegir una propia (>= 12 caracteres, distinta de la actual y del email). Por
API:

```sh
H='Host: bravik.my.vantegrateos.com'   # o usar la URL pública directamente
TOKEN=$(curl -sS -X POST https://bravik.my.vantegrateos.com/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"<ADMIN_EMAIL>","password":"<CONTRASEÑA_UN_SOLO_USO>"}' | perl -MJSON::PP -e 'print decode_json(join "",<STDIN>)->{accessToken}')
curl -sS -X POST https://bravik.my.vantegrateos.com/api/v1/auth/password -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"currentPassword":"<UN_SOLO_USO>","newPassword":"<NUEVA >=12>"}'
# {"ok":true,"revoked":0}
```

**Verificación:** antes del cambio `GET /api/v1/objects/Customer/records` -> 403 `PASSWORD_CHANGE_REQUIRED`;
después -> 200 (paso 6).

## 6. Smoke checks (sobre el host público del tenant)

Usar un token del admin ya con la contraseña cambiada (login nuevo con la contraseña nueva):
`TOKEN=...`, `B=https://bravik.my.vantegrateos.com`.

| # | Qué | Comando | Esperado |
|---|---|---|---|
| 6.1 | Login | `curl -sS -X POST $B/api/v1/auth/login -H 'Content-Type: application/json' -d '{"email":"<ADMIN_EMAIL>","password":"<NUEVA>"}'` | 200 con `accessToken` |
| 6.2 | Licencias y admin (`/me`) | `curl -sS $B/api/v1/auth/me -H "Authorization: Bearer $TOKEN"` | `user.mustChangePassword` `false`; `modules` = `["arconte","assistant-runtime","media","sellium-chat","sellium-orders"]`; `user.permissions` incluye `setup:manage` |
| 6.3 | Setup visible para el admin | Abrir `$B/` (o `/setup`) en el front, con ese usuario | aparece el menú Setup (el admin se decide por `setup:manage` en `/me`, no por rol) |
| 6.4 | Records | `curl -sS -o /dev/null -w '%{http_code}\n' $B/api/v1/objects/Customer/records -H "Authorization: Bearer $TOKEN"` | 200 |
| 6.5 | Catálogo público | `curl -sS -o /dev/null -w '%{http_code}\n' $B/api/products` y `$B/api/categories` | 200 sin token (catálogo vacío hasta cargar productos: `{"items":[],...}`) |
| 6.6 | Chat web: enviar | `curl -sS -X POST $B/api/chat/send -H 'Content-Type: application/json' -d '{"sessionId":"smoke-1","channel":"Web","chatInput":"hola","displayName":"Smoke"}'` | 202 `{"status":"queued",...}` |
| 6.7 | Chat web: poll | `curl -sS "$B/api/chat/messages?sessionId=smoke-1"` | 200, `messages[0].content` = `hola`, `latestCursor` no nulo (la respuesta del bot llega después y requiere n8n, paso 8) |
| 6.8 | Consola | `curl -sS -o /dev/null -w '%{http_code}\n' $B/api/chat/conversations -H "Authorization: Bearer $TOKEN"`; en el front, abrir la app Sellium -> Chat console | 200; la conversación `smoke-1` aparece en la lista |

Cualquier 5xx: `$C logs --tail 100 core-api` (los logs son JSON con `request_id`).

---

## Pasos externos (a cargo del usuario). El switch real

Hacerlos en este orden y **uno por uno**, verificando cada uno antes del siguiente. Mientras tanto el
TS sigue vivo (no apagarlo hasta pasada la ventana de monitoreo).

### 7. Web (`apps/web`) y braviktools-front

- [ ] **7.0 Desplegar `apps/web` en el host del tenant** (junto a la API, mismo host: el BFF reenvía el
  `Host` del navegador a la API y las cookies son host-only). Orden:
  1. **API primero:** `backend-cd` ya corrió y `core-api` está healthy (paso 4).
  2. **Imagen y servicio `web`:** correr el workflow `web-cd` (dispatch manual, o tag `web-v*`). Construye
     `apps/web/Dockerfile` (build nativo en el runner; solo la etapa final, la instalación de `sharp`, corre
     bajo QEMU si la VM es arm64), la sube a OCIR fijada por digest, escribe `WEB_IMAGE` en
     `/opt/vantegrate-core/vars.env` (más `BACK_URL=http://core-api:3000` si falta), copia el compose y
     levanta solo `web` (`up -d --no-deps web`, alias `vantegrate-web` en `vantegrate_default`, healthcheck
     `/api/health`) sin tocar `core-api`. Usa el mismo `JWT_SECRET` de `vars.env` (debe ser el de la API).
     Variable opcional del repo: `WEB_PUBLIC_HOST` (si no, usa `BACKEND_PUBLIC_HOST`) para el smoke público.
     Rollback automático a la imagen previa (`.previous_web_image`); en el primer deploy detiene `web`.
  3. **Caddy:** el bloque de tenants vive en `ops/platform/Caddyfile` de este repo y lo despliega
     `.github/workflows/platform-cd.yml` (valida, recarga Caddy sin corte y prueba todos los dominios). Desde
     2026-12-15 braviktools-back ya no administra la plataforma de la VM: no editar `/opt/platform/Caddyfile`
     a mano ni correr `platform.sh apply`. Más tenants se agregan en la línea de sitio de ese bloque, por PR.
  4. **Reparto por path** (detalle y evidencia en el encabezado del archivo `.caddy`): a la **API** van
     `/api/v1/*`, `/readyz`, `/livez`, `/webhooks/meta/*`, el chat público y de n8n (`/api/chat/send`,
     `GET /api/chat/messages`, `/api/chat/needs-human`, `/api/chat/display-name`), `/api/chat/folders/*`,
     `/api/chat/folder-rules*`, las acciones solo-Rust bajo `/api/chat/conversations/{id}/…`
     (`human-in-the-loop`, `display-name`, `rating`, `folder`, `messages/{mid}/retry`), el catálogo público
     (`/api/products*`, `/api/categories`), `/api/customers/from-agent`, `/api/admin/products/*`,
     `/api/assistant-runtime-configs*` y `/api/core/media/*`. **Todo lo demás va a la web** (páginas, `/_next`,
     `/api/auth/*`, `/api/setup/*`, `/api/objects/*`, `/api/orders/*`, `/api/navigation`, `/api/arconte/*`,
     `/api/admin/custom-objects/*`, `/api/core/*`, `/health`, `/api/health`). Los nombres que ambos definen
     bajo `/api/chat/*` (`conversations*`, `operators`, `views/counts`, `folders`) van a la **web**: la consola
     del navegador usa cookie de sesión a través del BFF (chequeo de sesión, refresh y reintento, mensajes
     en español) y ni el widget público ni n8n los llaman; los pares `/api/chat/messages` vs
     `/api/chat/messages/{id}` y `/api/chat/display-name` vs `/api/chat/display-name/{id}` se separan solo
     por path (el exacto va a la API). `/health` lo sirve la web; las sondas de la API son `/readyz` y `/livez`.
  5. **Verificar** (sobre `https://bravik.my.vantegrateos.com`): `/login` carga la web; `/api/health` →
     `{"status":"ok",...}` (la web); `/readyz` → 200 `{"db":"up"}` (la API); login con el admin de bravik
     (cambio de contraseña forzado, 5.3); la consola `/sellium/chat-console` lista conversaciones; el
     widget (7.4) sigue enviando por `POST /api/chat/send`.
  6. **Resuelto (2026-12-15):** `htglobal.vantegrateos.com` y `usaautopartsexport.vantegrateos.com` están en
     `ops/platform/Caddyfile` junto con el resto de los sitios de la VM.
  7. **Límite de login por IP:** la web le pasa a la API la dirección de la persona (`X-Forwarded-For`), y la
     API la usa solo si quien llama está en `TRUSTED_PROXIES`. Por eso ahí va la red `vantegrate_default`
     completa (Caddy **y** la web), no solo la dirección de Caddy: con la web afuera, todos los que entran por
     la página comparten `LOGIN_RATE_IP_MAX_ATTEMPTS`. Caddy reemplaza lo que mande el visitante.
  8. **Antes de publicar el chat web:** `TRUSTED_PROXIES` tiene que cubrir al contenedor de la web. La página del
     chat le pide los datos del canal a la API a través de la web; si la API no confía en ese contenedor, todos
     los visitantes cuentan como una sola dirección (120 lecturas por minuto) y el chat deja de aparecer con
     tráfico. Para comprobarlo en la VM (no imprime secretos):

     ```sh
     sudo grep '^TRUSTED_PROXIES=' /opt/vantegrate-core/vars.env
     $C ps -q web | xargs sudo docker inspect --format '{{range $n, $v := .NetworkSettings.Networks}}{{$n}} {{$v.IPAddress}}{{println}}{{end}}'
     sudo docker network inspect vantegrate_default --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}'
     ```

     La IP de la web en `vantegrate_default` (la red por la que llama a la API) tiene que caer dentro de alguno
     de los rangos de `TRUSTED_PROXIES`. Si no, cargar la subred que muestra el último comando y recrear la API.


- [ ] **7.1 Rama.** Mergear/desplegar la rama `feat/async-web-chat` de `braviktools-front` (commits
  `824018b` fix del filtro de categorías y `7114615` widget de chat asíncrono: envío 202 + polling con
  `since`, indicador de escritura, backoff por 429). Sin ella el widget espera la respuesta del bot en el
  `POST /api/chat/send`, que Rust ya no devuelve (D59). Está en la rama, **sin push**: el push/PR es tuyo.
- [ ] **7.2 URLs de la API.** En el entorno del front (donde hoy están `API_URL` y `NEXT_PUBLIC_API_URL`):
  - `API_URL=https://bravik.my.vantegrateos.com` (lado servidor; sin barra final ni `/api`: el front
    antepone `/api/...` a cada ruta)
  - `NEXT_PUBLIC_API_URL=https://bravik.my.vantegrateos.com` (lado navegador)
  
  Debe ser **el host público del tenant** (no `backend:3000`): el tenant se resuelve por el `Host`
  (L140: la demo usa el mismo camino que un cliente real).
- [ ] **7.3 Host y JWT.** El proxy/fetch del front debe enviar `Host: bravik.my.vantegrateos.com` a la API
  (apuntando al host público ya sale solo; si el front llega por una red interna, forzar ese `Host`).
  `JWT_SECRET` del front = `JWT_SECRET` de `vars.env` (paso 1.1).
- [ ] **7.4 Desplegar y verificar.** `/catalogo` carga categorías y productos; el widget de chat envía un
  mensaje y lo ve en la consola (6.8).

### 8. n8n (`infra/n8n/workflow-sellium.json`)

- [ ] **8.1 `BRAVIK_BACKEND_URL`** = `https://bravik.my.vantegrateos.com/api` (con `/api`, como hoy; los
  nodos `display-name`, `needs-human`, `customers/from-agent` y `assistant-runtime-configs/.../published`
  conservan su ruta).
- [ ] **8.2 Nodo "07 · Obtener runtime publicado1"** (`GET /assistant-runtime-configs/{botId}/published`,
  hoy sin credenciales): agregar `Authorization: Bearer <N8N_PROVIDER_TOKEN>` (credencial HTTP Header
  Auth, la misma de los nodos `display-name`/`needs-human`). Si `N8N_PROVIDER_HMAC_KEY` está definido,
  agregar también `X-Webhook-Timestamp: <unix>` y `X-Webhook-Signature: t=<unix>,v1=<hex>` con
  `HMAC-SHA256(clave, bytes exactos del cuerpo)` (en un GET, cuerpo vacío); `t` igual en ambos. Sin
  token: 401 `PROVIDER_UNAUTHORIZED`.
- [ ] **8.3 Pedidos.** `/orders/from-agent` -> `/v1/n8n/orders/from-agent` (URL completa
  `https://bravik.my.vantegrateos.com/api/v1/n8n/orders/from-agent`), con el bearer (+HMAC) y
  `X-Agent-Session-User` = **UUID de un usuario activo** del tenant (el admin de bravik sirve; un
  UUID desconocido o malformado da 400). Cuerpo: `{customerId, notes?, items[{productId, qty}]}`.
  El backend actúa como ese usuario: necesita `orders:create` y editar `customerId` (y `notes` si
  se manda); sin eso responde 403 y no escribe nada.
- [ ] **8.3b Clientes.** El nodo `customers/from-agent` también tiene que mandar
  `X-Agent-Session-User` (el mismo UUID de 8.3); sin el encabezado responde 400. Ese usuario necesita
  `customers:create` y editar `Name` y `phone` (el `system_administrator` de bravik ya los tiene).
  Actualizar el workflow **en el mismo deploy** que lleva este cambio.
- [ ] **8.4 Preview de pedido** (`workflow-preview-vantos.json`): `POST
  https://bravik.my.vantegrateos.com/api/v1/n8n/orders/preview` con el mismo bearer (+HMAC); no lleva
  `X-Agent-Session-User`.
- [ ] **8.5 Quitar `POST /chat/messages`.** Borrar el nodo (`:995`) que copiaba mensajes al backend: el
  backend guarda cada mensaje al recibirlo y ya no expone esa ruta.
- [ ] **8.6 Contrato del webhook del bot (flujo padre).** El backend llama a `N8N_WEBHOOK_URL` con
  `{waId, displayName, wamids[], userMsg, adjuntos: [], businessPhoneNumberId, channel, conversationId,
  tenant (slug), entorno}` (`entorno` = `prod` por tenant, configurable en
  `PUT /api/v1/admin/settings/bot-environment`). El flujo debe aceptar `entorno`, `wamids` y `tenant` y
  **responder** (síncrono) un JSON `{"replies": ["..."]}` (o un único `output`/`text`/`message`);
  `{"needsHuman": true, "needsHumanReason": "..."}` pide un operador. Ya no debe enviar a Meta ni copiar
  a `/chat/messages`: el backend es el único que envía (outbox, D56).
- [ ] **8.7 Verificar.** Un mensaje por el chat web obtiene la respuesta del bot en el poll (6.7) y la
  ejecución de n8n no devuelve 401/404.

### 9. Meta (WhatsApp Cloud API)

Los canales se administran en Configuración → Sellium → Canales, o por la API
`/api/v1/admin/integrations/channels` (requiere `setup:manage`, `tool.sellium-channels:execute` y la
licencia `sellium-chat` o `arconte`; una empresa solo con Arconte no tiene la página y usa la API). Con
claves cargadas, crear una línea, encenderla o apagarla pide además `tool.external-credentials:execute`.
Con `TOKEN` del admin y
`B=https://bravik.my.vantegrateos.com`:

- [ ] **9.1 Línea (`phone_number_id`).**
  ```sh
  curl -sS -X POST $B/api/v1/admin/integrations/channels/lines -H "Authorization: Bearer $TOKEN" \
    -H 'Content-Type: application/json' \
    -d '{"channel":"Whatsapp","externalLineId":"<PHONE_NUMBER_ID>","displayName":"Bravik Tool WhatsApp"}'
  ```
  409 `DUPLICATE_CHANNEL_LINE` = ese número ya está registrado (aquí o en otro tenant).
  Opcional por línea: `accountId` (identificador de la cuenta de WhatsApp, WABA, solo dígitos),
  `accessTokenCredential` y `appSecretCredential` (identificador de una credencial `bearer` de
  Setup > Credenciales externas; sin ellos la línea usa las de 9.2; nombrarlas pide además
  `tool.external-credentials:execute`, y una credencial en uso no se puede quitar ni cambiar de tipo). Se cambian con `PATCH
  .../lines/{id}` (`null` vuelve a las de la empresa). Cada respuesta sale por el número del último mensaje del cliente al
  escribirla (y lo conserva), y un evento solo se acepta si está firmado con el secreto de su línea.
- [ ] **9.2 Credenciales** (de a una; el valor es de solo escritura, nunca se devuelve):
  ```sh
  curl -sS -X PUT $B/api/v1/admin/integrations/channels/credentials/verify_token  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"value":"<VERIFY_TOKEN elegido>"}'
  curl -sS -X PUT $B/api/v1/admin/integrations/channels/credentials/app_secret    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"value":"<APP_SECRET de la app de Meta>"}'
  curl -sS -X PUT $B/api/v1/admin/integrations/channels/credentials/access_token  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"value":"<TOKEN PERMANENTE del System User>"}'
  ```
  `verify_token`: string cualquiera de 8-4096 caracteres imprimibles que elegís vos y repetís en Meta.
  `access_token`: token **permanente** de un System User con permiso sobre la línea.
  **Verificación:** `curl -sS $B/api/v1/admin/integrations/channels -H "Authorization: Bearer $TOKEN"` ->
  `encryptionEnabled: true`, la línea `isActive: true` y las tres credenciales `configured: true` (solo se
  ve la huella de 4 caracteres). `encryptionEnabled: false` / 503 `INTEGRATIONS_NOT_CONFIGURED` = falta
  `CHANNEL_SECRETS_KEY`.
- [ ] **9.3 Desconectar el receptor de dapsa.** En n8n, desactivar `WF-receptor-meta-prod` (dapsa) **para
  ese número** (o quitar ese `phone_number_id` de su alcance): Meta entrega un solo webhook por app/número;
  si el receptor sigue activo, los mensajes irán a n8n y no al backend.
- [ ] **9.4 Webhook en la app de Meta** (Webhooks -> WhatsApp Business Account):
  - Callback URL: `https://bravik.my.vantegrateos.com/webhooks/meta/bravik`
  - Verify token: el `verify_token` de 9.2
  - Suscribir el campo **`messages`** (incluye mensajes y estados sent/delivered/read/failed)
  - La firma `X-Hub-Signature-256` se valida con el secreto de cada línea (el propio, o el `app_secret` de 9.2).

  **Verificación:** al guardar, Meta hace un GET de verificación: debe quedar "verificado". A mano:
  ```sh
  curl -sS "https://bravik.my.vantegrateos.com/webhooks/meta/bravik?hub.mode=subscribe&hub.verify_token=<VERIFY_TOKEN>&hub.challenge=abc123"   # abc123
  ```
  Un token incorrecto da 403. Luego mandar un WhatsApp al número: aparece en la consola (conversación
  nueva, canal Whatsapp) y el bot responde (la respuesta sale por el backend; ver `$C logs core-api` si
  no).
  **Desde el servidor (S29), en vez del panel:** con el WABA cargado en la línea, `POST
  $B/api/v1/admin/integrations/channels/lines/<ID>/connect` suscribe la cuenta y le da a Meta la dirección
  solo para ese número (el token necesita `whatsapp_business_messaging` y `whatsapp_business_management`);
  `.../test` repite las comprobaciones sin cambiar nada y `.../disconnect` devuelve la dirección de la app.
  Los avisos de plantillas no siguen el desvío por número.
  Para que en un número contesten solo personas: `PATCH .../lines/<ID>` con `{"responder":"people"}`
  (`assistant` es el valor por defecto).
- [ ] **9.5 `META_GRAPH_BASE_URL`** en `vars.env` = `https://graph.facebook.com/v25.0` (solo https; un
  `http://` hace fallar el arranque). Tras cambiarlo: `$C up -d --no-deps core-api`.

---

## 10. Monitoreo post-switch (primeras 24-72 h)

```sh
$C ps && $C logs -f core-api | grep -Ev '"level":"INFO"'       # errores y warnings
$C exec postgres psql -U vantegrate_migrator -d vantegrate -Atc \
  "select state, count(*) from jobs group by 1"                       # cola del bot: sin 'dead' creciendo
$C exec postgres psql -U vantegrate_migrator -d vantegrate -Atc \
  "select status, count(*) from chat_outbound_messages group by 1"    # outbox: 'dead'/'failed' = revisar last_error
```

Qué mirar: `readyz` sano; 5xx en logs; 429 `RATE_LIMITED` de usuarios reales (si aparecen para todos,
`TRUSTED_PROXIES` está mal); `dead` en la outbox (códigos Meta: 131047 = fuera de la ventana de 24 h,
190 = token inválido) y en `jobs` (n8n caído o contrato del bot roto); mensajes del cliente sin
respuesta del bot. Los mensajes `failed`/`dead` se reintentan desde la consola (`POST
/api/chat/conversations/{id}/messages/{messageId}/retry`, salvo 131047).

### 10.1 Medición T10e2 (índice de campos)

T10e2 (lecturas de lista/orden/filtros usando `custom_object_field_index`) se **pospuso hasta el ensayo
de cutover** (L111). Hoy la tabla de índice **se mantiene** en cada escritura (T10e1) pero **no existe un
interruptor de lectura**: el camino de lectura todavía ordena y filtra sobre el JSONB (4-9 ms en 20k
filas frente al SLO de 180 ms, L101). Por lo tanto este paso **registra la línea base**; T10e2 queda como
seguimiento y solo se hace si los números reales lo piden:

1. Con datos reales (o tras cargar el catálogo), medir latencia p50/p95 de
   `GET /api/v1/objects/<Objeto>/records?sort=<campo>&limit=50` y de la misma lista con un filtro de
   comparación sobre un campo `isIndexed`, usando el `request_id`/latencia de los logs o `curl -w
   '%{time_total}'` (>= 30 repeticiones por consulta), anotando el tamaño de la tabla de records.
2. Guardar los resultados en el log de `odd/tasks/rust-backend-migration.md` (T15). Criterio sugerido:
   si el p95 de lista/filtro supera el SLO (180 ms) con el volumen real, abrir T10e2 (JOIN al índice con
   `is_indexed` en `SortTarget`/`Leaf`); si no, seguir sin el switch.

## Rollback

El TS no se apaga hasta terminar el monitoreo, así que revertir es **reapuntar**, sin tocar datos del
TS (no se migró nada):

1. **Meta (primero, si ya lo cambiaste):** devolver la Callback URL de la app de Meta al webhook de
   n8n/dapsa y reactivar `WF-receptor-meta-prod` para ese número.
2. **n8n:** restaurar `BRAVIK_BACKEND_URL` al host TS, revertir los nodos (`/orders/from-agent` sin
   `/v1/n8n`, nodo 07 sin bearer si el TS no lo pide, reponer `POST /chat/messages`) o reimportar el
   `workflow-sellium.json` anterior.
3. **Front:** restaurar `API_URL` / `NEXT_PUBLIC_API_URL` y el `Host` al backend TS, y volver a la rama
   anterior de `braviktools-front` (el widget asíncrono de `feat/async-web-chat` no funciona contra el TS).
   `JWT_SECRET` del front vuelve al del TS.
4. Dejar el stack Rust levantado (no recibe tráfico) para analizar, o detenerlo:
   `$C stop core-api`. Los datos creados en Rust (conversaciones, pedidos de prueba) no se pasan al TS.
5. Rollback de la imagen (solo la API Rust): el CD guarda la anterior en
   `/opt/vantegrate-core/.previous_image`; las migraciones son hacia adelante únicamente.

**Verificación del rollback:** el flujo anterior vuelve a funcionar de punta a punta (catálogo, chat web
con respuesta, mensaje de WhatsApp respondido por el flujo n8n anterior).

## Preguntas abiertas

- Dominio base real (`my.vantegrateos.com`) y opción de TLS (wildcard vs host por tenant).
- Email real del admin inicial de bravik.
- Proveedor S3 para imágenes de producto y clave de OpenRouter (solo si la demo los usa).
- Quién carga el catálogo inicial (greenfield: la base arranca vacía).
