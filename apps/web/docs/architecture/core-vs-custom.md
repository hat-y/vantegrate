# `core` vs `custom` — mecanismo y política

> **Estado: Actual**. Describe la separación que el código aplica hoy. La
> justificación histórica del split vive en `README.md` y no se repite acá.

El frontend separa **mecanismo genérico** (lo que no cambia entre forks de
Vantegrate) de **política de producto** (lo que cada fork decide). El primero
vive en `src/core/`, el segundo en `src/custom/`.

---

## Regla de dependencia

```text
src/custom/ ─── importa ──► src/core/
src/core/   ─── importa ──► src/custom/registry.custom.ts (costura del registry)
```

La dirección predominante es de `custom` hacia `core`, pero no es absoluta en el código vivo: [`src/core/registry/componentRegistry.ts`](../../src/core/registry/componentRegistry.ts) importa `customRegistry` para construir `mergedRegistry`. Fuera de esa costura explícita, una dependencia nueva de `core` hacia UI o política de `custom` debe tratarse como una señal de diseño y revisarse.

El `core/` aporta:

- Tipos y reducor del workspace de pestañas.
- Componentes UI genéricos del workspace (bar, launcher, modal de tope).
- Adaptador de catálogo + helper de URL (`buildTabHref`).
- Hooks transversales (`useLogoutCleanup`, `installJwt401Interceptor`).

El `custom/` aporta:

- Instancia concreta de `TabsConfig`.
- Registro de componentes de página del fork.
- Integración con el _layout_ y el enrutador de Next (`TabsIntegration`).
- Atajos, _mount_ del modal de tope, _placeholder_ y _badge_ de app activa.

---

## El seam `TabsConfig`

`TabsConfig` (definido en `src/core/tabs/types.ts`, instanciado en
`src/custom/tabs-config.ts`) es la única superficie que el `core/` expone para
inyectar política.

```ts
export type TabsConfig = {
  pinnedSeed: Tab[];
  cap: { max: number; exemptPinned: boolean };
  recentLimit: number;
  overflowTriggerTabs: number;
  storageKey: string;
  broadcastChannel: string;
  catalog(profile: NavProfile): { apps: NavApp[] };
  routeFixed: Tab[];
};
```

El `core/` consume este objeto y nada más:

- `TabsProvider` lo recibe por _props_.
- `dispatchers.buildDispatchers` lo lee desde un `useRef` para mantener identidad estable de los _callbacks_.
- `VantegrateCatalogAdapter` lo lee en `useMemo` para resolver el catálogo.

Si necesitás cambiar el límite de pestañas, el texto de la semilla fijada o el
comportamiento del catálogo, **tocá `src/custom/tabs-config.ts`**. No hay otra
puerta.

---

## Lista de cotejo: ¿dónde va mi código nuevo?

| Necesidad                                             | Va en `src/core/` si…                                                        | Va en `src/custom/` si…                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Agregar un tipo o invariante del workspace            | Define cómo funciona una pestaña genérica.                                   | Solo describe datos del fork.                                                       |
| Tocar el reducer o los dispatchers                    | Cambia la semántica causal (Lamport, tombstones, _reopen_, _merge_).         | Lo que cambia es solo "qué se abre" o "cómo se muestra".                            |
| Agregar un nuevo componente UI del workspace          | Es reutilizable entre forks (bar, modal, launcher genérico).                 | Es branding, atajo, copy o badge propio del fork.                                   |
| Definir qué apps y tabs existen                       | Es el contrato del mecanismo (`NavApp`, `NavTab`, `resolveCoreNavigation`).  | Es la lista concreta del fork (hoy, `SELLIUM_NAV` en `core/navigation/sellium.ts`). |
| Registrar un componente de página                     | Vive en `core/pages/` y se considera genérico.                               | Vive en `custom/pages/` o `custom/components/` y solo lo usa este fork.             |
| Sumar un endpoint                                     | No — los endpoints viven en `src/app/api/...`, fuera de `core/` y `custom/`. | Idem.                                                                               |
| Cambiar el storage key, el broadcast channel o el cap | No — eso vive en `TabsConfig`.                                               | Sí, en `src/custom/tabs-config.ts`.                                                 |

---

## Ejemplos concretos del fork

### ✓ Patrón correcto

Agregar una pestaña a Sellium (más tabs en la NavApp):

- `src/core/navigation/sellium.ts` — agregar `NavTab` al array `tabs` de `SELLIUM_NAV`.
- `src/custom/registry.custom.ts` — registrar el `COMPONENT_KEY` correspondiente.
- Crear el componente en `src/custom/components/...` o `src/custom/pages/...`.
- Si es una ruta con servidor, agregar `src/app/(app)/sellium/<slug>/page.tsx`.
- Si vive en root (`/customers`, `/products`, `/orders`), agregarlo a
  `ROOT_LEVEL_SLUGS` en `src/core/tabs/VantegrateCatalogAdapter.tsx` para que
  `buildTabHref` lo construya bien.

> Nota: hoy `sellium.ts` vive en `core/navigation/` aunque sea política de
> producto. Es la única excepción al read-only estricto de `core/` y se
> justifica porque la firma del grafo (`NavApp`, `NavTab`) y el resolver
> genérico viven al lado. Ver
> [roadmap/postgres-navigation.md](../roadmap/postgres-navigation.md) para
> cuándo se mueve el origen de los datos a un backend.

### ✓ Patrón correcto

Cambiar el límite de pestañas o el texto del Dashboard fijado:

- Editar `src/custom/tabs-config.ts` y nada más. No tocar `src/core/tabs/reducer.ts`.

