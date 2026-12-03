# Sistema de diseño

> **Estado: Actual**. **Vantegrate OS** usa Tailwind CSS v4 con configuración
> CSS-first. No existe `tailwind.config.*`; los tokens y utilidades propias se
> declaran en CSS.

## Arquitectura CSS-first

```text
src/app/layout.tsx
  -> src/app/globals.css
       -> @import "tailwindcss"
       -> @import "../core/design-system/sellium.css"

postcss.config.mjs
  -> @tailwindcss/postcss
```

[`globals.css`](../../src/app/globals.css) es la entrada global: declara el
orden de capas, importa fuentes web, carga Tailwind y el set de tokens Sellium,
y conserva estilos globales de `body`, scrollbar y avatar.

[`sellium.css`](../../src/core/design-system/sellium.css) concentra tokens
compartidos y utilidades de sombra.
[`postcss.config.mjs`](../../postcss.config.mjs) habilita
`@tailwindcss/postcss`; no agrega un segundo sistema de configuración.

## Tokens verificados

El bloque `@theme inline` genera utilidades de Tailwind a partir del namespace de cada variable:

| Namespace CSS | Tokens actuales                                                                                                                         | Utilidades resultantes típicas                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `--color-*`   | `primary`, `primary-soft`, `secondary`, `deep-navy`, `background`, `surface`, `surface-alt`, `text-main`, `text-muted`, `border-subtle` | `bg-primary`, `text-text-main`, `border-border-subtle`, `ring-primary`, `from-primary` |
| `--font-*`    | `display`, `body`; `globals.css` conserva `sans`                                                                                        | `font-display`, `font-body`, `font-sans`                                               |
| `--radius-*`  | `default`, `lg-token`, `xl-token`, `2xl-token`                                                                                          | Variables disponibles para la escala de radius de Tailwind v4 según su namespace.      |

Las utilidades explícitas de [`sellium.css`](../../src/core/design-system/sellium.css) son:

- `.custom-shadow` y `.shadow-custom`: aliases de la elevación base;
- `.shadow-card`: elevación ligera de panel;
- `.shadow-inset-primary`: riel interno con el color primario.

[`globals.css`](../../src/app/globals.css) agrega `.avatar-ring` y estilos
globales de scrollbar. Estas clases no nacen de `@theme`; son utilidades CSS
escritas a mano.

## Cómo se generan los nombres

En Tailwind v4, declarar `--color-primary` dentro de `@theme inline` permite
usar familias de utilidades que consumen colores: `bg-primary`, `text-primary`,
`border-primary`, `ring-primary`, entre otras. De forma análoga,
`--font-display` produce `font-display`.

La regla práctica es nombrar el token por **rol semántico**, no por valor visual:

```css
@theme inline {
  --color-status-warning: #...;
  --font-data: "...", sans-serif;
}
```

Después, el componente usa `bg-status-warning` o `font-data`. No debe repetir el
hexadecimal ni declarar una clase arbitraria para cada uso.

## Tipografía real

Actualmente conviven tres familias:

| Familia            | Cómo entra                                                                                              | Uso observado                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Outfit             | Google Fonts vía `@import` en `globals.css`; tokens `font-display` y `font-sans`; también es el `body`. | Shell general y encabezados con `font-display`.                                                  |
| Inter              | Mismo `@import`; token `font-body`.                                                                     | Disponible para cuerpo de producto, pero no es el default global.                                |
| Geist / Geist Mono | `next/font/google` en `src/app/layout.tsx`, expuestas como variables `--font-geist-*`.                  | Las variables se montan en `<html>`, pero los tokens activos del sistema apuntan a Outfit/Inter. |

Esto es una inconsistencia actual, no tres niveles intencionales del sistema.
Antes de sumar otra familia, debe decidirse si se elimina Geist del layout o se
integra explícitamente en los tokens. Agregar una cuarta fuente aumentaría costo
de red, variación visual y mantenimiento.

## Primitivas reutilizables

