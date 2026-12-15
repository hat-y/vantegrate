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