### ✓ Patrón correcto

Cambiar el atajo de "reabrir última cerrada":

- Editar `src/custom/components/tabs/ReopenShortcut.tsx`. La cola vive en
  `core/tabs/reopenRing.ts`, pero la tecla y los filtros de foco son política.

### ✓ Excepción documentada: registry helpers en `src/core/lib/registry/`

El guardiano arquitectónico `entityFormArchitecturalGuard.test.ts` escanea todo
`*.tsx` bajo `src/core/components/entity/` para evitar que el formulario genérico
ramifique por objeto (`apiName === 'Order'`, etc.). `src/core/lib/registry/`
queda **explícitamente fuera** del escaneo porque los helpers de registry
legítimamente enrutan a endpoints SQL / API de _backend_ usando helpers como
`isSqlOrderApiName(apiName)`. Esa función decide si el `apiName` corresponde
a la tabla SQL `Order` (no a la entidad CO genérica) — es routing de
infraestructura, no comportamiento de UI. Verificar la presencia de
`isSqlOrderApiName(...)` en `src/core/lib/registry/` es esperado y correcto.

### ✗ Anti-patrón: lógica de producto en `core/`

Poner un componente de Sellium dentro de `src/core/tabs/components/`:

- Rompe la regla de dependencia: `src/core/` ya no es genérico.
- Hace que cualquier _fork_ futuro herede UI de Sellium.
- Dificulta el `git pull upstream` desde el repo base.

### ✗ Anti-patrón: mecanismo genérico en `custom/`

Reimplementar un reducer de pestañas en `src/custom/`:

- Rompe la garantía de Lamport + tombstones compartida entre forks.
- Duplica el _merge_ causal entre ventanas del navegador.

### ✗ Anti-patrón: pasar datos del fork por props a componentes de `core/`

`WorkspaceTabBar` ya acepta `tabs` como prop. Si necesitás que el bar sepa algo
específico de Sellium (por ejemplo, "este tab es de chat"), agregá un campo
opcional en `WorkspaceTabItem` con valor por defecto razonable. **No** hagas que
el bar importe de `custom/`.

### ✗ Anti-patrón: leer `TabsConfig` directamente desde un componente de `custom/`

`TABS_CONFIG` se importa en algunos archivos de `custom/` (ver
`VantegrateCatalogAdapter` y el propio `tabs-config.ts`). Cuando un componente
necesita los valores, leyéndolo es correcto. Lo que **no** debe pasar es que un
componente de `custom/` modifique `TABS_CONFIG` en runtime o redefina su forma:
cualquier cambio va en `src/custom/tabs-config.ts` antes del _mount_ del
`TabsProvider`.

---

## Cómo se monta todo en producción

`src/app/(app)/layout.tsx` compone la pila en este orden, una sola vez por sesión autenticada:

```
<AppLayout> (server component, verifica JWT y redirige según sesión)
  └─ <TabsIntegration>                          ← src/custom/components/TabsIntegration.tsx
        └─ <TabsProvider config={TABS_CONFIG}>  ← src/core/tabs/TabsProvider.tsx
              ├─ <TabsAutoTrack />              ← dentro de TabsIntegration (retorna null)
              └─ <AppShell>                     ← src/app/(app)/AppShell.tsx (children)
                    ├─ header principal + <AppLauncher /> ← src/core/components/AppLauncher.tsx
                    ├─ header de workspace + <WorkspaceTabBar />
                    └─ <main>{children}</main>   ← page resuelta por App Router
```

Esa pila es lo único que mantiene vivo el estado entre navegaciones: el `TabsProvider` se monta en `layout.tsx` (no en `page.tsx`), así un cambio de ruta dentro de `(app)` no desmonta el contexto.

> **Componentes implementados sin mount en producción.**
> `src/custom/components/tabs/CapFullModalMount.tsx` y
> `src/custom/components/tabs/ReopenShortcut.tsx` existen en disco y tienen
> cobertura de tests, pero `TabsIntegration` no los incluye en su árbol y
> `(app)/layout.tsx` tampoco los monta por separado. Hoy el modal de tope (UX de
> rechazo por cap) y el atajo `Ctrl/Cmd + Shift + T` están **dormidos**: el
> mecanismo subyacente (`state.capModalPending`, `reopenRing` en
> `src/core/tabs/reopenRing.ts`, dispatchers `closeTab` y `reopenLastClosed`)
> está disponible, pero ningún componente del árbol de producción lo conecta.
> Ver [tabs.md](./tabs.md#límites-y-caveats-actuales) para el detalle.

---

## Resumen en una tabla

| Pregunta                                                       | Respuesta                                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| ¿Quién decide cuántas pestañas puedo tener?                    | `custom/tabs-config.ts` (`cap.max`).                                                                   |
| ¿Quién decide qué apps existen?                                | `core/navigation/sellium.ts` (estático hoy).                                                           |
| ¿Quién decide qué componente renderiza una pestaña?            | `custom/registry.custom.ts` + `core/registry/componentRegistry.ts` (fusión: _core_ + _custom_).        |
| ¿Quién decide el atajo "reabrir última cerrada"?               | `custom/components/tabs/ReopenShortcut.tsx`.                                                           |
| ¿Quién decide qué pasa cuando expira la sesión?                | `core/tabs/hooks/useLogoutCleanup.ts` (mecanismo) + `useLogout` en `core/auth/useLogout.ts` (gatillo). |
| ¿Quién decide cómo se sincroniza entre pestañas del navegador? | `core/tabs/broadcast.ts`.                                                                              |
