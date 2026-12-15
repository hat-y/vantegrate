# Perfil: nombre editable y rol visible

Cada persona puede editar su nombre y ve su rol debajo del nombre, arriba a la derecha. El admin puede editar el nombre de cualquier usuario.
Rama `feat/profile-name-role` desde `main`.

## Specs

- **S1 · Nombre y rol arriba a la derecha.** "Porque arriba a la derecha no aparece mi nombre en vez de poner lo del Bravik Tool Admin? Estaria bueno ver mi nombre" / "Claro, pero abajo no me dice que soy admiinstrador por ejemplo, u operador." Debajo del nombre se muestra el conjunto de permisos principal (por ejemplo «Facundo Gayoso · Administrador»), no el rol de jerarquía ("Si el conjunto de permisos").
- **S2 · Nombre editable.** Decisión: "Sí, las dos cosas". «Mi nombre» en la página de la cuenta (junto a «Cambiar contraseña»); el admin (`setup:manage`) edita el nombre de cualquier usuario en Setup › Usuarios. Nombre no vacío, hasta 120 caracteres, auditado.
- **S3 · Página «Mi perfil».** "En cambiar contrasenia se hace esto? No se si deberia ser asi" → decisión "Si hacelo asi". Página «Mi perfil» para cualquier usuario, desde el menú de usuario (no Setup). Datos personales: nombre editable, email y rol de solo lectura. Seguridad: «Cambiar contraseña» con la barra de fortaleza. El menú queda «Mi perfil» + «Cerrar sesión». El cambio de contraseña obligatorio (`PASSWORD_CHANGE_REQUIRED`) sigue funcionando igual.

## Tasks

| ID | Specs | Tarea | Ruta | Commit |
|---|---|---|---|---|
| T1 | S1, S2 | Rol en `/me` y en el menú de usuario; editar nombre propio y de otros (API + web), tests y e2e | worker | 39980b6, 4ccbb34 |
| T2 | S3 | Página «Mi perfil» (datos personales + seguridad), entrada en el menú, compatibilidad del cambio obligatorio | worker | 0f15638 |

## Log

- **L1** "Porque arriba a la derecha no aparece mi nombre en vez de poner lo del Bravik Tool Admin? Estaria bueno ver mi nombre". Se explicó que la cuenta usada es la admin del alta (`test@test.com`, nombre «Bravik Tool Admin»).
- **L2** "Claro, pero abajo no me dice que soy admiinstrador por ejemplo, u operador." Decisión: "Sí, las dos cosas". Hoy `/me` no devuelve la etiqueta del rol; `layout.tsx:39-49` le pasa al shell solo `profile` ('admin'/'user'/role_key).
- **L3** Gates: fmt, clippy y cargo test en verde; contratos 42 suites OK (en la primera corrida falló `job_queue::claim`, flaky conocido por la carga de la máquina); web typecheck, lint y tests (también con TZ=UTC); e2e completo 68 passed / 2 skipped. Revisión nativa de 39980b6 aprobada; avisos: R3-001 (`/me` abre una segunda transacción para el rol) y R3-002 (falta el caso rol + conjunto de permisos en el test).
- **L4** En la demo: "Igual todos los que no sean admin no van a poder ver setup [...] En cambiar contrasenia se hace esto? No se si deberia ser asi". Propuesta «Mi perfil» aceptada: "Si hacelo asi". Se agregan S3 y T2.
- **L5** T2 (S3): `/account` «Mi perfil» (Datos personales: nombre editable, email y rol de solo lectura; Seguridad: cambio de contraseña con barra de fortaleza); el menú queda «Mi perfil» + «Cerrar sesión». `/account/password` queda solo para el cambio obligatorio (el gate sigue redirigiendo ahí); una visita normal redirige a `/account#seguridad`. «Tu nombre» salió de la página de contraseña.
- **L6** Sobre qué mostrar bajo el nombre (rol de jerarquía o conjunto de permisos): "Si el conjunto de permisos". El menú y «Mi perfil» muestran el conjunto de permisos principal de la persona (el que da `setup:manage` si lo tiene, si no el primero asignado por nombre), no el rol de jerarquía. S1 cambia en ese sentido.
- **L7** Implementa L6 (S1): `/me` devuelve `permissionSetLabel` (antes `roleLabel`, DTO typeshare regenerado) = conjunto principal: el que da `setup:manage` (directo o por grupo), si no el primero asignado por nombre; `null` sin conjuntos (el rol de jerarquía ya no cuenta). Se calcula en la misma transacción de `/me` (cierra R3-001) y, si falla la consulta, queda `null` con un warning sin romper `/me`. Menú: «Sin conjunto de permisos» si es `null`; «Mi perfil»: la línea «Rol» pasa a «Conjunto de permisos». Tests: `auth_rust/profile.rs` (admin, solo operador, rol + conjunto = conjunto (R3-002), sin conjuntos, `setup:manage` por grupo), vitest de menú y Mi perfil, e2e `profile.spec.ts`. Gates en verde: fmt, clippy (+ `--workspace --tests`), `cargo test --workspace`, typeshare, contratos exit=0, web typecheck/lint/tests (también `TZ=UTC`). e2e: 71 passed, 3 skipped, 1 failed (`password.spec.ts` forzado), ajeno al cambio: `run-e2e.sh` llama a `provision` sin SMTP desde el merge de main (hay que corregir el script, fuera de esta superficie).
- **L8** Merge con main (f3d7ef3), que trajo el rediseño de Setup de otra sesión (PR #72). Se conserva la ficha de usuario nueva y «Editar nombre» pasa al panel de perfil de esa ficha (`ProfilePanel` + `RenameUserModal`). Typecheck, lint, tests web (3262, también con TZ=UTC), cargo y typeshare en verde. Contratos y e2e pendientes: el e2e está roto en main por a8a69e3 y se arregla en `fix/e2e-provision-mailer`.
- **L9** Después del merge con main y del arreglo del runner (PR #74): suite de contratos completa en verde (42 suites) y e2e completo con el modelo simulado, 79 passed. Se ajustó `profile.spec.ts` al rediseño: primero abre la ficha del usuario y el nombre aparece más de una vez.
