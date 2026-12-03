# Registro de navegación

> **Estado: Actual**. El catálogo de navegación de **Vantegrate OS** es
> estático. El parámetro de perfil existe en las firmas, pero
> `resolveCoreNavigation` todavía no filtra por perfil.

El registro conecta tres decisiones: qué tabs existen, qué URL abre cada tab y qué componente corresponde a su `COMPONENT_KEY`.

## Grafo estático actual

[`SELLIUM_NAV`](../../src/core/navigation/sellium.ts) es hoy la única `NavApp`. Contiene cinco tabs:

| Orden | Label         | `COMPONENT_KEY`          | `SLUG`         | Ruta canónica           |
| ----: | ------------- | ------------------------ | -------------- | ----------------------- |
|     1 | Chat Console  | `SelliumChatConsolePage` | `chat-console` | `/sellium/chat-console` |
|     2 | A/B Benchmark | `ComparatorPage`         | `comparator`   | `/sellium/comparator`   |
|     3 | Clientes      | `CustomerPage`           | `customers`    | `/customers`            |
|     4 | Productos     | `ProductPage`            | `products`     | `/products`             |
|     5 | Pedidos       | `OrderPage`              | `orders`       | `/orders`               |

Los IDs, labels y órdenes son datos estáticos en código; no proceden de una base de datos.

## Contratos del grafo

[`src/core/navigation/types.ts`](../../src/core/navigation/types.ts) define:

| Tipo         | Campos principales                                             | Propósito                                                 |
| ------------ | -------------------------------------------------------------- | --------------------------------------------------------- |
| `NavApp`     | `ID`, `NAME`, `LABEL`, `ICON`, `SORT_ORDER`, `tabs`            | Agrupa superficies navegables bajo una aplicación.        |
| `NavTab`     | `ID`, `APP_ID`, `LABEL`, `COMPONENT_KEY`, `SORT_ORDER`, `SLUG` | Describe identidad, presentación, ruta y clave de render. |
| `NavProfile` | `'admin' \| 'agent' \| 'user'`                                 | Firma preparada para políticas por perfil.                |

[`resolveCoreNavigation(profile)`](../../src/core/navigation/resolveNavigation.ts)
devuelve siempre `[SELLIUM_NAV]`; su argumento se ignora intencionalmente hoy.
`findTabInNav(nav, appName, tabKey)` busca primero `NavApp.NAME` y después
`NavTab.SLUG`, sin distinguir mayúsculas, y devuelve `{ hasAccess: false }` si
no encuentra cualquiera de los dos.

En este contexto, `hasAccess` significa “el app y el slug existen en el grafo
recibido”; **no demuestra que haya filtrado por perfil**.

## Registry de componentes

El grafo no importa componentes React. Los vincula por clave:

```text
coreRegistry
  + customRegistry     (custom sobrescribe claves iguales)
  = mergedRegistry
       -> getRegisteredComponent(COMPONENT_KEY)
            -> componente o null
```

[`coreRegistry`](../../src/core/registry/componentRegistry.ts) registra páginas
genéricas. [`customRegistry`](../../src/custom/registry.custom.ts) agrega las
superficies específicas de Sellium. La fusión usa `{ ...coreRegistry,
...customRegistry }`, por lo que una clave de `customRegistry` prevalece sobre
la misma clave de `coreRegistry`.

Si `getRegisteredComponent(key)` no encuentra la clave, devuelve `null`. La ruta
dinámica responde con
[`TabPlaceholder`](../../src/custom/components/TabPlaceholder.tsx), no con un
componente inventado ni con una consulta remota.

## Flujo de `COMPONENT_KEY`

```text
SELLIUM_NAV.tabs[]
  -> tab.COMPONENT_KEY
  -> findTabInNav(appName, tabKey)
  -> getRegisteredComponent(tab.COMPONENT_KEY)
  -> mergedRegistry[key]
       -> componente registrado
       -> null -> TabPlaceholder
```

Las rutas concretas y dinámicas pueden compartir la misma clave, pero no tienen
la misma composición:

- **Concretas:** un `page.tsx` literal controla la composición y puede envolver
  datos de servidor, Suspense y un cuerpo interactivo.
- **Dinámica:**
  [`[appName]/[tabKey]/page.tsx`](<../../src/app/(app)/%5BappName%5D/%5BtabKey%5D/page.tsx>)
  verifica sesión, consulta el grafo y resuelve el registry en tiempo de render.

La existencia de una ruta concreta no elimina el valor del registry: el launcher
y el tracking siguen usando los metadatos del mismo `NavTab`.

## Construcción de URL

[`buildTabHref`](../../src/core/tabs/VantegrateCatalogAdapter.tsx) es la función canónica para tabs ordinarios:

```text
SLUG en ROOT_LEVEL_SLUGS -> /<slug>
otro SLUG                  -> /<appName>/<slug>
```

`ROOT_LEVEL_SLUGS` contiene `customers`, `products` y `orders`. Chat Console y
Comparator conservan el prefijo `/sellium/`.

Dashboard es una excepción fija: `DASHBOARD_HREF` vale `/dashboard`. La tab
fijada guarda `appName='core'` y `tabSlug='dashboard'`, por lo que no debe
construirse como `/core/dashboard`.

El launcher llama a `openTabOrFocus` y después a `router.push(hrefFor(app,
tab))`. `AppShell` reutiliza `buildTabHref` al calcular el tab activo, evitando
que la URL navegada y el highlight diverjan.

## Seguimiento automático de rutas

[`TabsAutoTrack`](../../src/custom/components/TabsIntegration.tsx) escucha `usePathname()`:

1. omite `/` y `/dashboard`;
2. separa el primer segmento como `appName` y el segundo como `tabKey`;
3. consulta `resolveCoreNavigation('admin')` y `findTabInNav`;
4. si encuentra el tab, encola `openTabOrFocus` con `COMPONENT_KEY`, label y slug;
5. evita reprocesar el mismo pathname con una ref.

La microtarea permite que la hidratación/semilla de `TabsProvider` termine antes
de registrar la ruta. El valor `'admin'` está fijado en este tracker, pero
actualmente no amplía acceso porque el resolver ignora perfiles.

## Perfil y acceso: realidad actual

Hay dos mecanismos que no deben confundirse:

| Mecanismo                               | Estado actual                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Firma `NavProfile` en catálogo/resolver | Existe, pero el resolver estático no la usa para filtrar. Todos reciben el mismo `SELLIUM_NAV`.                    |
| Guardas de rutas sensibles              | Se aplican por separado. Por ejemplo, `admin/users/page.tsx` verifica en servidor que el JWT tenga perfil `admin`. |

Por lo tanto, ocultar una entrada en el launcher no sería hoy una defensa de
autorización, y agregar un perfil a la firma no protege una ruta. La ruta o el
handler sensible debe imponer su propia guarda.

## Límites y evolución

- No existe `/api/navigation`.
- PostgreSQL está seleccionado como dirección planificada, pero no está integrado.
- No hay esquema, tablas, migraciones, cliente de base de datos ni contrato ORM de navegación en este repositorio.
- El refresco, caché, errores y reconciliación de tabs huérfanas aún requieren diseño.

Véase [Navegación desde Postgres](../roadmap/postgres-navigation.md) para la
frontera planificada, sin confundirla con el estado actual. Para persistencia y
sincronización del workspace, véase [Tabs](./tabs.md).
