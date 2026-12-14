# Runbook: provisionar un tenant de producción

Comando (T15, ADR-0001 D67):

```
MIGRATION_DATABASE_URL=postgres://vantegrate_migrator:...@host/db \
  vantegrate-core-api provision --file deploy/tenants/<slug>.toml
```

Corre como rol migrador (el rol de la app no puede escribir `tenants`). No usa `SEED_PASSWORD` ni
`dev_fixture`: `seed-dev` es solo para desarrollo y tests.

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

- Usuario nuevo: contraseña aleatoria de un solo uso (32 caracteres, 192 bits); se guarda solo el
  hash argon2id y se imprime **una vez** `email<TAB>password` en stdout (los mensajes van a stderr).
  Guardarla en el gestor de secretos y entregarla por un canal seguro. El usuario queda con
  `must_change_password = true`: puede iniciar sesión, pero toda ruta de la API (salvo `/me`,
  `logout`, `refresh` y `POST /api/v1/auth/password`) responde 403 `PASSWORD_CHANGE_REQUIRED` y la
  web lo lleva a `/account/password` hasta que elija una contraseña propia.
- Usuario existente: no se toca (ni contraseña, ni rol, ni asignaciones).
- Idempotente: una segunda corrida no cambia nada ni imprime contraseñas. Cada corrida reaplica
  nombre del tenant, perfiles, permission sets y sus grants, grupos y licencias desde el archivo:
  editar eso a mano en la UI se pierde en la próxima corrida; para cambios permanentes, editar el
  archivo.

## Primer ingreso y cambio de contraseña

La contraseña impresa es temporal (S29, como Salesforce). Al cambiarla en `POST /api/v1/auth/password`
(`currentPassword` = la impresa, `newPassword` de al menos 12 caracteres, distinta de la actual y del
email) se limpia el flag y se revocan las demás sesiones del usuario; la sesión que hizo el cambio
sigue activa. Los usuarios de `seed-dev` y los creados con `register` no tienen el flag.

## Verificación

`scripts/contracts/run-rust.sh` ejecuta la suite `provision_rust` (primer run, login con la
contraseña impresa, segundo run sin cambios ni salida, rechazo de `dev_fixture` y `CHANGE-ME`,
usuarios existentes intactos, usuarios aprovisionados con `mustChangePassword` y bloqueados con 403
`PASSWORD_CHANGE_REQUIRED` hasta cambiar la contraseña).

## Desde GitHub (workflow `provision`)

Actions › provision › Run workflow (tenant `bravik`), con aprobación del entorno `production`.
Copia `deploy/tenants/<slug>.toml` a `/opt/vantegrate-core/tenants/`, corre `provision` y recrea
`core-api`. Descarta el stdout (las contraseñas de usuarios nuevos nunca llegan al log): a los
usuarios nuevos se les manda el enlace desde Setup › Usuarios.
