# Rediseño de Configuración (Setup) y Mi perfil

Llevar a la app el prototipo aprobado el 2026-12-22, primero con los datos que ya existen y después lo que necesita backend. Todo en `core`, sin nada de un cliente en particular.
Rama `feat/setup-vantegrate-look` (sale de `main` 59e5d2ac, solo tiene diseño y documentos, sin pushear). Historia de las decisiones: `odd/tasks/apps-ui-consistency.md`, L19 a L45.

## Retomar acá (2026-12-22, tercera sesión)

Rama `feat/setup-permissions`, encadenada sobre `feat/setup-people-mail-credentials`, `feat/setup-menu-home`, `feat/setup-base` y `feat/setup-vantegrate-look`. Nada pusheado. T1 a T11 construidas y verificadas. T5 cerrada: verificador independiente en «listo».

1. **T12**: la medida (366 vistas, 3 tamaños), las 81 pruebas de navegador y `scripts/check.sh` están en verde, y las capturas se miraron. Falta que el usuario lo vea funcionando y la prueba con 5 personas.
   La revisión de Gentle AI no corrió: el cambio desde `b037562c` supera su límite de tamaño (`lens_context_budget_exceeded`). Va en cada PR, al partir la rama para publicar.
2. **T19** construida y verificada en `feat/tab-in-menu` (sale de `feat/setup-permissions`, sin pushear). Trae la migración `0083`: comparar el número con `main` antes de publicar. Falta decidir cómo publicar las ramas.
3. Después, parte B, desde T13.

## Cómo arrancar en otra sesión

1. Leer este documento hasta `## Log`, `design/setup-combinado/reglas.md` y `DESIGN.md` §2, §3 y §5.
2. Abrir el prototipo: herramienta `gentle_design`, acción `open`, con `setup-combinado` (resumen, personas, permisos, perfil), `setup-combinado-apps` (Sellium, Arconte, VantiOS), `setup-combinado-empresa` (empresa, correo, credenciales) y `setup-combinado-modales`. Desde cualquier pantalla se navega todo.
3. Empezar por T1. Una rama por PR, salida de `main`; esta rama va primero, como PR de diseño, o se usa como base.

- **El prototipo manda en aspecto y textos; la app de hoy manda en funciones.** Si a una pantalla le falta algo que hoy existe, es un error del prototipo: se conserva y se avisa.
- En este plan las pantallas se nombran por su identificador: `permiso-app` es el archivo `*-permiso-app-{escritorio,laptop,celular}.html`. Los modales empiezan con `m-`.
- Los datos del prototipo son inventados. «Compras» y las apps de `permiso-muchas` son ejemplos: no se programan.
- Para cambiar el prototipo: editar `design/setup-combinado/generator/mkv11_run.py` y correr `bash design/setup-combinado/generator/build.sh`, que lo regenera y lo mide.

## Specs

