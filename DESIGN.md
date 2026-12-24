# DESIGN.md — Sistema Visual, Tipografía, CLS y Responsive de Vantegrate Core

## 1. Arquitectura de Design Tokens (W3C DTCG)
Basada en [W3C Design Tokens v1](https://www.w3.org/community/design-tokens/2025/10/28/design-tokens-specification-reaches-first-stable-version/) y compilada con [Style Dictionary](https://styledictionary.com/info/tokens/):
- **Primitivos (`core/`, inmutables):** escalas de color, espaciado en base `4px` (`4, 8, 12, 16, 24, 32, 48px`) y radios.
- **Semánticos (`theme.override.css`, única capa editable por cliente):** `--color-surface-canvas`, `--color-surface-card`, `--color-brand-accent`, `--color-status-danger`.
- **De Componente (`core/`):** consumen únicamente tokens semánticos (`--button-primary-bg`, `--sidebar-width`).

**Regla de Linting:** ESLint/Stylelint rechaza cualquier PR con colores hex/RGB hardcodeados o etiquetas nativas (`<button>`, `<input>`) fuera de las primitivas de `src/core/design-system/`.

## 2. Escala Tipográfica Oficial
Fuentes: `Inter` o `Plus Jakarta Sans` (glifos `I/l/1` distinguibles) + `JetBrains Mono` para datos/código. Basado en [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/) y [Accessibility.build](https://accessibility.build/guides/accessible-typography-wcag):

Seis tamaños, cada uno con un solo interlineado: **12/16, 14/20, 16/24, 20/28, 24/32, 30/36**. Tres grosores: **400** texto, **600** títulos, **700** números y título de página.

| Rol | Tamaño / interlineado | Peso | Uso |
| :--- | :--- | :--- | :--- |
| Display / KPI | 30/36 | 700 | Métricas principales (`tabular-nums`) |
| H1 — Página | 24/32 | 700 | Único H1 por vista, sin saltar niveles |
| H2 — Panel | 20/28 | 600 | Paneles fuera de Configuración y ventanas |
| H2 — Sección o caja de Configuración | 16/24 | 600 | En azul de marca |
| Body | 16/24 | 400 | Texto de lectura (1,5 veces el tamaño) |
| Body Small | 14/20 | 400 | Celdas de tabla y ayudas |
| Caption | 12/16 (piso) | 600 | Encabezados de tabla y metadatos |
| Monospace | 12/16 o 14/20 | 400 | IDs, `COMPONENT_KEY`, montos (`tabular-nums`) |

## 3. Medidas Fijas, Contraste y Estabilidad Visual (CLS <= 0.1)
- **Ancho de lectura:** hasta `65ch` y nunca más de 75 caracteres por renglón, alineado a la izquierda (prohibido justificar). `ch` es el ancho del «0»: en texto de 14 px las ayudas largas usan `56ch`.
- **Espacios:** múltiplos de 4 px (se admiten 2 px para compensar bordes).
- **Zona de toque:** 44 px en el celular y 24 px en la computadora ([WCAG 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum)).
- **Pantalla:** ningún botón fuera, ninguna palabra partida, ningún texto de ayuda cortado.
- **Contenedor:** máx. `1280px` (`1440px` en tablas densas), grid de 12 columnas con gutters de `24px`.
- **AppShell:** Sidebar `248px` (`64px` colapsada), Topbar `56px`, Drawers `480px`/`640px`.
- **Controles y Contraste ([WCAG 2.2](https://www.a11yflow.dev/blog/color-contrast-wcag-developer-guide)):** altura `36–40px` en desktop, mínimo `44×44px` en mobile ([Apple UI Tips](https://developer.apple.com/design/tips/)). Contraste `>= 4.5:1` en texto normal (objetivo `7:1`), `>= 3:1` en bordes, íconos y `:focus-visible`.
- **Cero Layout Shift ([web.dev](https://web.dev/articles/optimize-cls)):** presupuesto **CLS <= 0.1** (objetivo `0.00` en AppShell). Skeletons con `min-height` fijo antes de cargar metadata, `width`/`height` o `aspect-ratio` en toda imagen/gráfico, fuentes vía `next/font` con métricas ajustadas, animaciones solo con `transform`/`opacity` y overlays en `position: fixed`.
- **CSS Scroll-Driven Animations ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations)):** permitidas solo para sombras en `DetailHeader`/Topbar, indicadores de scroll horizontal en `DataTable` y progreso de lectura en docs. Prohibidas para parallax o fade-ins en tablas/formularios. Siempre envueltas en `@supports (animation-timeline: scroll())` y desactivadas bajo `@media (prefers-reduced-motion: reduce)`.

## 4. Diseño Responsive, Container Queries y Safe Areas
Inspirado en [Material Design 3](https://m3.material.io/foundations/layout/layout-overview/adaptive-design), [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/layout), [GitHub Primer](https://primer.style/product/getting-started/) (no empobrecer desktop) y [Shopify Polaris](https://www.elsner.com/the-future-of-e-commerce-with-shopify-polaris/):
- **Breakpoints:** Mobile `< 640px` (1 col, padding `16px`), Tablet `640–1023px` (2 cols, `20px`), Desktop `1024–1439px` (12 cols, `24px`), Ultrawide `>= 1440px` (centrado máx `1440px`).
- **Container Queries (`@container`):** obligatorias en primitivas `core/` ([MDN](https://developer.mozilla.org/es/docs/Web/CSS/Guides/Containment/Container_queries)).
- **Adaptación Core:**
  - `AppShell`: Sidebar fija (Desktop) -> colapsada (Tablet) -> Bottom Nav de 4–5 tabs + Drawer de Apps (Mobile).
  - `DataTable`: tabla completa (Desktop) -> lista de tarjetas compactas con 3–4 campos prioritarios de `meta_fields` (Mobile).
  - `FormDrawer` / `FilterBar`: drawer lateral / inline (Desktop) -> Bottom Sheet en `100dvh` (Mobile).
- **Preparación iOS/Android/Tauri ([WebKit Safe Areas](https://webkit.org/blog/7929/designing-websites-for-iphone-x/), [Safari 27.1](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/)):** `viewport-fit=cover`, `env(safe-area-inset-*)` en los 4 bordes, `100dvh` (nunca `100vh`) y `overscroll-behavior: contain`.

## 5. Páginas de Setup
Toda página de Configuración se arma con las piezas de `apps/web/src/core/setup/components/ui`, sin variantes propias (lo controla `core/setup/__tests__/uiConsistency.test.ts`):
- **Menú:** 248 px, siempre visible en la computadora y sin buscador: Resumen, Personas y acceso, Empresa, Integraciones y Aplicaciones (con su Resumen, Sellium, Arconte y VantiOS), con íconos en azul y dorado y las marcas de las apps.
- **Un solo buscador:** el del encabezado. En Configuración dice «Buscar en Configuración», muestra primero los ajustes que la persona puede abrir y se abre también con «/».
- **Inicio:** en la computadora, `/setup` es «Resumen de la empresa» (bloque azul, «Para revisar», «Entraste hace poco», Personas y Aplicaciones); `/setup/aplicaciones` es el de las apps. En el celular, `/setup` es la lista de áreas con «Buscar un ajuste» y el resumen vive en `/setup/resumen`. Cada caja carga, falla (con «Reintentar») u omite por sí sola; un número que falló nunca es un cero.
- **Encabezado:** `SetupPageHeader`. No hay migas: en el celular se muestra «‹ área» para volver; en la computadora alcanza con el menú, salvo en un detalle, que vuelve a su lista.
- **Color:** `SetupShell` aplica `data-tone="neutral"`: etiquetas, valores y texto van en gris casi negro. En azul de marca: título de la página, títulos de sección y de caja, página elegida del menú, enlaces y botones primarios. El dorado marca una sola cosa (hoy, la pestaña elegida, el presupuesto). Todo color sale de un token semántico; nunca un color literal ni de la paleta de Tailwind.
- **Bloque azul:** `SetupPanel` (`data-setup-panel="navy"`), uno por pantalla como máximo; el resto en blanco sobre el beige.
- **Distribución:** `SetupSection layout="split"`: una columna de secciones con el título a la izquierda, alineado con el de la página, y la caja a la derecha. `SetupColumns` (columna derecha) solo si muestra el efecto de esos ajustes.
- **Cajas:** toda caja blanca lleva `data-setup-box`; margen interno de 20 px (16 en el celular; el bloque azul, 28 y 20). Las de una misma fila van en `SetupBoxRow` (`data-setup-row`) y miden lo mismo. Una caja, un tema; `SetupEmpty` cuando todavía no hay nada.
- **Controles:** `setupBtn`, `setupBtnPrimary`, `setupIconBtn`, `setupInput`, `SetupField`, `SwitchRow` y `SetupSwitch` (44 px de alto en el celular, 36 px desde `sm`).
- **Guardado:** una sola `SaveBar`, visible únicamente cuando hay cambios.
- **Elegir y ver detalle:** `SetupPicker`: lista en laptop, selector nativo en el celular.
- **Tablas:** siempre `DataTable` (`core/components/ui`), la tabla por defecto de la plataforma, dentro de `SetupList` cuando es una lista con buscador y filtros (`SetupSearch`, `SetupFilter`). En el celular cada fila es un bloque (`renderMobileCard` con `SetupRowCard`). Las acciones de una fila van en `SetupRowMenu` («···»).
- **Permisos:** lo que puede hacer un conjunto, un grupo o una persona se muestra con `AbilitiesSection`: grilla de datos por permiso y tabla de apps. Lo delicado va en naranja, sin leyenda: el motivo está en el nombre accesible de cada marca.
- **Opciones e interruptores:** siempre dibujados y dentro de su fila; elegir uno de varios usa `SetupRadio`, con su círculo. Los desplegables llevan la flecha propia (`setup-select`, incluida en `setupInput`).
- **Pestañas:** `SetupTabs`, con la elegida subrayada en dorado.
- **Ventanas:** `Modal`, con título, descripción y cierre, enteras en pantalla; en el celular los formularios largos ocupan todo (`mobileSheet`).
- **Criterio:** primero la decisión y después el dato que ayuda a tomarla; lo pendiente arriba a la izquierda, después lo reciente y el resto. No se explica lo que la pantalla ya muestra ni se repite un dato en la misma vista. Un dato que no existe no se muestra ni se inventa.
- **Gráficos:** barras rectas y con escala, nunca anillos ni relojes: `BarList` y `DailyChart` (`core/components/ui`; en un resumen, `mini` dibuja solo las barras). ECharts queda solo para los reportes que arma la IA.
- **Control:** `node scripts/setup-ui/check-rules.mjs` mide las reglas contra la app levantada.

## 6. Pantallas de las Aplicaciones
Controles y tablas como en Setup (el color y las cajas de §5 son solo de Configuración), con las piezas de `core/components/ui` (lo controla `src/__tests__/apps-ui-audit.test.ts`):
- **Ventanas de registro** (crear y editar, `EntityFormModal`): qué se pide sale de la descripción del esquema (`core/lib/registry/formLayout.ts`), nunca de una lista por objeto en la web.
  - **Crear:** arriba, en una columna, lo que tiene `askOnCreate`, lo obligatorio sin valor por defecto y lo que la ventana ya trae; el resto en «Más datos», cerrado, con el resumen de sus secciones. Un objeto que no pide nada en particular muestra todo si son hasta seis campos; si no, los obligatorios (y el nombre). Lo que el sistema completa (número, estado, slug, fotos) no se pide, ni lo que la persona no puede escribir; lo que no puede leer no se nombra.
  - **Editar:** todas las secciones a la vista, en una grilla de 12 columnas: el ancho lo dice `formSpan` o, si no, el tipo y tamaño del campo; el orden, `formOrder`. Las ayudas se leen en voz alta y se ven al crear.
  - **Medidas:** 600 px al crear, 760 con renglones, 880 al editar (600 si son pocos campos); en el celular, pantalla entera. Se escribe a 16/24, las etiquetas a 14/20 arriba del campo, el borde del campo es `--color-border-field` (4,76:1), los números van a la derecha y un texto de 500 o más va en dos renglones (la clase `record-form`, que usan también las ventanas de acciones).
  - **Títulos y botones:** «Nuevo pedido», «Nueva categoría», «Editar producto»; «Crear pedido», «Guardar cambios». Los selectores dicen las opciones como la ficha y el vacío es «Elegir». Dos opciones que se piden al crear van lado a lado, con la primera marcada.
  - **Teclas y salida:** el cursor empieza en el primer campo, Enter pasa al siguiente, ⌘ o Ctrl+Enter guarda (el pie lo dice según el aparato y nada en el celular). Cerrar con algo escrito pregunta «¿Salir sin guardar?»; sin cambios cierra. Un error lleva a su campo, abre «Más datos» si hace falta y se anuncia; dos clics no crean dos.
  - **Guardar manda lo cambiado:** editar envía solo los campos que la persona cambió (lo vaciado a propósito, como `null`) y sin cambios cierra sin enviar; crear no manda un texto vacío que nadie tocó. Si otra persona cambió el mismo campo mientras tanto, gana el último.
  - **Nada se pierde ni se convierte:** un buscador con texto y sin elección conserva el texto, lo dice («Elegí una opción de la lista o borrá lo escrito.») y frena el guardado; vacío, Enter sigue al próximo campo. Una cantidad va en unidades enteras (`core/components/forms/quantity.ts`): «2.5», «2,5» o «-3» quedan escritos, se dicen y no se guardan. El widget marca el control con `data-problem` y el formulario no envía mientras exista.
  - **Productos de un pedido nuevo:** un buscador agrega; cada renglón dice precio, «Hay N, faltan M», cantidad y subtotal, y abajo el total. Un faltante se avisa, no frena.
- **Toda ventana de las aplicaciones:** `Modal` con título y descripción, sin un desplazamiento dentro de otro, no más ancha ni más alta que su contenido, título y botones siempre a la vista. Las de formulario usan `mobileSheet`; las de una pregunta quedan chicas. Con varias abiertas, las teclas, Enter, ⌘ o Ctrl+Enter (el botón `submit` de la ventana) y el envío son solo de la de arriba: `Modal` no deja que un evento salga de su ventana hacia quien la abrió. Tab nunca sale de la ventana, y al cerrar una pregunta el foco vuelve al campo.
- **Encabezado:** `PageHeader`: título de 24/32, descripción y acciones; en el celular las acciones van debajo.
- **Página de un registro:** `RecordHeader` para todos los objetos y los documentos: icono de dos tonos (trazo azul, una parte dorada), tipo, nombre, acciones, hasta cinco datos clave (`recordLayouts`: un estándar y una entrada por objeto que difiere) y la ruta de estados. El menú «···» queda en la línea del nombre; en el celular las demás acciones van debajo, a todo el ancho. Hay como mucho una acción primaria: el paso siguiente si existe, si no «Editar». El dinero lleva la moneda del registro, y ninguna si no se conoce. El total de un pedido lleva la moneda de sus líneas, una por línea si un pedido viejo las mezcla.
- **Secciones de un registro:** «Detalles» agrupa los campos por la sección que dice el esquema, en su orden, con «Información» (General) primero; un campo sin sección va ahí. Los formularios siguen el mismo orden. Los campos estándar que llegaron después de las listas no se agregan solos a columnas ni datos clave.
- **Stock de un producto:** se escribe solo al crearlo. Después se cambia con «Ajustar stock» (la acción primaria del encabezado de quien puede ajustar, con «Editar» como secundaria; en un `Modal` que dice cuánto va a quedar antes de guardar), y «Movimientos de stock» va en Detalles, en su propia tarjeta: se ordena por cualquier columna y se filtra por motivo y fecha, en el servidor.
- **Fotos de un producto:** se suben como archivos; ningún campo pide claves ni direcciones (`imageKeys` solo se escribe por API). «Fotos» está en la ficha, en el formulario de edición y en el paso que sigue a crearlo: agregar (botón, arrastrar o la cámara en el celular), «Hacer principal» y «Quitar», que pregunta en un `Modal`. Cada archivo muestra su avance; el que falla dice por qué y se reintenta; salir de la página mientras sube avisa. La principal reemplaza el icono del encabezado (56 px, redondeada). Una foto se ve siempre entera (`object-contain` sobre fondo neutro), nunca recortada; las listas no muestran fotos, se ven adentro del registro. Toda imagen tiene su caja con medidas fijas y texto alternativo con el nombre del producto. Quien no puede cambiarlas las ve sin botones.
- **Tablas dentro de un registro:** cada una (productos de un pedido, movimientos de stock, listas relacionadas, renglones de un documento) es su propia tarjeta blanca, `RecordSection`: título, cantidad y acciones arriba, buscador y filtros en la misma franja que las listas, la tabla (`DataTable`) de borde a borde y tarjetas por fila cuando no entra. Nunca una caja dentro de otra: la tarjeta de los campos no contiene tablas. Cargando, vacío, sin resultados y error se dicen adentro (`TableLoading`, `SectionMessage`). En el celular, donde no hay encabezados, se ordena con «Ordenar» (`SortSelect`). La columna «Información del sistema» va al costado solo desde 1280 px.
- **Listas relacionadas:** las columnas son las que la lista propia del objeto muestra sin configurar (sin la que apunta al registro), con los mismos permisos; en los pedidos de un producto se suma «Cantidad». Buscar, filtrar (todas las condiciones a la vez), ordenar por cualquier columna y paginar se hacen en el servidor sobre todos sus registros, cada lista con su estado. «Ver todos» abre la lista del objeto con la relación, la búsqueda, los filtros y el orden en uso, cada uno para leer y quitar; esa visita no se guarda como vista de la persona. Sin permiso sobre el objeto no hay lista ni cantidad. Los productos de un pedido no se repiten en «Relacionados».
- **Volver a un registro:** la pestaña, la búsqueda, los filtros, el orden y la página de cada lista (y el orden y filtros de movimientos y productos del pedido) viven en la dirección del registro, con un prefijo por lista (`core/lib/pageState.ts`), escritos sin navegar; el lugar de la página se guarda en la entrada del historial (`useKeptScroll`). «Atrás» lo encuentra, un enlace abre limpio y dos pestañas del navegador no se mezclan.
- **Columnas contadas de un pedido** (fecha, productos, total y, de un producto, cantidad): se ordenan y filtran en el servidor, en la lista del objeto y en las relacionadas. La fecha es el día de la zona de la empresa; el total compara el número sin mirar la moneda y un pedido con monedas mezcladas no tiene total (lo dice el panel).
- **Valores de un filtro:** como los lee una persona: la etiqueta de la opción, el nombre del registro, dd/mm/aaaa y el dinero en unidades (la dirección guarda centavos). Lo dicen el panel y sus chips (`core/lib/filterWords.ts`).
- **Botón de crear** de una lista relacionada: «Nuevo pedido», sin mayúscula en el objeto.
- **Pedido:** «Detalles» abre con sus productos (producto con enlace y SKU, precio, cantidad, «Hay», subtotal y el total con su moneda), sin la caja de «sin datos», y se ordenan por cualquier columna. En borrador la cantidad se cambia en la tabla y la página muestra la respuesta del servidor, sin recargar; en otro estado es de solo lectura. Si falta stock, un aviso entre el encabezado y las pestañas dice cuál, y «Confirmar» queda apagado; el motivo del botón es solo su descripción accesible, sin repetir el aviso. Cada botón de paso (Confirmar, Enviar, Marcar entregado, Cancelar pedido, Volver a borrador) sale solo si el servidor dice que la persona puede correrlo (`steps` del pedido); sin ninguno no hay botones apagados, y el aviso de stock solo se muestra a quien puede confirmar o cambiar las líneas. Con una sola línea se explica que un pedido lleva al menos un producto. Sin permiso sobre el stock no hay columna «Hay» y el aviso no da números. «Cancelar pedido» pregunta en un `Modal` que vuelve a leer el pedido y dice si vuelve stock y cuántas unidades, o que ya no se puede cancelar; quien puede escribir el motivo lo elige ahí (opcional) y la ficha del pedido cancelado lo muestra, sin edición; en los demás pedidos ese campo no existe, ni entre los vacíos. La lista lo nombra, ordena y busca por su número.
- **Dato clave con enlace en el celular:** el área de 44 px se extiende fuera del renglón (`before:`), sin bajar el texto respecto de los datos de al lado.
- **Atajos de teclado:** todo cartel dice las teclas del aparato en uso (`core/lib/shortcuts.ts`: `useKeyboard`, `withMod`): «⌘K» en Mac, «Ctrl+K» en los demás, y ninguno en un celular o hasta saber cuál es. Nunca se escribe «⌘» ni «Ctrl» a mano. Una letra sola anda con Shift o sin Shift.
- **Avisos que no frenan:** un posible duplicado de cliente se muestra en su ficha y, al guardar el formulario, en un aviso con enlace que queda hasta cerrarlo. Un posible duplicado siempre dice a quién se parece (nombre, qué comparten y su valor; en Arconte, el otro documento con proveedor, comprobante, total y estado) con un enlace subrayado; lo que la persona no puede leer no se dice.
- **Lista filtrada desde el Panel:** la tarjeta abre la lista ya filtrada, y la lista dice qué muestra y ofrece ver todo.
- **Ruta de estados:** `StatusPath` en su propia franja (línea arriba, 12 px de aire; 16 px a los lados en el celular y 20 en la computadora): flechas con tilde en lo hecho y el paso actual en azul; en el celular, el nombre del paso y tramos finos. Cancelado, anulado o perdido no es un paso: de solo lectura, un solo tramo rojo; editable, el tramo rojo queda al lado de los pasos y los valores terminales se ofrecen después, separados de las flechas.
- **«/»:** lleva al buscador de la lista (`data-search="list"`) desde cualquier lugar salvo donde se escribe y dentro de un diálogo; sin lista, al de la sección (`data-search="section"`) o abre la búsqueda general, en Configuración también (`useSearchKey`).
- **Números:** `MetricCard`; de a dos por fila en el celular.
- **Tablas y listas:** siempre `DataTable`, con un solo pie que cuenta los registros.
- **Horas:** reloj de 24 horas en la zona de la plataforma (Buenos Aires).
- **Columnas de una lista sin configurar:** `defaultListFields`: nombre, estado y hasta cuatro datos útiles. Identificadores, textos largos y notas se agregan con «Columnas».
- **Controles:** 44 px de alto en el celular y 36 px desde `sm`. Nunca se muestra un identificador interno en lugar de un nombre.

## 7. Errores en Pantalla
- Todo texto de error sale de `core/lib/errors/userError.ts`: `userMessage(err, 'No se pudo guardar X. Intentá de nuevo.')`. Nunca `err.message` ni códigos HTTP; lo controla `src/__tests__/raw-error-audit.test.ts`.
- Una carga que falla muestra el error con «Reintentar», nunca una lista vacía ni un cero: el número que no se conoce es «—».
- «No tenés permisos» es solo para un 403. Si los permisos no se pudieron leer, la acción sigue denegada y el texto dice que no se pudieron cargar.
- Las pantallas de caída y de página inexistente usan `core/components/errors/ErrorScreen.tsx`.
