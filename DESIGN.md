# DESIGN.md — Sistema Visual, Tipografía, CLS y Responsive de Vantegrate Core

## 1. Arquitectura de Design Tokens (W3C DTCG)
Basada en [W3C Design Tokens v1](https://www.w3.org/community/design-tokens/2025/10/28/design-tokens-specification-reaches-first-stable-version/) y compilada con [Style Dictionary](https://styledictionary.com/info/tokens/):
- **Primitivos (`core/`, inmutables):** escalas de color, espaciado en base `4px` (`4, 8, 12, 16, 24, 32, 48px`) y radios.
- **Semánticos (`theme.override.css`, única capa editable por cliente):** `--color-surface-canvas`, `--color-surface-card`, `--color-brand-accent`, `--color-status-danger`.
- **De Componente (`core/`):** consumen únicamente tokens semánticos (`--button-primary-bg`, `--sidebar-width`).

**Regla de Linting:** ESLint/Stylelint rechaza cualquier PR con colores hex/RGB hardcodeados o etiquetas nativas (`<button>`, `<input>`) fuera de las primitivas de `src/core/design-system/`.

## 2. Escala Tipográfica Oficial (Modular 1.2 Minor Third)
Fuentes: `Inter` o `Plus Jakarta Sans` (glifos `I/l/1` distinguibles) + `JetBrains Mono` para datos/código. Basado en [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/) y [Accessibility.build](https://accessibility.build/guides/accessible-typography-wcag):

| Rol | Tamaño | Line-height | Peso | Tracking | Uso |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Display / KPI | 36px (2.25rem) | 1.15 (41px) | 700 | -0.025em | Métricas principales (`tabular-nums`) |
| H1 — Página / Tab | 28px (1.75rem) | 1.20 (34px) | 700 | -0.02em | Único H1 por vista |
| H2 — Sección | 20px (1.25rem) | 1.30 (26px) | 600 | -0.015em | Bloques y paneles |
| H3 — Subsección | 16px (1.00rem) | 1.40 (22px) | 600 | -0.01em | Formularios y drawers |
| Body | 15–16px | 1.55 (24px) | 400 | 0 | Texto base (siempre >= 1.5x) |
| Body Small | 14px (0.875rem) | 1.45 (20px) | 400 | 0 | Celdas de tabla y ayudas |
| Caption / Header | 12px (piso mínimo) | 1.35 (16px) | 500 | +0.02em | Encabezados de tabla y metadatos |
| Monospace | 13–14px | 1.40 | 400/500 | 0 | IDs, `COMPONENT_KEY`, montos (`tabular-nums`) |

## 3. Medidas Fijas, Contraste y Estabilidad Visual (CLS <= 0.1)
- **Ancho de lectura:** `max-width: 65ch` (alineado a la izquierda, prohibido justificar).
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
- **Encabezado:** `SetupPageHeader`. Las migas repiten el grupo que muestra el menú lateral.
- **Color del texto:** `SetupShell` aplica `data-tone="neutral"`. El azul de marca queda solo para el título de la página, la página elegida del menú, los enlaces y los botones primarios; títulos de tarjeta, etiquetas y valores van en gris casi negro.
- **Contenido:** tarjetas `SetupSection`, a todo el ancho; `SetupEmpty` cuando todavía no hay nada.
- **Controles:** `setupBtn`, `setupBtnPrimary`, `setupIconBtn`, `setupInput`, `SetupField`, `SwitchRow` y `SetupSwitch` (44 px de alto en el celular, 36 px desde `sm`).
- **Guardado:** una sola `SaveBar`, visible únicamente cuando hay cambios.
- **Elegir y ver detalle:** `SetupPicker`: lista en laptop, selector nativo en el celular.
- **Tablas:** siempre `DataTable` (`core/components/ui`), la tabla por defecto de la plataforma, dentro de `SetupList` cuando es una lista con buscador y filtros (`SetupSearch`, `SetupFilter`). En el celular cada fila es un bloque (`renderMobileCard` con `SetupRowCard`). Las acciones de una fila van en `SetupRowMenu` («···»).
- **Permisos:** lo que puede hacer un conjunto, un grupo o una persona se muestra con `AbilitiesSection`: grilla de datos por permiso y tabla de apps. Lo delicado va en naranja y se explica una sola vez.

## 6. Pantallas de las Aplicaciones
Mismas reglas que Setup, con las piezas de `core/components/ui` (lo controla `src/__tests__/apps-ui-audit.test.ts`):
- **Encabezado:** `PageHeader`: título de 24 px, descripción y acciones; en el celular las acciones van debajo.
- **Página de un registro:** `RecordHeader` para todos los objetos y los documentos: icono de dos tonos (trazo azul, una parte dorada), tipo, nombre, acciones, hasta cinco datos clave (`recordLayouts`: un estándar y una entrada por objeto que difiere) y la ruta de estados. El menú «···» queda en la línea del nombre; en el celular las demás acciones van debajo, a todo el ancho. Hay como mucho una acción primaria: el paso siguiente si existe, si no «Editar». El dinero lleva la moneda del registro, y ninguna si no se conoce.
- **Ruta de estados:** `StatusPath` en su propia franja (línea arriba, 12 px de aire; 16 px a los lados en el celular y 20 en la computadora): flechas con tilde en lo hecho y el paso actual en azul; en el celular, el nombre del paso y tramos finos. Cancelado, anulado o perdido no es un paso: de solo lectura, un solo tramo rojo; editable, el tramo rojo queda al lado de los pasos y los valores terminales se ofrecen después, separados de las flechas.
- **«/»:** lleva al buscador de la lista (`data-search="list"`) desde cualquier lugar salvo donde se escribe y dentro de un diálogo; sin lista, abre la búsqueda general (`useSearchKey`).
- **Números:** `MetricCard`; de a dos por fila en el celular.
- **Tablas y listas:** siempre `DataTable`, con un solo pie que cuenta los registros.
- **Columnas de una lista sin configurar:** `defaultListFields`: nombre, estado y hasta cuatro datos útiles. Identificadores, textos largos y notas se agregan con «Columnas».
- **Controles:** 44 px de alto en el celular y 36 px desde `sm`. Nunca se muestra un identificador interno en lugar de un nombre.

## 7. Errores en Pantalla
- Todo texto de error sale de `core/lib/errors/userError.ts`: `userMessage(err, 'No se pudo guardar X. Intentá de nuevo.')`. Nunca `err.message` ni códigos HTTP; lo controla `src/__tests__/raw-error-audit.test.ts`.
- Una carga que falla muestra el error con «Reintentar», nunca una lista vacía ni un cero: el número que no se conoce es «—».
- «No tenés permisos» es solo para un 403. Si los permisos no se pudieron leer, la acción sigue denegada y el texto dice que no se pudieron cargar.
- Las pantallas de caída y de página inexistente usan `core/components/errors/ErrorScreen.tsx`.