- **S1 · Aspecto.** "Me gusta el azul en los resumenes pero no estamos haciendo buena combinaciones". Un bloque azul por pantalla, el resto blanco sobre el beige, dorado para una sola cosa. Fondo, encabezado y logo actuales; menú lateral siempre visible y un solo buscador, el del encabezado.
- **S2 · Medido.** "necesito que todo esto este comprobado porque siento que estamos armando asi porque si". "acordate de siempre aplicar lo que aprendimos, tanto de texto, interlineado, containers etc etc, esto en cada vista que toquemos". Cumplir `reglas.md` en cada vista a 1440, 1280 y 390 px, comprobado contra la app y no solo contra el prototipo.
- **S3 · Tablas y filtros.** "Acordate que las tablas y demas deberian de ser la que utiliza por defecto". Siempre `SetupList` + `DataTable`, buscador y filtros con nombre adentro, cantidad abajo, acciones en «…». "Los filtros las flechas se ven raras": flecha propia en todos los desplegables.
- **S4 · Nada medio vacío ni de relleno.** "hay varias UI que son asi como medias vacias, esto no me gusta mucho". Se juntan pantallas: Código fiscal en «Lectura y aprobación», Pantallas y exportación en «Canales y exportación», Moneda en «Datos de la empresa». No se explica lo que ya se ve.
- **S5 · Resúmenes.** "Cada aplicacion estaria bueno que tengan el principio como un resumen". Uno de la empresa, uno de aplicaciones y uno por app. "me gusto eso de configuraciones que se entraron". Barras rectas, sin anillos, con escala. Resumen de VantiOS dice si se usa y responde bien; Consumo, cuánto cuesta. Un dato que no existe no se muestra ni se inventa.
- **S6 · Conjuntos de permisos.** Pestañas Resumen, Permisos y Personas. "Acordate que despues van a haber mas aplicaciones quizas o mas permisos y esto se va a volver un lio": Permisos es una tabla con una fila por app, y al entrar se ven solo sus pantallas (con datos, registros y campos en la misma fila) y sus acciones. El buscador encuentra lo de adentro. «Puede entrar»: No / Sí / Sí, fuera del menú. En la lista, "solo poner cuantas personas tienen eso". Los permisos guardados no cambian.
- **S7 · Grupos.** "eso no deberia ser tabla tambien o algo asi?". Tabla por defecto y pestañas Resumen, Conjuntos (con excepciones) y Personas.
- **S8 · Modelo de IA.** "no deberia ir cada una en su respectiva aplicacion?". Una página en cada app (el general o uno propio) y la general en VantiOS. Rutas y permiso de hoy.
- **S9 · Apps de la empresa.** "Esto seria las aplicaciones que tiene activada la empresa nomas no?". Qué tiene la empresa, cuántas personas entran, orden y nombre de las pantallas, y quién entra a cada una y por cuál conjunto. Sin interruptores de visibilidad.
- **S10 · Contratación.** "me gustaria tambien poder poner tambien si esta contratada o no digamos, esto es importante". El cliente ve el estado; lo cambia Vantegrate (**supuesto sin confirmar**, ver Decisiones).
- **S11 · Credenciales.** "deberia de poder reemplazar solo la key no? o algo mas segun lo que sea esa credencial". Una página por credencial: reemplazar solo la clave, nombre, conexión, quién la usa, probar y quitar. Cambiar la dirección o cómo se conecta pide la clave otra vez.
- **S12 · Correo.** "En el de correo si hay mas casillas como se veria?". Hasta 3, tarjetas; desde 4, tabla con los problemas primero.
- **S13 · Mi perfil.** "En el perfil me gusta como quedo tambien asi como esta, y esto lo va a ver seguro solo el usuario". Foto, nombre, cargo, teléfono; cambiar el correo propio; "en cerrar mis otras sesiones le mostraria en donde esta abierto". Sin preferencias ni «Qué podés hacer».
- **S14 · Cambio de correo propio.** Contraseña actual, correo nuevo, enlace de 24 h al nuevo, aviso al actual, y estado pendiente con «Enviar de nuevo» y «Cancelar cambio».
- **S15 · Modales.** "no me estas mostrando los modales porque eso tambien supongo que cambia un poco". `Modal` de siempre: título, descripción, cierre y botones; en celular, los formularios largos ocupan toda la pantalla (`mobileSheet`).
- **S16 · Todo en core, y web lista para celular.** "Claro igual todo esto va en core". 44 px de toque en celular y nada fuera de la pantalla.
- **S17 · Pantallas de datos, como Salesforce.** "Hagamoslo como en SF, pero si tenemos un campo dentro de otro registro en otra app que se pueda ver, se entiende? Asi como hace sf". En las pantallas de un objeto (Clientes, Pedidos, Productos, Categorías), «Ver» decide si se accede a los datos y «En el menú» (Sí / No) solo si la pantalla aparece en el menú; se elige únicamente con «Ver». Fuera del menú se llega por enlace. Un campo que apunta a otro registro abre ese registro si la persona puede ver ese objeto y ese registro, aunque su pantalla esté fuera del menú o no tenga la app; sin «Ver», no lo abre. Nadie gana ni pierde acceso a los datos, y a nadie le desaparece una pantalla del menú por el cambio.
- **S18 · Prácticas de frontend.** "derived state (nada de useEffect) / URL as state / optimistic updates / stale-while-revalidate / cache invalidation / request deduplication / prefetching / AbortController / virtualized lists / code splitting / lazy loading / focus trap / keyboard nav / zero layout shift (CLS)". Se aplica donde una persona lo nota; no se agrega donde no aporta (por ejemplo, listas virtualizadas en listas con páginas, ni cambios optimistas en permisos, claves o dinero).
- **S19 · Ajustes después de probarlo.** (a) "esto no me gusta que este: Este conjunto tiene 2 permisos que esta pantalla no muestra. Se conservan al guardar. / En naranja, los permisos delicados: eliminar, ver o cambiar lo de todos y lo que no se puede deshacer." (b) "El icono que tiene vantios es el que se mueve, me gustaria que sea el que tiene el favicon, obvio el chat si tiene que tener el animado pero en todo lo demas si quiero que tenga el que no es animado." (c) "El administrador deberia de tener todos los permisos." (d) "El nombre y descripcion se ve muy mal digamos, como que no me gusta mucho, hablo de los permisos." (e) "Desde permisos al entrar a personas, no se puede ir directamente a la persona." (f) "Estaria bueno que el admin tambien pueda ponerle una foto al usuario por si el usuario tiene problemas. Obvio esto con permisos". (g) "Falta cargar para que lo tenemos digamos es obvio que nos falta." (h) "Si se utilizan ambas divisas que sucederia?" (i) "En apps de la empresa deberian aparecer Revio tambien, por si agrego revio, pero claro solo el admin puede contratar o no contratar".

