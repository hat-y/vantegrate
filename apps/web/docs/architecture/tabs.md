# Tabs

> **Estado: Actual**. Describe el comportamiento del código en la rama actual
> del repositorio. Lo que aún no está implementado vive en
> [roadmap/postgres-navigation.md](../roadmap/postgres-navigation.md).

Capítulo principal del sistema de pestañas (workspace) de Vantegrate OS. Cubre
el modelo mental, las responsabilidades por archivo, los flujos de extremo a
extremo y los valores de configuración verificados.

---

## Modelo mental

Una **pestaña** es un par `(appName, tabSlug)` ya abierto en el workspace. El
workspace es _client-side_: vive en el navegador, se persiste en `localStorage`
y se sincroniza con otras pestañas del mismo navegador mediante
`BroadcastChannel` (con fallback a `storage` event).

Cuatro conceptos lo sostienen:

| Concepto                     | Qué es                                                                                                                                                    | Dónde vive                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Pestaña (`Tab`)**          | Estado de una ruta abierta. Tiene id, `kind`, `appName`, `tabSlug`, `componentKey`, `label`, `pinned`, `openedAt`, `lastAccessedAt`, `membershipVersion`. | `src/core/tabs/types.ts`                                                                       |
| **Estado (`TabsState`)**     | Lista de pestañas, activa, modal de tope pendiente, _tombstones_, contadores Lamport por actor.                                                           | `src/core/tabs/types.ts`                                                                       |
| **Reducidor + dispatchers**  | Transiciones puras sobre `TabsState`; _dispatchers_ envuelven las acciones con id, timestamps y tombstones.                                               | `src/core/tabs/reducer.ts`, `src/core/tabs/dispatchers.ts`                                     |
| **Proveedor + persistencia** | Contexto React, hidratación desde `localStorage`, publicación por `BroadcastChannel`.                                                                     | `src/core/tabs/TabsProvider.tsx`, `src/core/tabs/persistence.ts`, `src/core/tabs/broadcast.ts` |

