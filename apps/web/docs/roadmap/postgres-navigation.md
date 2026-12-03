# Navegación desde Postgres

> **Estado: Planificado / No implementado.** Ninguna parte de este documento describe código en producción hoy. Solo describe el límite de reemplazo que el código actual ya está preparado para absorber y lo que falta diseñar.

---

## Qué existe hoy

La navegación es un objeto estático en código:

- `SELLIUM_NAV` se exporta desde [`src/core/navigation/sellium.ts`](../../src/core/navigation/sellium.ts) como una constante `NavApp` con cinco `NavTab` (Chat Console, A/B Benchmark, Clientes, Productos, Pedidos).
- [`src/core/navigation/resolveNavigation.ts`](../../src/core/navigation/resolveNavigation.ts) expone `resolveCoreNavigation(profile)` y `findTabInNav(nav, appName, tabKey)`. **Hoy ignora `profile`** y devuelve siempre `[SELLIUM_NAV]`.
- No existe ningún endpoint `/api/navigation`. Las rutas presentes bajo `src/app/api/` cumplen otras responsabilidades y no proveen el catálogo de navegación.

`tasks/todo.md` y partes del `README.md` mencionan tablas (`APPS`, `TABS`, `APP_PROFILES`, `TAB_PROFILES`) y un `GET /api/navigation`. Esos documentos describen una fase previa del proyecto, ya retirada. **El código vivo es lo que está en disco.**

---

## Qué ya está preparado en el código

El código actual deja tres puntos de extensión explícitos. Cuando la navegación pase a leerse de un backend, el cambio se concentra en estos archivos sin tocar el resto del mecanismo.

### 1. El parámetro `profile`

```ts
// src/core/navigation/types.ts
export type NavProfile = 'admin' | 'agent' | 'user';
```

`NavProfile` ya está en la firma de `resolveCoreNavigation`, de `catalog` (en `TabsConfig`) y del flujo de auth. Solo falta conectarlo a datos reales.

### 2. El seam `catalog` en `TabsConfig`

```ts
// src/core/tabs/types.ts
catalog(profile: NavProfile): { apps: NavApp[] };
```

Este campo es la única puerta entre el workspace y el grafo de navegación. Reemplazar la función por una implementación que llame a un endpoint no rompe el `TabsProvider`, los dispatchers ni el bar.

### 3. El comentario en `types.ts`

> *"When the nav becomes DB-driven, this file stays unchanged; only `resolveNavigation.ts` swaps the static data for a fetch."*

Es decir: el contrato `NavApp`/`NavTab` y `getTabSlug` se mantienen. Cambia el origen de los datos, no la forma.

---

## Lo que falta diseñar

Nada de esto está decidido. Cualquier plan debe partir de cero o validar contra el backend real cuando exista.

### Backend

- **Origen de datos**: PostgreSQL es el backend planificado para la navegación, pero todavía no está integrado. La forma de persistir y consultar `NavApp`/`NavTab` deberá definirse cuando se diseñe ese backend.
- **Esquema de tablas**: no existe. Las tablas `APPS`, `TABS`, `APP_PROFILES`, `TAB_PROFILES` mencionadas en documentos viejos no están implementadas en este repositorio y no deberían darse por ciertas.
- **Endpoint**: no existe. Hace falta diseñar ruta, método, autenticación y versionado.
- **Capa de acceso**: el repositorio no incluye un ORM ni usa `Drizzle`. `src/core/lib/comparator/backend.ts` y `src/custom/types/back.ts` solo mencionan tipos inferidos por Drizzle en comentarios que remiten a un backend externo; no existe una dependencia, generación local de tipos ni uso en tiempo de ejecución. La elección de la capa de acceso, las migraciones y la conexión forma parte del trabajo pendiente.
- **Frecuencia de refresco**: el launcher y el bar consumen `catalog` en `useMemo` con `[]` como dependencias. Hoy nunca se vuelve a llamar. Decidir cuándo invalidar (login, cambio de perfil, *poll*, *push*) es parte del diseño.
- **Cacheo**: el `WorkspaceTabBar` mantiene el grafo recibido en su cierre. Si el backend cambia la lista mientras hay pestañas abiertas, hay que decidir cómo migrar el workspace (cerrar huérfanas, mantenerlas, mostrar *placeholder*).

### Frontend

- **Filtro por perfil**: hoy `resolveCoreNavigation` recibe el perfil y lo descarta. Cuando exista el endpoint, hay que pasarlo desde el JWT decodificado (`decoded.profile` ya está disponible en `src/app/(app)/[appName]/[tabKey]/page.tsx` y en `TabsAutoTrack`).
- **Manejo de error**: hoy si el grafo está vacío, el launcher muestra solo "Sellium" con cero tabs. Diseñar el comportamiento ante *timeout*, *404* y *403*.
- **Tests**: hoy `core/navigation` no tiene cobertura de la función `resolveCoreNavigation`. Cuando cambie, agregar tests con dobles de *fetch*.

---

## Lo que no debería cambiar

Para que el reemplazo sea barato, **no** hay que tocar:

- Las firmas públicas en `src/core/navigation/index.ts`.
- El tipo `TabsConfig` ni su instancia en `src/custom/tabs-config.ts` (solo cambia el cuerpo de `catalog`).
- Los componentes del workspace (`WorkspaceTabBar`, `AppLauncherGeneric`, `CapFullModal`).
- Los registros de componentes (`src/core/registry/componentRegistry.ts`, `src/custom/registry.custom.ts`): una pestaña del backend debe mapear a un `COMPONENT_KEY` que ya exista en el *registry* mergeado, o caer en `TabPlaceholder`.

---

## Límite de este documento

- **No** afirma que Postgres esté integrado ni que se integrará en una fecha concreta.
- **No** describe rutas, tablas ni migraciones que no estén en código.
- **No** reemplaza al diseño del backend cuando exista. Cuando ese diseño aparezca, este documento se actualiza o se reemplaza por uno que apunte al endpoint real.