## Decisiones pendientes

- **D1 (bloquea T17):** ¿la contratación la cambia solo Vantegrate? Se dibujó así; el usuario no lo confirmó.
- **D2 (bloquea T17):** desde dónde crea Vantegrate apps y pestañas, que salen de la vista del cliente. Hasta resolverlo, la función de hoy no se borra: queda fuera del rediseño visible, pero accesible.
- **D4:** resuelta por el usuario, ver S17 y T19.
- **D3 (T18):** qué opciones de correo tomadas de Salesforce se hacen. Orden sugerido: quién puede escribir, responsable por casilla, responder desde la casilla.

## Tasks

### Parte A · Rediseño con los datos de hoy (solo web, sin migraciones)

- [x] T1 (S1, S2, S3, S16) **Base.** PR 1. Pasar `reglas.md` a `DESIGN.md` §2, §3 y §5 y resolver lo que choca: hoy el H1 es de 28 px en el documento y 24 en la app, y §5 pide títulos de tarjeta en gris y el prototipo los usa en azul. Piezas en `core/setup/components/ui`: bloque azul, secciones de una columna y con columna derecha, pestañas, flecha en `setupInput` de tipo select, opción con círculo. Compartir en `core/components/ui` las barras (`BarList` de Arconte) y el gráfico por día (`UsageChart` de VantiOS); ECharts queda solo para reportes de la IA. Llevar `check-rules.cjs` a un control que corra contra la app levantada con `scripts/dev/vantios-demo.sh`. Pantallas: `reglas`, `modelo-propio`, `consumo` como muestra. · worker · aa9ccaed, 2c511c69
- [x] T2 (S1, S5) **Menú lateral e inicio.** PR 2. Áreas Resumen, Personas y acceso, Empresa, Integraciones y Aplicaciones. `/setup` pasa a ser el resumen de la empresa. «Entraste hace poco» sale de `core/tabs` (solo ese navegador). «Para revisar» usa solo lo que ya se consulta. Pantallas: `resumen`, `rapps`, `lista`. · worker · f14b16fc
- [x] T3 (S3, S15) **Usuarios.** PR 3. `usuarios`, `usuario` y `m-usuario-*`. Sin «Último ingreso» hasta T13. · worker · 5fd73899
- [x] T4 (S6, S15) **Conjuntos de permisos.** PR 4, solo. `permisos`, `permiso`, `permiso-permisos`, `permiso-app`, `permiso-personas`, `permiso-muchas` (prueba de volumen), `m-conjunto-*`, `m-salir`. Mismo borrador único y un solo guardado. **Prueba clave:** abrir y guardar un conjunto sin tocar nada no cambia ningún permiso, y cada permiso del catálogo se puede ver y cambiar en la pantalla nueva. Los permisos sin app van en «Configuración». · worker + verificador · Risk: item 2 · cdf41056
- [x] T5 (S7, S15) **Grupos.** PR 5. `grupos`, `grupo`, `grupo-conjuntos`, `grupo-personas`, `m-grupo-*`. Las excepciones no cambian. · worker · Risk: item 2 · bff017ee, ceff6fa8, 313a1d2d, 83af498d, e8acb441, 36cf88c2
- [x] T6 (S4, S9, S15) **Empresa y sus apps.** PR 6. `empresa` (con Moneda), `menu`, `menu-app`, `m-pantalla-*`. Sin «Ocultar». **Antes:** contar por cliente las apps y pestañas con `is_active = false` (solo lectura) y decidir caso por caso para que no aparezcan de golpe. «Quién entra» se calcula con los permisos efectivos del servidor, no en la web. · inline · Risk: item 2 · da1e7ebb, 19121d02
- [x] T7 (S12, S15) **Correo.** PR 7. `correo`, `correo-pocas`, `casilla`, `m-casilla-*`. Lo marcado «Propuesta» no se dibuja en la app. La dirección para reenviar es el alias, nunca la del cliente. · worker · 8f5cb19e
- [x] T8 (S11, S15) **Credenciales, primera parte.** PR 8. `claves` y la página de cada una (`clave-*`) con lo que hoy devuelve la API; lo de T16 no se muestra. Las que maneja un canal quedan de solo lectura. · worker · Risk: item 2 · 109001fa, dac0904b
- [x] T9 (S4, S5, S8) **Sellium.** PR 9. `rs` (solo números que existen), `carpetas`, `asistente`, `modelo-sellium`, `modelo-propio`. · worker · a46b2d78
- [x] T10 (S4, S5, S8) **Arconte.** PR 10. `ra`, `canales` (suma Pantallas y exportación), `lectura` (suma Código fiscal), `alertas`, `modelo-arconte`. `ra` no repite Estadísticas: enlaza. · worker · bba37eb9
- [x] T11 (S5, S8) **VantiOS.** PR 11. `rv`, `vantios`, `modelo-general`, `consumo`, `instrucciones`, `conversaciones`. · worker · 587ff5c2
- [x] T19 (S17) **«En el menú» como Salesforce.** Rama `feat/tab-in-menu`, sale de `feat/setup-permissions`. Servidor, migración que conserva el menú de hoy, pantalla de permisos, resúmenes y enlaces entre registros de distintas apps. · workers + verificador («listo»); falta la revisión humana · Risk: items 1 y 2 · 840324b1, 18aa308f, ffdbfc30, edbf8915, b5485565, b047484c, 446cd449
- [ ] T20 (S18) **Prácticas de frontend.** Rama `feat/frontend-practices`, sale de `feat/tab-in-menu`. (a) Configuración: menú y listas al día después de cada cambio, filtros en la dirección, una sola consulta por dato, esqueletos del tamaño final. (b) Registros y app: nombres de referencias sin pedidos de a uno, búsqueda sin tope ni respuestas viejas, chat de VantiOS cargado aparte, menú de fila y filas con teclado, estados derivados sin efectos. · workers + verificador · Risk: none
- [ ] T21 (seguridad) **CSP, origen, límites y dependencias.** CSP en modo aviso primero y demás encabezados; control de origen en todos los cambios; límite de pedidos en webhooks y VantiOS; vulnerabilidades conocidas y `--locked` en el CI. Sin arrancar: el usuario pidió primero el frontend. · Risk: items 2 y 5
- [ ] T22 (S19a-e) **Ajustes después de probarlo.** Ningún permiso sin control («Ver consumo» de VantiOS suma el suyo y se retira la pestaña vieja `arconte.process`), sin el aviso ni la leyenda naranja; ícono fijo de VantiOS fuera del chat; el conjunto Administrador del sistema con todos los permisos, también los que se agreguen después; nombre y descripción se editan desde el título, como en Usuarios; de Personas se entra a la persona. · Risk: items 1 y 2
- [ ] T12 (S2) **Auditoría final de la parte A.** Control contra la app en los tres tamaños, capturas y revisión a ojo de cada vista y modal, y prueba con 5 personas (tareas en `reglas.md`). · verify + usuario

