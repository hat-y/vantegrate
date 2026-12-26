# Laboratorio de agentes

Plan vigente: `docs/product/laboratorio/primera-version.md` (rama `docs/laboratorio-agentes`, todavía sin publicar).
Orden acordado con el dueño: A1 primero, después L1. Push y PR, solo con su permiso.

## Specs

- **S1** «Guardar lo que leyó la IA. Valor, confianza y modelo originales de cada dato, aunque después se corrija o se relea.»
- **S2** «Corregir un total deja ver el leído y el corregido.»
- **S3** «Quien no puede ver un campo tampoco ve su valor original.»
- **S4** «Leer el QR fiscal. Decodificarlo sin IA y comparar con lo leído.» «Un QR ajeno o roto no frena la lectura.»
- **S5** «La puerta. Permiso `agent-lab`, entrada en el menú, página Agentes con los tres que ya existen (VantiOS, Lectura de facturas, Resumen de conversaciones), tablas de agentes y ajustes.» «Quien no tiene el permiso no ve el menú y la API le contesta 403. Un agente de una empresa no se ve desde otra.»
- **S6** «Solo la gente de Vantegrate tiene administrador del sistema»: el permiso es común y lo trae ese conjunto.
- **S7** Nadie que no tenga `tool.agent-lab:execute` puede hacer que otra persona, o él mismo, lo tenga: ni por conjuntos, grupos, silenciados, vencimientos, altas (también las de VantiOS), reactivaciones, «Ver como» o el correo de quien lo tiene. Quien lo tiene lo puede dar. Lo demás que hace `setup:manage` sigue igual.
- **S8** «El gasto aparte y Ajustes → General. Las filas de prueba no suman al consumo ni al tope del cliente.» «Una prueba no mueve el consumo ni el tope del cliente. Con el tope del Laboratorio agotado, el cliente sigue igual.»
- **S9** Regla 9 de `AGENTS.md`: «cada llamada a un modelo (agente nuevo, flujo de n8n, resumen, voz, prueba) deja una fila en `ai_usage_ledger` con su app, puesta por el servidor, y su costo.»
- **S10** Laboratorio → Ajustes: tope del mes (inicial US$ 40), aviso (80 %), clave con la que se paga y lo gastado este mes. La clave: la misma que usa la empresa, o una de Credenciales externas. Si la elegida ya no existe, se dice; nunca se cambia sola.
- **S11** «Probar Arconte. Subir un documento, elegir modelo, ver los datos, el costo y la demora. Comparar con el que está en uso. Guardar qué proveedor respondió, si n8n lo informa.» «Leer no crea ni modifica ningún documento de Arconte.»
- **S12** Al llegar al tope de Ajustes, no se prueba. Paga la clave de Ajustes; si no se puede usar, se dice y no se usa otra. Todo lo que gastó queda en el libro como `lab_test`, aunque la persona cierre la página.

- **S13** «Casos de documentos. Crear a mano o desde un documento aprobado, corregir lo leído, marcar grave, elegir varios y eliminar. Casos para mejorar y casos reservados. Una factura y sus copias cuentan como una.» «Un caso de Clisa no se ve desde Bravik. Se corrige dato por dato. El mismo proveedor nunca queda en los dos grupos.» «Eliminar tiene que ser una baja recuperable.»
- **S14** Un caso guarda su propia copia del archivo, lo que se tenía que leer (dato por dato; `null` = el papel no lo trae) y, si se sabe, lo que leyó el modelo. No depende del documento de Arconte ni lo cambia. Desde un documento aprobado o exportado: lo que se tenía que leer son sus valores finales; lo leído, su primera lectura de `arconte_readings`.
- **S15** El grupo es **del proveedor**, no del caso: está una sola vez, en `lab_case_suppliers`, y el caso solo apunta a su proveedor. Un proveedor nuevo entra solo en el grupo que falte para llegar a 2 «Para mejorar» por cada 3 «Reservados», contando facturas; empate, «Para mejorar». Cambiar el grupo de un caso cambia el de todos los de su proveedor, y se dice cuántos más pasaron.
- **S16** Dos casos vivos son del mismo proveedor si comparten el CUIT (solo cifras) **o** el nombre (sin mayúsculas, tildes ni puntuación); vale en cadena. Un caso eliminado no une ni decide nada; al recuperarlo se ubica de nuevo. Cuando una corrección o una eliminación saca lo que unía a dos proveedores, se separan y cada uno conserva el grupo que tenía en ese momento. Si un alta, una corrección o una recuperación junta dos proveedores de grupos distintos, quedan en «Para mejorar» (lo que ya se miró no puede reservarse) y se dice cuántos casos pasaron. Un caso que coincide con un solo proveedor toma el grupo de ese proveedor. Al crear o recuperar un caso se dice en qué grupo quedó; al corregirlo, si cambió. Corregir el nombre o el CUIT de un caso, si no coincide con nadie, conserva su grupo. Un caso sin CUIT ni nombre no se guarda (422 en `/fields/supplierName`).
- **S17** Misma factura = misma clave que Arconte (`unique_key_of`); sin clave, cada caso es una factura. Las copias se guardan, y el total cuenta facturas. El mismo archivo exacto (SHA-256) no se guarda dos veces entre los casos vivos: 409 `LAB_CASE_DUPLICATE`; de a varios, se saltea y se dice.
- **S18** Todas las rutas piden `tool.agent-lab:execute` y el módulo Arconte. Traer de un documento pide además poder leer los documentos de Arconte y todos sus campos. La auditoría dice quién hizo qué y con qué dato (su nombre), nunca valores de la factura.
- **S19** Hasta 500 casos vivos por empresa (409 `LAB_CASES_FULL`). Archivo: los tipos y el tamaño de Arconte. Desde documentos, hasta 20 por vez.
- **S20** Pantalla: Lectura de facturas pasa a tener pestañas «Probar» y «Casos». Desde Probar, «Guardar como caso» lleva el archivo y lo leído al caso nuevo sin volver a leer ni gastar.