Lo que es **política de producto** (qué apps existen, qué texto se muestra, qué
atajos se montan) vive en `src/custom/` y se inyecta al mecanismo mediante el
seam [`TabsConfig`](#la-costura-tabsconfig).

---

## La costura `TabsConfig`

`TabsConfig` es el contrato entre mecanismo y producto. Lo define `src/core/tabs/types.ts` y lo instancia `src/custom/tabs-config.ts`.

| Campo                 | Valor verificado (`src/custom/tabs-config.ts`) | Significado                                                                                         |
| --------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `pinnedSeed`          | `[dashboardPinned]`                            | Pestaña fijada al sembrar el workspace.                                                             |
| `cap.max`             | `25`                                           | Tope duro de pestañas no fijadas.                                                                   |
| `cap.exemptPinned`    | `true`                                         | Las fijadas no cuentan contra el tope.                                                              |
| `recentLimit`         | `5`                                            | Cantidad de "Tabs recientes" en el launcher.                                                        |
| `overflowTriggerTabs` | `7`                                            | Umbral histórico para overflow del bar (el bar hoy hace _scroll_ horizontal; el valor se conserva). |
| `storageKey`          | `'vantegrate:tabs:v1'`                         | Clave de `localStorage`.                                                                            |
| `broadcastChannel`    | `'vantegrate:tabs:v1'`                         | Nombre del canal de sincronización.                                                                 |
| `catalog(profile)`    | `(p) => ({ apps: resolveCoreNavigation(p) })`  | Resuelve el grafo de apps filtrado por perfil.                                                      |
| `routeFixed`          | `[dashboardPinned]`                            | Tabs cuya URL es una ruta fija (no pasan por el resolver dinámico).                                 |

> El perfil (`'admin' \| 'agent' \| 'user'`) está en la firma de `catalog` y de
> `resolveCoreNavigation`, pero **hoy se ignora**: `resolveCoreNavigation`
> recibe el perfil y devuelve siempre el mismo grafo estático. Ver
> [roadmap/postgres-navigation.md](../roadmap/postgres-navigation.md).

---

## Responsabilidades por archivo

| Archivo                                           | Rol                                                                                                                                                                                                            |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/tabs/types.ts`                          | Tipos canónicos (`Tab`, `TabsState`, `TabsAction`, `Tombstone`, `LamportVersion`, `TabsConfig`) y constantes (`TABS_SCHEMA_VERSION = 'v2'`, `INITIAL_TABS_STATE`).                                             |
| `src/core/tabs/reducer.ts`                        | Reductor puro. Maneja Lamport, _tombstones_ (cap 50, orden por `closedAt`), `sameRoute`, `pickNeighbor` y `REPLACE_ALL` (fusión causal).                                                                       |
| `src/core/tabs/dispatchers.ts`                    | _Wrappers_ de alto nivel: `openTabOrFocus`, `closeTab`, `pinTab`, `unpinTab`, `moveTab`, `activateTab`, `reopenLastClosed`, `openAppTabs`, `closeAppTabs`, `clear`, `hydrate`.                                 |
| `src/core/tabs/persistence.ts`                    | `readPersisted` / `writePersisted` / `clearPersisted`. Lee/escribe la forma `TabsPersistedShape` con `schemaVersion: 'v2'`. Maneja `QuotaExceededError` evictando pestañas (con `exemptPinned` salta fijadas). |
| `src/core/tabs/broadcast.ts`                      | `postBroadcast` + `attachBroadcastListener`. Usa `BroadcastChannel` cuando existe; si no, _fallback_ por evento `storage` en una clave lateral con remoción diferida.                                          |
| `src/core/tabs/reopenRing.ts`                     | Cola de pestañas cerradas para "reabrir última cerrada" (cap 10, en memoria).                                                                                                                                  |
| `src/core/tabs/orderForBar.ts`                    | Orden estable para el `WorkspaceTabBar`: bloque fijado por `pinnedAt` y bloque normal por `openedAt`, ambos con `id` como desempate.                                                                           |
| `src/core/tabs/TabsProvider.tsx`                  | Contexto React. Refs estables para que los _callbacks_ lean estado fresco sin perder identidad. Hidrata una vez, persiste en cada commit, publica por broadcast.                                               |
| `src/core/tabs/useTabs.ts`                        | Reexporta `useTabs` y el tipo `TabsContextValue`.                                                                                                                                                              |
| `src/core/tabs/VantegrateCatalogAdapter.tsx`      | Adapter que conecta el catálogo de navegación con los dispatchers + router de Next. Define `buildTabHref`, `ROOT_LEVEL_SLUGS` (`customers`, `products`, `orders`) y `DASHBOARD_HREF`.                          |
| `src/core/tabs/components/WorkspaceTabBar.tsx`    | Barra visual estilo Salesforce: fijado a la izquierda, _scroll_ horizontal, _drag and drop_, atajo Ctrl/Cmd+Shift+←/→, highlight temporal de "recién abierta".                                                 |
| `src/core/tabs/components/AppLauncherGeneric.tsx` | Panel "Mis Aplicaciones": lista vertical + columna derecha con tabs de la app _hovered_. Botón × por app para cerrar todas sus pestañas no fijadas.                                                            |
| `src/core/tabs/components/CapFullModal.tsx`       | Modal accesible que se muestra cuando se rechaza una apertura por tope (`role="dialog"`, _focus trap_, Escape, click afuera).                                                                                  |
| `src/core/tabs/components/PinnedDot.tsx`          | Indicador visual de pestaña fijada.                                                                                                                                                                            |
| `src/core/tabs/hooks/useLogoutCleanup.ts`         | `installJwt401Interceptor` envuelve `fetch` global; ante 401 contra `/api/`, dispara el _clear_ del workspace.                                                                                                 |

Política de producto (lo que se monta en cada deploy):

| Archivo                                            | Rol                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/custom/tabs-config.ts`                        | Instancia `TABS_CONFIG` con valores de Sellium.                                                                                                                                                                                                                                                                                    |
| `src/custom/registry.custom.ts`                    | Registra componentes de páginas específicas del producto (ChatInboxPage, SelliumChatConsolePage, ComparatorPage, CustomerPage, ProductPage, OrderPage).                                                                                                                     |
| `src/custom/components/TabsIntegration.tsx`        | Compone `TabsProvider` + `TabsAutoTrack`. El tracker escucha `pathname` y abre/foca la pestaña correspondiente (con `queueMicrotask` para correr después de la hidratación).                                                                                                                                                       |
| `src/custom/components/tabs/CapFullModalMount.tsx` | Lee `state.capModalPending` del contexto y monta el `CapFullModal` real. **Montado en producción** dentro de `TabsIntegration.tsx:84-85` (ver sección 7): la UI de rechazo por tope se dispara automáticamente.                                                                                      |
| `src/custom/components/tabs/ReopenShortcut.tsx`    | Atajo global `Ctrl/Cmd + Shift + T` = "reabrir última cerrada". Filtros de foco: ignora la tecla si está en `INPUT`, `TEXTAREA`, `SELECT` o `contentEditable`. **Montado en producción** dentro de `TabsIntegration.tsx:84-85` (ver sección 7): el listener de `keydown` escucha globalmente. |
| `src/custom/components/TabPlaceholder.tsx`         | Página en blanco para rutas sin componente registrado.                                                                                                                                                                                                                                                                             |
| `src/custom/components/OpenAppsSidebar.tsx`        | _Sidebar_ izquierdo del Dashboard con apps que tienen al menos una pestaña abierta.                                                                                                                                                                                                                                                |

---

## Flujos de extremo a extremo

Diagramas en ASCII plano. Cada flecha es un módulo o un _dispatch_.

### 1. Abrir una pestaña desde el launcher

```
[usuario hace click en una app]
        │
        ▼
AppLauncher → VantegrateCatalogAdapter.onOpenApp(app)
        │
        ├─► openAppTabs(inputs) ──► dispatchers.openAppTabs
        │       ├─ si excede cap: dispatch CAP_REJECTED
        │       │      ├─► reducer setea state.capModalPending
        │       │            CapFullModalMount (montado en TabsIntegration) renderiza automáticamente
        │       │            el CapFullModal cuando el reducer setea `capModalPending`.
        │       └─ si hay lugar: para cada input
        │              └─► openTabOrFocus
        │                    ├─ ya existe (sameRoute) → TOUCH + ACTIVATE
        │                    └─ nueva → OPEN (nuevo id, membershipVersion)
        │
        ├─► router.push(hrefFor(app, primera tab))
        │
        ▼
reducer muta TabsState  ─► useEffect de persistencia
                          ├─ writePersisted(storageKey, shape v2)
                          └─ postBroadcast(channel, shape)
```

### 2. Renderizar una ruta

El enrutamiento es Next App Router. Hay dos caminos:

| Camino        | Cuándo se usa                                    | Qué resuelve el componente                                                                                                                                                                                           |
| ------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ruta concreta | Existe `src/app/(app)/<ruta>/page.tsx`           | El propio `page.tsx` (server component) llama a `getRegisteredComponent` con la `COMPONENT_KEY` y renderiza la página.                                                                                               |
| Ruta dinámica | No existe ruta concreta para `(appName, tabKey)` | `src/app/(app)/[appName]/[tabKey]/page.tsx` verifica sesión, llama a `resolveCoreNavigation` + `findTabInNav`, y si hay acceso resuelve `COMPONENT_KEY` desde `mergedRegistry`. Si no, renderiza `<TabPlaceholder>`. |

`buildTabHref(appName, tabSlug)` ([`src/core/tabs/VantegrateCatalogAdapter.tsx`](../../src/core/tabs/VantegrateCatalogAdapter.tsx)) centraliza la construcción de URL: las pestañas _root-level_ (`customers`, `products`, `orders`) viven en `/<slug>`, el resto en `/<appName>/<slug>`. El Dashboard siempre vive en `/dashboard`.

### 3. Persistir

```
dispatch(baseDispatch, action)
        │
        ▼
reducer produce nuevo TabsState
        │
        ▼
React re-renderiza TabsProvider
        │
        ▼
useEffect [tabs, activeTabId, tombstones, lastSeenByActor, localLamport]
        │
        └─► writePersisted(storageKey, {
              schemaVersion: 'v2',
              tabs, activeTabId, tombstones,
              lastSeenByActor, localLamport
            }, { exemptPinned: cap.exemptPinned })
        │
        └─► postBroadcast(channel, payload, senderId)
```

- `localStorage` guarda la forma v2 (verificada: `TABS_SCHEMA_VERSION = 'v2'`).
- Si `setItem` lanza (cuota), `writePersisted` evicta pestañas no fijadas y
  reintenta. Si `exemptPinned` y todas son fijadas, devuelve `{ ok: false }`.
- El _publish effect_ salta dos veces después de la hidratación para no reenviar
  el estado inicial vacío ni el commit de SEED/REPLACE_ALL.

### 4. Sincronizar entre pestañas del navegador

```
[Pestaña A] dispatch local
        │
        └─► postBroadcast(channel, payload, senderIdA)
                │
                ▼
            BroadcastChannel 'vantegrate:tabs:v1'   (o storage event si no hay)
                │
                ▼
[Pestaña B] attachBroadcastListener.onMessage(envelope)
        │
        ├─ sender === senderIdB? → descartar (eco propio)
        ├─ !hydrated?             → descartar (aún no leyó localStorage)
        ├─ stale? (counter ≤ lastSeenByActor[sender]) → descartar
        ├─ payload idéntica al último en < 50 ms? → coalescer
        │
        ▼
suppressNextPublishRef = true
baseDispatch({ type: 'REPLACE_ALL', state: envelope.payload })
        │
        ▼
reducer fusiona (Lamport + tombstone union por routeKey, cap 50)
        │
        ▼
El commit local siguiente NO republica (suppressNextPublishRef)
```

La fusión es causal: una pestaña abierta con `membershipVersion` menor al
`closedVersion` de un _tombstone_ se descarta. `resolveActiveAfterMerge` elige
el vecino derecho-izquierdo respecto al índice activo **previo a la fusión**, no
posterior.

### 5. Cerrar una pestaña

```
closeTab(id)  ──► dispatchers.closeTab
        │
        ├─► pushToRing(tab)         (cap 10, en memoria)
        ├─► construye Tombstone con closedVersion > membershipVersion
        └─► dispatch CLOSE { id, tombstone }

reducer CLOSE:
        ├─ target.pinned? → return state  (las fijadas no se cierran)
        ├─ filtra la pestaña
        ├─ selecciona nuevo activeTabId via pickNeighbor (derecha, luego izquierda)
        ├─ empuja tombstone (cap 50, evicta por closedAt)
        └─ tickLamport
```

`closeAppTabs(appName)` repite `closeTab` para todas las no fijadas de la app,
sincrónicamente, sobre el snapshot de `state.tabs`. `pickCloseFallbackHref`
decide a dónde navegar cuando el cierre deja la URL huérfana: la primera pestaña
superviviente en orden del bar, o `/dashboard`.

### 6. Reabrir la última cerrada

Atajo: `Ctrl/Cmd + Shift + T`. Definido en
`src/custom/components/tabs/ReopenShortcut.tsx`. Ignora la tecla si el foco está
en `INPUT`, `TEXTAREA`, `SELECT` o `contentEditable`. **Montado en producción**
dentro de `TabsIntegration.tsx:84-85` (ver sección 7); el listener de
`keydown` está activo globalmente y el atajo reabre la última cerrada desde el
`reopenRing` (en memoria, cap 10).


```
ReopenShortcut (keydown)
        │
        └─► reopenLastClosed() ──► dispatchers.reopenLastClosed
                │
                ├─► popFromRing()                  (cap 10)
                ├─► dispatch OPEN con la pestaña original
                │     (membershipVersion fresca, pinned: false)
                │
                └─► OPEN reutiliza por sameRoute si la ruta ya estaba abierta
```

El ring vive en memoria del módulo, no se persiste a `localStorage` ni se publica por broadcast. Al hacer logout se vacía (`useLogoutCleanup → clear → clearRing`).

### 7. Logout / limpieza de sesión

Dos gatillos limpian el workspace:

| Gatillo          | Origen                                                                 | Acción                                                                            |
| ---------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Logout explícito | `useLogout` (botón avatar en `AppShell`)                               | `tabs.clear()` → `clearRing()` + `clearPersisted(storageKey)` + `dispatch CLEAR`. |
| 401 en `/api/*`  | `installJwt401Interceptor` (`src/core/tabs/hooks/useLogoutCleanup.ts`) | Mismo `tabs.clear()`. Se instala una vez en `AppShell` con `useEffect`.           |

`AppShell` monta el interceptor al renderizar y lo desmonta al salir, restaurando el `fetch` original.

---

## Valores de configuración verificados

Copiados literal de `src/custom/tabs-config.ts`:

```ts
export const TABS_CONFIG: TabsConfig = {
  pinnedSeed: [dashboardPinned],
  cap: { max: 25, exemptPinned: true },
  recentLimit: 5,
  overflowTriggerTabs: 7,
  storageKey: "vantegrate:tabs:v1",
  broadcastChannel: "vantegrate:tabs:v1",
  catalog: (profile) => ({ apps: resolveCoreNavigation(profile) }),
  routeFixed: [dashboardPinned],
};
```

Cualquier cambio a estos valores debe pasar por `src/custom/tabs-config.ts`. No hay lectura desde variables de entorno ni desde la base de datos.

---

## Límites y caveats actuales

- **Sin backend de navegación**: la lista de apps y tabs está hardcodeada en `src/core/navigation/sellium.ts`. El parámetro `profile` de `catalog` se ignora. Ver [roadmap/postgres-navigation.md](../roadmap/postgres-navigation.md).
- **Persistencia local por usuario y navegador**: `localStorage` no se replica
  entre navegadores ni dispositivos. Cerrar sesión o limpiar datos del navegador
  borra el workspace.
- **Sincronización solo intra-navegador**: el `BroadcastChannel` no cruza
  ventanas de navegadores distintos ni dispositivos. La pestaña huérfana en otro
  dispositivo no se entera.
- **Ring de reapertura en memoria**: las pestañas cerradas se pueden reabrir
  solo dentro de la misma sesión de la pestaña actual (cap 10). No se persiste.
- **Atajos y modal de tope montados**:
  `src/custom/components/tabs/CapFullModalMount.tsx` y
  `src/custom/components/tabs/ReopenShortcut.tsx` están implementados y
  cubiertos por tests, y **se montan en el árbol de producción** dentro de
  `TabsIntegration` (líneas 84-85 de `src/custom/components/TabsIntegration.tsx`).
  Ver [`core-vs-custom.md`](./core-vs-custom.md#cómo-se-monta-todo-en-producción).
  Cuando una apertura choca contra el tope, el reducer setea `state.capModalPending`
  y el modal lo muestra; el atajo `Ctrl/Cmd + Shift + T` escucha `keydown` globalmente.
- **Tope de 25 pestañas no fijadas**: configurable, pero hoy es el único tope.
  Si `exemptPinned` es `true` y todas son fijadas, `writePersisted` devuelve `{
ok: false }` ante `QuotaExceededError`.
- **`pinned-dashboard` no se cierra**: el botón × del `WorkspaceTabBar` se
  deshabilita para la pestaña Dashboard (ver `closeable: !t.pinned` y la guarda
  explícita en `WorkspaceTabPill`).
- **`UsersPage` no está registrada**: `coreRegistry` solo expone `DashboardPage`
  y `AccountsPage`. Una búsqueda dinámica con `COMPONENT_KEY='UsersPage'` cae en
  `TabPlaceholder`. El archivo `src/core/pages/UsersPage.tsx` existe en disco
  como fuente para un PR futuro (`admin-users-rewire-to-backend`).
- **Dashboard siempre es `/dashboard`**: `buildTabHref` mapea
  `tabSlug='dashboard'` a la ruta fija, ignorando `appName`. Sin esto, la ruta
  dinámica `/[appName]/[tabKey]` recibiría la solicitud y devolvería 404.
- **Reapertura + reuso**: si reabrís una pestaña cuya ruta ya está abierta, el
  `OPEN` del reducer colapsa por `sameRoute` y hace _touch + activate_ sobre la
  existente.