### Parte B · Necesita backend

- [ ] T13 (S13, S14) **Sesiones, último ingreso y correo propio.** Migración: `refresh_tokens` hoy no guarda dispositivo, lugar ni última actividad; las sesiones ya abiertas dicen «Dispositivo desconocido». Decidir qué se guarda de la IP y por cuánto tiempo. Ruta propia en `/api/v1/me` que reutiliza el cambio de correo de administradores (`users.rs`, 24 h) y pide la contraseña. Pantallas `perfil`, `perfil-pendiente`, `m-perfil-correo`, `m-perfil-clave`. · Risk: items 1 y 2
- [ ] T14 (S13, S19f) **Foto.** Migración, subida y borrado de la foto propia, y la de otra persona con un permiso nuevo y «Administrar Configuración»; mostrarla en encabezado, listas y consola. `m-perfil-foto`. Adelantada por S19f. · Risk: items 1 y 2
- [ ] T14b (S13) **Cargo y teléfono.** · Risk: item 1
- [ ] T15 (S5) **Números que faltan.** Primera respuesta, resolución, resueltos sin una persona, chats sin carpeta, por día y por canal; conversaciones de VantiOS por día, marcadas como malas y con error (confirmar primero si se registra); costo por conversación. Definiciones y fuentes en `reglas.md`. · Risk: none
- [ ] T16 (S11) **Credenciales, segunda parte.** Hoy el `PUT` exige el secreto y el registro entero: agregar cambio parcial. El servidor rechaza cambiar dirección o conexión sin la clave. Probar credenciales genéricas sin permitir direcciones internas (mismo cuidado que `email_imap.rs`). «Quién la usa» para los flujos. `m-clave-*`. · Risk: item 2
- [ ] T17 (S10) **Contratación desde una pantalla.** Bloqueada por D1 y D2. Hoy `tenant_modules` es de solo lectura para la API y la escribe el alta de clientes desde `deploy/tenants/*.toml`; no existe un usuario de Vantegrate. Requiere ese rol, escritura auditada y que el toml no pise lo que se cambió en pantalla. `menu-vg`, `m-app-*`. Dar de baja no borra datos ni permisos. · verificador y revisión humana · Risk: items 1 y 2
- [ ] T18 **Correo, ideas de Salesforce.** Bloqueada por D3.