## Tasks

- [x] **A1** (S1-S3) Tabla `arconte_readings`, escrita al leer, y `GET /arconte/documents/{id}/readings`. Riesgo: item 1 y 2 (datos que no se recuperan, permisos por campo).
- [x] **A2** (S4) QR fiscal. Commit `919105dd`, rama `feat/arconte-fiscal-qr`.
- [x] **L1** (S5, S6) La puerta. Commit `70765a0a`, rama `feat/agent-lab-door`.
- [x] **P1** (S7) El Laboratorio lo da solo quien lo tiene. Rama `fix/lab-grant-vantegrate-only`. Riesgo: item 2 y 3 (permisos; código compartido por todas las escrituras de permisos).
- [x] **L2a** (S8, S9) Migración `0106`: gasto de pruebas en el libro, oculto para el resto, y `lab_settings`. API de Ajustes. Rama `feat/agent-lab-budget`. Riesgo: item 1 y 3 (migración; el libro lo suman todos los topes).
- [x] **L2b** (S10) Página Laboratorio → Ajustes.
- [x] **L3a** (S11, S12) `POST /api/v1/admin/lab/arconte/read` y `GET /api/v1/admin/lab/models`. Rama `feat/agent-lab-try-arconte`. Riesgo: item 2 (la clave que paga).
- [x] **L3b** (S11) Página Probar de Lectura de facturas.
- [ ] **L4a** (S13-S19) Migración `0107`, `lab_case_suppliers` y `lab_cases`, API `/api/v1/admin/lab/cases`. Rama `feat/agent-lab-cases`. Riesgo: item 1 y 2 (guarda documentos de clientes; permisos).
- [ ] **L4b** (S13, S15, S17, S20) Pestaña Casos: lista, caso nuevo, desde documentos, corregir, grupo, eliminar y recuperar.

## Log