| Primitiva              | Ubicación                                                                                            | Convenciones verificadas                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `AppLauncher`          | [`src/core/components/AppLauncher.tsx`](../../src/core/components/AppLauncher.tsx)                   | Entrada de producto al catálogo; compone adapter y launcher genérico.                      |
| `WorkspaceTabBar`      | [`src/core/tabs/components/WorkspaceTabBar.tsx`](../../src/core/tabs/components/WorkspaceTabBar.tsx) | Navegación de workspace, tabs fijadas, scroll y controles por teclado.                     |
| `CapFullModal`         | [`src/core/tabs/components/CapFullModal.tsx`](../../src/core/tabs/components/CapFullModal.tsx)       | Diálogo accesible con foco y cierre; su mount de producto está dormido.                    |
| `useConfirm` / diálogo | [`src/core/components/ui/ConfirmDialog.tsx`](../../src/core/components/ui/ConfirmDialog.tsx)         | Portal, `role="dialog"`, `aria-modal`, label por id, Escape y backdrop.                    |
| `Modal`                | [`src/custom/components/Modal.tsx`](../../src/custom/components/Modal.tsx)                           | Portal, tamaños predefinidos, Escape, backdrop y `aria-labelledby`.                        |
| `ResponsiveTable`      | [`src/custom/components/ResponsiveTable.tsx`](../../src/custom/components/ResponsiveTable.tsx)       | Tabla desde `sm`; tarjetas apiladas en móvil; `aria-label`, headers y estado seleccionado. |

`CapFullModalMount` y `ReopenShortcut` están implementados y probados, pero **no
se montan en producción**. Deben etiquetarse como primitivas dormidas, no como
capacidades visibles.

## Convenciones responsive y de accesibilidad

El código vivo respalda estas pautas:

- enfoque mobile-first con variantes `sm:`, `md:` y `lg:`;
- contenedores `w-full`, límites `max-w-*` y overflow horizontal donde una tabla o barra no cabe;
- contenido alternativo por breakpoint, como tabla desktop y tarjetas mobile;
- botones con `type`, `title` o `aria-label` cuando el texto visible no alcanza;
- diálogos con `role="dialog"`, `aria-modal`, título asociado, Escape y click en backdrop;
- controles de tabs con navegación de teclado y estados activos visibles;
- decoraciones SVG marcadas `aria-hidden` cuando corresponde.

Estas son convenciones observadas, no garantía automática. Cada componente nuevo
debe verificar foco, nombre accesible, orden de teclado y contraste.

## Reglas para extender el sistema

### Colores

1. Agregar un token semántico `--color-*` en `sellium.css`.
2. Reutilizar la utilidad generada (`bg-*`, `text-*`, `border-*`, etc.).
3. Evitar hexadecimales inline en JSX o clases arbitrarias como `bg-[#...]`.
4. Si el color solo expresa opacidad de un token existente, preferir modificadores como `bg-primary/10`.

### Fuentes

1. Resolver primero la convivencia Geist/Outfit/Inter.
2. Importar la fuente una sola vez en la entrada CSS o con una estrategia coherente de `next/font`.
3. Exponerla como `--font-*` y consumir `font-*`; no repetir `font-family` por componente.

### Sombras

1. Agregar una utilidad nombrada por función (`shadow-card`, no `shadow-17`).
2. Definirla una vez dentro de `@layer utilities`.
3. Reutilizar tokens de color cuando la sombra represente un estado de marca.

### Configuración

- Mantener la arquitectura CSS-first.
- No crear `tailwind.config.js`, `.ts`, `.mjs` ni equivalentes para resolver un token local.
- Preservar el orden de capas declarado en `globals.css`; evita que Preflight gane sobre utilidades de componentes.

## Limitaciones actuales

- El sistema es **solo claro**; no hay tema oscuro definido. Algunas clases `dark:*` aisladas no constituyen un tema soportado.
- No hay reglas `prefers-reduced-motion`; las transiciones y animaciones nuevas deben evaluarse antes de ampliar movimiento.
- Geist está cargada, pero no alineada con los tokens tipográficos de Outfit/Inter.
- Existen valores globales heredados (`--background`, `--foreground`) además de los tokens Sellium.
- `CapFullModalMount` y `ReopenShortcut` permanecen dormidos aunque su mecanismo tenga pruebas.

## Siguiente lectura

- [Arquitectura del frontend](./frontend-architecture.md)
- [Registro de navegación](./navigation-registry.md)
- [Tabs](./tabs.md)