## Rutas y permisos de hoy

| Hoy | Queda |
| --- | --- |
| `/setup/administracion/moneda` | Redirige a `empresa` |
| `/setup/administracion/navegacion` | Misma ruta, «Apps de la empresa» |
| `/setup/arconte/fiscal` | Redirige a `lectura` |
| `/setup/arconte/pantallas` | Redirige a `canales` |
| `/setup/{sellium,arconte}/modelo-ia` | Misma ruta; necesita `tool.vantios-models:execute` y la licencia |
| `/setup/administracion/vantios-consumo#modelos` | Redirige al modelo general, con ese mismo permiso |
| Correo, Credenciales, Conversaciones | Mismas rutas y permisos (`tool.email-mailbox`, `tool.external-credentials`, `tool.vantios-conversations`) |

Las redirecciones van en `core/setup/redirects.ts`. Al juntar pantallas, cada parte conserva su permiso y su licencia: quien no lo tiene no ve esa parte.

## Reglas de trabajo

- Cada PR: comportamiento de hoy cubierto antes de cambiarlo, tests en el mismo commit, `scripts/check.sh` en 0 y capturas en los tres tamaños para que el usuario lo vea funcionando antes de publicar.
- Nada se pushea, mergea ni despliega sin que el usuario lo pida. Mergear no despliega: `web-cd` y `backend-cd` son manuales.
- Los textos nuevos no usan palabras técnicas. Los números de migración se toman al momento (la última hoy es `0082`).
- PRs de unas 400 líneas cuando se pueda; T4 seguramente se parta en lista y resumen, y permisos por app.