- **L1** «Retomemos el Laboratorio de agentes. […] Te doy el sí para programar la entrega L1. Antes, fijate qué cambió en main y qué otras sesiones están trabajando, y no les avises nada. Push y PR, solo con mi permiso.»
- **L2** «Solo la gente de Vantegrate tiene administrador del sistema. Para usar los 36 PDF decime como estan esos pdf y si agregalo al plan.»
- **L3** «Okey empeza con el 1.» (guardar lo que leyó la IA, y después L1)
- **L4** Decisión: las lecturas van en una tabla aparte que solo agrega, y no en columnas de `arconte_documents`, porque una relectura pisaría la anterior. Lo leído antes de esta migración no se puede recuperar y no se inventa.
- **L5** A1 en rojo: 4 pruebas de `arconte_intake_rust::readings` (404) y 3 de `rls_isolation` (tabla inexistente). En verde: `check.sh` OK y contratos completos `exit=0` (24 de diciembre). La migración pasó a `0099`: `feat/sellium-records` tomó `0098`.
- **L6** Verificador independiente: S2 y S3 bien; S1 fallaba, porque se guardaban los datos ya normalizados. Una fecha ilegible se perdía y un tipo desconocido quedaba como «Otro». Se agregó `answer`, el JSON del modelo sin tocar, que la API no devuelve, y ya no se anotan como leídos los valores por defecto.
- **L7** L1 no crea las tablas `lab_agents` y `lab_settings`: nada las escribiría todavía. Cada una entra con la entrega que la usa (L9 y L2). Los tres agentes de hoy salen de las licencias.
- **L8** A1 cerrada: commit `baa95809`; `check.sh` y contratos completos en verde; verificador atendido y revisión aprobada.
- **L9** L1 cerrada: `check.sh` y contratos completos en verde (24 de diciembre). El verificador vio que VantiOS puede tener un modelo por aplicación: ahora se muestra uno por aplicación si difieren. La prueba de `system_administrator` repite también la migración `0100`.
- **L10** «no subas todavia el PR». La cuenta `test@test.com` de Bravik es de Vantegrate.
- **L11** Pendiente antes de L2: quien administra la Configuración de un cliente puede darse «Usar el Laboratorio» o ese conjunto. Hoy nada lo impide.
- **L12** «Segui con el QR Fiscal». A2 va en `feat/arconte-fiscal-qr`, apilada sobre A1; migración `0102` (`0101` la usa `feat/person-details`).
- **L13** Lector elegido con los 36 PDF reales: `rqrr` 11, `rxing` simple 21 (3 si hay un QR de pago al lado), `rxing` `QrReader` 21 en los dos casos. El programa terminado encuentra 23. Los PDF se dibujan con `hayro`, cuyos autores avisan que un archivo hostil puede colgarlo o agotar la memoria: por eso corre en un proceso aparte, con límites.
- **L14** Decisión: un dato que no coincide manda a revisión y no cambia el valor ni impide aprobar. En rojo: 3 pruebas de `arconte_intake_rust::fiscal_code`; en verde, 28 de 28.
- **L15** El proceso del lector no hereda las variables de entorno del servidor. El guardia del arnés había bloqueado escribir esa línea y el dueño la autorizó: «Dale hacelo». La prueba falló antes del cambio: el lector recibía la configuración.
- **L16** Verificador de A2: un error, corregido (con la comparación apagada, «Verificado» sobrevivía a una corrección), y cuatro mejoras: moneda en pesos sin imprimir, total negativo en notas de crédito, espera con límite, y lo encontrado antes de cortarse cuenta. Probado en la imagen Linux: 23 de 36 en 0,26 s, y siete archivos hostiles cortados en menos de 1 s sin tocar el servidor.
- **L17** Queda para después: si la lectura de la IA falla o está en su tope, el QR no se guarda y el documento dice que no se encontró.
- **L18** A2 cerrada: contratos completos en verde sobre `875b1498`; después de sacarle el entorno al lector (`919105dd`), el grupo de Arconte y `check.sh` en verde, y revisión aprobada. Avisos para después, ninguno bloquea: con mucha cola (45 s) un documento queda sin comparar y la lectura espera; una relectura con el lector caído borra el código anterior; un lector cortado después de ver solo un QR de pago informa que no hay fiscal; el registro no dice qué documento ni por qué falló.
- **L19** L1, A1 y A2 en producción el 25 de diciembre (`b4dfdc34`).
- **L20** «Si hacelo», a: «¿Arranco con el permiso, que es corto y destraba L2?», descripto como «Cerrar el permiso del Laboratorio, para que el administrador de un cliente no se lo pueda dar a sí mismo.»
- **L21** Decisión: no hay en el sistema un concepto de «persona de Vantegrate» y no se inventa uno. La regla compara antes y después de cada escritura qué conjuntos, grupos y personas llegan a la herramienta (`platform_reach.rs`), bajo el candado que ya usa la guarda del último administrador. Así cubre también dejar el permiso «plantado» en un conjunto o grupo sin gente.
- **L22** En rojo: 5 pruebas de `agent_lab_rust::reach` y la de VantiOS (sin la regla, creaba la persona con el permiso). En verde las seis.
- **L23** Verificador de P1: S7 fallaba en un caso, un cambio de correo pedido antes de que la persona reciba el permiso y confirmado después. Se corrigió al confirmar, en fila con las escrituras de permisos. También se cerró entrar a un grupo que lo tiene silenciado. Las dos pruebas fallaron antes del arreglo. Quedan fuera, a propósito: quien lo tiene por un tiempo lo puede dar sin vencimiento, y `provision` completa un conjunto llamado `system_administrator` aunque lo haya creado un cliente que no tenía uno.
- **L24** P1 mezclada y en producción el 26 de diciembre (#153, `df2971f2`).
- **L25** «Si arranca» (L2).
- **L26** Decisión: 12 consultas suman el gasto del cliente. En vez de filtrar cada una, las filas `source = 'lab_test'` las oculta una política de RLS, salvo para la consulta del Laboratorio. Una tabla aparte se descartó por la regla 9. `spend_app` lleva la aplicación del agente probado.
- **L27** Alcance: el freno de las pruebas y la clave se aplican en L3, que es la primera que corre algo. Los modelos que se ofrecen van con L3; el máximo por prueba y «Cómo se decide», con L5.
- **L28** En rojo: sin la política, US$ 5.000 de pruebas frenaban Arconte, Sellium y VantiOS; con ella ninguna cifra cambia. La pantalla se vio con datos en 1440, 1280 y 390, cumple las reglas de diseño, y guarda contra el backend real.
- **L29** Verificador de L2: S8 bien. S10 fallaba: la lista ofrecía cualquier clave `bearer`, incluidas las de WhatsApp. Ahora solo las que empiezan con `openrouter-`. Además, un mes sin costos informados se veía como US$ 0,00. Las dos pruebas fallaron antes del arreglo.
- **L30** L2 en producción el 26 de diciembre (#156, `26983a8a`).
- **L31** «Dale» (L3).
- **L32** Alcance: se elige del catálogo de OpenRouter, así que la lista corta de «Qué modelos se ofrecen» pasa a L6, que es donde se arman pruebas. El proveedor que respondió se muestra; se guarda recién con los intentos de L5, porque hoy no hay dónde. Versiones y prompt, con L11. La relectura de control no se hace: se compara una lectura contra otra.
- **L33** En rojo: las 7 pruebas de `arconte_intake_rust::lab` (la ruta no existía). En verde las 7. La pantalla se recorrió con dos modelos simulados, imagen y PDF, en 1440 y 390: el gasto fue al Laboratorio y el consumo del cliente quedó igual. Al mirarla se corrigió que decía «leyeron lo mismo» sin comparar los renglones.
- **L34** Verificador de L3, con todo corregido y probado: la ruta tenía el límite general de 1 MB y 30 s (un archivo de 4 MB daba error, y una lectura lenta se cortaba y se cobraba igual); una llamada sin respuesta útil no quedaba en el libro; varias pruebas a la vez pasaban el tope; se podía mandar un documento a un modelo fuera de la lista; y dos renglones podían verse iguales y figurar distintos. **Regla para la próxima ruta con archivos o esperas largas:** sumarla en `hardening.rs`. Queda: si el servidor se reinicia en medio de una lectura, ese gasto se pierde.
- **L35** La suite completa encontró que 8 pruebas de L3 dependían del orden: usaban modelos inventados, que el control de la lista rechaza cuando otra suite ya cargó el catálogo. Ahora usan modelos de la lista que haya. Pasan solas y después de VantiOS.
- **L36** «Nos habiamos quedado haciendo me parece que el L4 del benchmark puede ser?» «Es que usa el que tenemos nomas por ahora, despues lo voy a cargar, segui con L4»: L4, y las pruebas se siguen pagando con la clave actual.
- **L37** Decisiones de L4: el grupo vive en el proveedor (S15) porque así la regla la cumple la base y no el código. El archivo se copia bajo el módulo `arconte` del almacenamiento: `stored_objects` ya lo acepta y no hace falta otra clave de módulo. Sin paginado, con tope de 500 (S19). L1 a L3 y P1 se marcan hechas: están en producción (#150, #153, #156, #157).
- **L38** Recorrido con el servidor real, en 1440 y 390, con facturas inventadas: guardar desde Probar, a mano, copia, repetido, desde Arconte, corregir, eliminar, recuperar y ver un PDF guardado. Corregido al mirarla: la factura se perdía de vista al bajar, y un CUIT con guiones figuraba como corrección.
- **L39** Verificador de L4 (backend `824618f0`, web `72a9cdd1`): S15 y S16 fallaban. Con un nombre y dos CUIT, o con un CUIT mal cargado y después eliminado, el mismo nombre quedaba en los dos grupos. La regla vieja buscaba un CUIT para cada nombre; la nueva (S16) une por CUIT o por nombre. También: un pedido cortado dejaba un archivo suelto, y un caso reservado podía pasar a «Para mejorar» sin aviso.
- **L40** Sabido y aceptado: quien tiene el Laboratorio ve los casos que otro trajo de Arconte, aunque no tenga permiso en Arconte (S18 lo pide solo para traer). El Laboratorio es de Vantegrate (S6). «Atrás» del navegador pierde lo escrito, como en el resto de Configuración.
- **L41** Arreglo de L39 con las pruebas en rojo primero, y una prueba de 160 pasos al azar que mira que ningún proveedor quede en dos grupos. Un caso solo que se corrige y resulta de un proveedor reservado pasa a reservado: lo contrario movería todos los del proveedor por un error de tipeo. La base guarda cada grupo una sola vez; que el CUIT o el nombre definen al proveedor lo cumple la API, de a un pedido por empresa.
- **L42** Segunda verificación (`be07b168`): lo de L39 está corregido y la migración corre sobre una base con datos. Faltaban dos cosas: un CUIT mal leído dejaba unidos a dos proveedores aunque se corrigiera (S16, ahora se separan), y al crear o recuperar no se decía el grupo. Aceptado: recuperar por API varios casos juntos de un mismo proveedor, unos reservados y otros no, toma el grupo del primero; la pantalla recupera de a uno.