## Log

- L1 (pedido original, 2026-12-22): "Escribi el plan nomas y yo en otra sesion inicio ese plan". Antes, sobre el diseño: "Ahora hagamos una ultima audiotira de todo el setup que hicimos, cada parte."
- L2 El usuario pidió el plan después de la auditoría final (43 pantallas y 39 modales medidos). D1 quedó sin respuesta y por eso T17 está bloqueada.
- L4 (usuario, 2026-12-22): "arrancá por T1".
- L5 (usuario, 2026-12-22): "Acordate de utilizar token de css y demas para no utilizar colores cualquiera, porque todoe so debemos de tenerlo bastante bien, creo que es una rules en el agent no??". Es la regla 5 de `AGENTS.md`. El bloque azul usa tokens `--color-panel*` derivados de los existentes y `uiConsistency.test.ts` rechaza colores literales en las piezas compartidas.
- L6 T1, rama `feat/setup-base` (sale de `feat/setup-vantegrate-look`). H1 en 24/32 y títulos de caja en azul. El control es `node scripts/setup-ui/check-rules.mjs`; mide cada pantalla como está y con datos de muestra (`states.mjs`), porque la demo no tiene consumo. Cada PR suma sus rutas.
- L7 Para T9 a T11: el prototipo elige el modelo con un desplegable y la app conserva el buscador con precios, porque el catálogo es largo. «Gasto de Sellium» muestra una barra: la API no separa por modelo dentro de una app. Los avisos todavía dicen «modelo ligero» y Consumo, «principal» y «de ahorro».
- L8 (usuario, 2026-12-22): "Si segui, todo lo que se hizo en esa sesion fue validado". T1 y el prototipo quedan validados; en T9 a T11 el modelo se elige con el desplegable del prototipo, con el precio junto al nombre y sin el nombre técnico. D1 y D2 se vuelven a preguntar antes de T17.
- L9 T2, decisiones técnicas: en computadora `/setup` es el resumen de la empresa; en celular `/setup` es la lista de áreas (`lista`) y el resumen vive en `/setup/resumen`. El resumen de aplicaciones es `/setup/aplicaciones`. Dentro de Configuración el buscador del encabezado encuentra ajustes primero y después lo que ya encontraba.
- L10 T2, rama `feat/setup-menu-home` (sale de `feat/setup-base`). «Chats sin carpeta» ya lo devuelve la API y se muestra; sigue faltando el resto de T15. No se muestran último ingreso, «Persona que nunca entró», primera respuesta, conversaciones por mes ni respuestas malas. En «Resumen de aplicaciones» las barras de VantiOS son gasto por día, porque no hay conversaciones por día. Las migas se reemplazan por un enlace para volver. El detalle de usuario todavía tiene además su botón «Volver a usuarios»: se saca en T3.
- L11 T3, T7 y T8 van en paralelo en `feat/setup-people-mail-credentials` (sale de `feat/setup-menu-home`), con archivos separados y un commit por tarea. Cada una registra sus pantallas, detalles y ventanas en `scripts/setup-ui/states/`.
- L12 T8 verificada por separado. Se corrigió lo encontrado: una credencial nueva con un nombre ya usado reemplazaba la clave sin avisar (ya pasaba antes); la clave se comprueba una sola vez, así que el estado es «Comprobada» y no «Funciona». T3: la lista ya no se ordena por correo, porque comparte columna con el nombre.
- L13 T9, T10 y T11 van en paralelo con T4. El menú y las rutas nuevas (`sellium/resumen`, `arconte/resumen`, `administracion/vantios-resumen`, `administracion/vantios-modelo`) y las redirecciones se armaron antes. Salieron del menú las tres filas «Próximamente» de Sellium, que el prototipo no tiene.
- L14 (usuario, 2026-12-22, sobre consultar lo oculto en producción): "SI hacelo, de todas formas son todas de pruebas por ahora". La consulta no se hizo: no hay acceso al servidor desde esta sesión. No hace falta para T6: lo que está oculto sigue oculto, se lista como «Oculta» con «Mostrar», y la pantalla completa de hoy queda en `/setup/administracion/navegacion?vista=completa`, sin enlace (D2).
- L15 T4, T6, T9, T10 y T11 construidas; T4 y T6 en verificación independiente. Para T15: ya existen «Chats sin carpeta», «Marcadas como malas» y «Con error», y se muestran. Falta en el servidor «Personas que entran» y «Quién entra» a cada pantalla (S9): `GET /api/v1/admin/navigation/access` con las personas por app y pantalla, y otra ruta con el detalle de una pantalla, calculadas con los permisos efectivos.
- L16 Pendiente de textos: en «Instrucciones» de VantiOS quedan palabras técnicas de antes (prompt, tokens, caché, Benchmark). Van en el PR de textos que ya estaba previsto.
- L17 T4 verificada: guardar no cambia ningún permiso. Corregido en 645408af: se podía asignar a alguien que la búsqueda ocultaba, y «Permitir todo» se salteaba requisitos.
- L18 T5 verificada: guardar no cambia nada, pero el resumen decía «Usa Sellium» aunque la app estuviera cerrada. La causa es más amplia: sin `app.<app>:visible` el servidor no muestra la app, y ese permiso nunca tuvo control, así que un conjunto creado desde cero no abría ninguna app. En `ceff6fa8` cada app tiene su interruptor y los resúmenes de personas, conjuntos y grupos usan la regla del servidor (`permissions/entrances.ts`, `abilities/model.ts`).
- L19 (usuario, 2026-12-22): "Podemos parar un poco y asi inicio esto en otra conversacion?".
- L20 (usuario, 2026-12-22): "Leé odd/tasks/setup-vantegrate-look.md en la rama feat/setup-permissions y seguí desde «Retomar acá»".
- L21 El verificador de `ceff6fa8` encontró que los resúmenes no contaban «Administrar Configuración» (decían «Todavía no puede hacer nada»), que «Permitir todo» en Configuración daba «Ver como otra persona» y que modelos, conversaciones y credenciales figuraban como imposibles de usar sin VantiOS. Corregido: Configuración no tiene botones para todo junto, igual que VantiOS, y cada resumen dice cuándo hace falta «Administrar Configuración». Queda, de antes: un conjunto con solo «Administrar carpetas», «Cambiar el entorno del bot» o «Configurar el asistente» se resume como «Permite trabajar con Sellium», aunque también lo necesitan.
- L22 Limpieza en `1a0ac6d7`: `SetupGroup`, `SetupValueRow` y `DraftModal` están en `core/setup/components/ui`; los permisos de VantiOS, en `modules/vantios/setup/actionGrants.ts`.
- L23 (usuario, 2026-12-22, sobre D4): "Para pero si no puede entrar es que no tiene permisos para ver, no entiendo el 1. que me dijiste, como controla esto SF". Se le explicó el modelo de Salesforce (app, permiso del objeto, pestaña) y se propuso «Ver» para entrar y «En el menú» para el menú.
- L24 (usuario, 2026-12-22): "Hagamoslo como en SF, pero si tenemos un campo dentro de otro registro en otra app que se pueda ver, se entiende? Asi como hace sf".
- L25 T19, diseño técnico (se hace en tres partes con archivos separados):
  - **Servidor.** En una pantalla de objeto, `tab_access` exige leer el objeto y `default_on` es si tiene `tab.<app>.<slug>:visible`; sin ese permiso, sigue siendo alcanzable (`Some(false)`), nunca bloqueada. El resto de las pantallas no cambia.
  - **Migración.** Todo conjunto que hoy lee un objeto (`read`, `view_all` o `modify_all`) recibe `available` y `visible` de cada pantalla de ese objeto, también si hoy dice «No» o «fuera del menú», porque hoy la ve igual. Una excepción de grupo sobre esas pantallas hoy no tiene efecto: se quita, para que a nadie le desaparezca del menú. Los conjuntos de `deploy/tenants/*.toml`, las semillas y el alta de clientes llevan esos permisos, y crear una pantalla de un objeto se los da a los conjuntos que lo leen.
  - **Permisos.** En las pantallas de objeto el control es «En el menú» (Sí / No), deshabilitado sin «Ver». Marcar «Ver» lo pone en Sí y desmarcarlo lo quita. Las demás siguen con «Puede entrar». Los resúmenes usan la regla del servidor.
  - **Enlaces.** Las pantallas de objeto (lista y ficha) no exigen la app: exigen leer el objeto. Panel y Consola siguen exigiéndola. Un campo que apunta a otro registro es enlace solo si se puede abrir; si no, dice que no tiene permiso y nunca muestra el identificador. «Fuera del menú» no aparece en el menú de apps ni en la barra del celular, y sí en el buscador.
- L26 Verificador de T19, primera pasada: «no listo». La migración y el acceso a los datos están bien. A corregir: (a) un campo de búsqueda guarda por nombre y con dos registros «Sin nombre» elige el equivocado; (b) «Ver» tiene que actualizar el menú de todas las pantallas del objeto; (c) los objetos personalizados no tienen ficha propia, así que ni el resumen ni un campo prometen un enlace. Decisión: «a nadie le desaparece una pantalla» vale para las pantallas de objeto; en las demás, quien tenga «Sí, fuera del menú» deja de verlas en el menú, porque es lo que esa opción dice.
- L27 T19, segunda pasada del verificador: corregido además que Enter reemplazara un registro que la persona no ve o eligiera otro con la lista cerrada, y que la edición en la ficha guardara el valor anterior. Quedan: los objetos personalizados no tienen ficha propia (su lista enlaza a una página que no existe, ya era así); en celular no hay buscador, así que a lo que está fuera del menú se llega solo por enlace; `provision` vuelve a agregar los permisos que lista el archivo de cada cliente, también «En el menú».
- L28 (usuario, 2026-12-22): "Mejor ir juntando los PR's para ver si funcionan todo junto y luego recien publicarlo contra main no?". Un solo PR contra `main` cuando lo haya probado; la revisión de Gentle AI se corre antes, por partes.
- L29 (usuario, 2026-12-22): "en temas de rendimiento, seguridad, y ademas de buenas practicas frontend y backend las hiciste?", con dos listas (seguridad: CSP, cookies, consultas parametrizadas, output encoding, CSRF, SSRF, IDOR, comparación en tiempo constante, rate limiting, mínimo privilegio, CORS estricto, versiones fijadas; frontend: ver S18). Se auditaron: de seguridad falta CSP y están a medias CSRF, límites y dependencias (T21).
- L30 (usuario, 2026-12-22): "Okey hagamos los puntos del frontend".
- L31 (usuario, 2026-12-22, después de probar): los seis pedidos de S19.
- L32 (usuario, 2026-12-22): S19 g, h, i. Hallazgo por (h): `orders.rs` toma `price_cents` de cada producto sin mirar su moneda y suma; un pedido con productos en pesos y en dólares da un total falso, en la moneda por defecto. Arconte separa por moneda. Revio no existe en el código (solo en el conocimiento de VantiOS).
- L3 Limpieza: `design/setup-home`, `design/setup-como-telefono` y `design/setup-vantegrate` son direcciones descartadas; se pueden borrar si el usuario lo aprueba.
