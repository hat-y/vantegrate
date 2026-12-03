# Arquitectura del frontend

> **Estado: Actual**. Este capítulo describe las fronteras y flujos verificados
> en el código vivo de **Vantegrate OS**. No presupone que todos los archivos de
> una carpeta compartan el mismo modo de ejecución.

La aplicación usa Next.js App Router. `src/app/` compone rutas y fronteras de
ejecución; `src/core/` aporta mecanismos reutilizables; `src/custom/` aporta
composición y política específica del producto.

## Modelo mental

| Área                                           | Responsabilidad actual                                                                          | Frontera relevante                                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [`src/app/`](../../src/app/)                   | Árbol de rutas, layout raíz, CSS global y Route Handlers.                                       | Puede contener Server Components, Client Components y handlers; la carpeta no determina por sí sola el modo.   |
| [`src/app/(app)/`](../../src/app/%28app%29/)   | Shell autenticado y páginas de la aplicación. El grupo `(app)` organiza sin aparecer en la URL. | `layout.tsx` es servidor; `AppShell.tsx` declara `'use client'`; cada página debe verificarse individualmente. |
| [`src/app/api/`](../../src/app/api/)           | Frontera BFF/Route Handler para autenticación y acceso controlado a servicios externos.         | Se ejecuta en servidor y evita exponer directamente al navegador credenciales o detalles del upstream.         |
| [`src/core/`](../../src/core/)                 | Autenticación compartida, navegación, registry, tabs, utilidades y componentes reutilizables.   | `core` es una capa técnica, no el nombre del producto. Contiene módulos de servidor, cliente y código puro.    |
| [`src/custom/`](../../src/custom/)             | Política y composición de Sellium: páginas, adapters, configuración e integración visual.       | También mezcla componentes de servidor y cliente según cada archivo.                                           |
| [`src/middleware.ts`](../../src/middleware.ts) | Redirecciones tempranas y control por presencia de cookie.                                      | No reemplaza la verificación criptográfica del layout o de los handlers.                                       |

## Montaje de producción verificado

La pila persistente del área autenticada es:

```text
src/app/(app)/layout.tsx                 [servidor]
  -> TabsIntegration                    [cliente]
       -> TabsProvider                  [cliente]
            -> TabsAutoTrack            [cliente, no renderiza UI]
            -> AppShell                 [cliente]
                 -> header principal + AppLauncher
                 -> header de workspace + WorkspaceTabBar
                 -> main + page children
```

[`layout.tsx`](../../src/app/%28app%29/layout.tsx) lee y verifica la cookie
antes de montar
[`TabsIntegration`](../../src/custom/components/TabsIntegration.tsx). Esta
integración mantiene [`TabsProvider`](../../src/core/tabs/TabsProvider.tsx) por
encima de [`AppShell`](../../src/app/%28app%29/AppShell.tsx), por lo que el
estado del workspace sobrevive a navegaciones internas del grupo `(app)`..

`CapFullModalMount` y `ReopenShortcut` existen y tienen pruebas, pero **no están
montados en este árbol de producción**. Su comportamiento permanece dormido;
véase [Tabs](./tabs.md#límites-y-caveats-actuales).

## Fronteras server/client

La directiva y las APIs usadas por cada archivo son la evidencia, no su ubicación:

- [`src/app/(app)/layout.tsx`](../../src/app/%28app%29/layout.tsx) es un Server
  Component asíncrono: usa `cookies()`, verifica el JWT y puede redirigir.
- [`src/custom/components/TabsIntegration.tsx`](../../src/custom/components/TabsIntegration.tsx)
  y [`src/app/(app)/AppShell.tsx`](../../src/app/%28app%29/AppShell.tsx)
  declaran `'use client'`: usan contexto, efectos, pathname y router.
- Las páginas concretas pueden obtener datos en servidor y delegar UI
  interactiva a componentes cliente.
- La ruta dinámica
  [`[appName]/[tabKey]/page.tsx`](../../src/app/%28app%29/%5BappName%5D/%5BtabKey%5D/page.tsx)
  resuelve sesión, navegación y registry en servidor, pero el componente
  registrado puede tener su propia frontera.
- `src/core/` y `src/custom/` no son sinónimos de servidor o cliente. Por
  ejemplo, `session-cookie.ts` es solo servidor, mientras `useLogout.ts` es
  cliente.

## Autenticación y sesión

```text
request
  -> middleware: presencia de cookie + redirecciones de URL
  -> (app)/layout: verifyToken(cookie)
       -> válida: monta TabsIntegration/AppShell
       -> ausente: redirect /login
       -> inválida: redirect /api/auth/logout para borrar cookie
```

Las defensas se reparten por propósito:

1. [`middleware.ts`](../../src/middleware.ts) hace control temprano por
   **presencia** de `vantegrate_session`, migra URLs heredadas y redirige `/` y
   `/login` según el estado básico. Algunas rutas se mantienen públicas de forma
   explícita; no debe interpretarse como verificación completa.
2. El layout de `(app)` valida la firma con `verifyToken`. Una cookie inválida
   pasa por el handler de logout porque un Server Component no puede limpiar esa
   cookie en la respuesta.
3. Rutas sensibles aplican guardas adicionales.
   [`admin/users/page.tsx`](../../src/app/%28app%29/admin/users/page.tsx) vuelve
   a verificar sesión y exige `profile === 'admin'`. Este control es
   independiente del catálogo de navegación.
4. En cliente, `AppShell` instala `installJwt401Interceptor`: un `401` de una
   URL `/api/` limpia el workspace local.
5. El logout explícito usa [`useLogout`](../../src/core/auth/useLogout.ts):
   limpia tabs, hace `POST /api/auth/logout` y termina con navegación completa a
   `/login`.

> **Caveat actual:** el redirect no-admin de `admin/users/page.tsx` apunta a
> `/core/dashboard`, aunque la ruta canónica del Dashboard es `/dashboard`. Se
> documenta como comportamiento vivo, no como recomendación.

## Route Handlers como BFF

Los handlers de `src/app/api/` cumplen responsabilidades de borde:

- autenticar login/logout y emitir o limpiar la cookie HTTP-only;
- verificar la sesión antes de reenviar solicitudes protegidas;
- transformar la cookie en `Authorization: Bearer` hacia el upstream;
- limitar métodos o paths cuando el proxy lo exige;
- conservar estados útiles del upstream, desactivar caché y convertir
  timeouts/errores de red en respuestas controladas.

Hay handlers dedicados y proxies catch-all verificados, por ejemplo
[`api/core/[...path]/route.ts`](../../src/app/api/core/%5B...path%5D/route.ts) y
[`api/comparator/[...path]/route.ts`](../../src/app/api/comparator/%5B...path%5D/route.ts).
Esta documentación no convierte esos ejemplos en un contrato general ni enumera
endpoints internos del backend.

## Composición concreta y dinámica

| Camino        | Uso                                                                      | Resolución                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ruta concreta | Existe un `page.tsx` literal, como `/customers` o `/sellium/comparator`. | La página controla obtención de datos, Suspense y composición de su UI.                                                                                     |
| Ruta dinámica | Coincide `/<appName>/<tabKey>` sin una ruta literal más específica.      | Verifica sesión, busca el tab con `findTabInNav`, resuelve su `COMPONENT_KEY` en `mergedRegistry` y usa `TabPlaceholder` si falta acceso, tab o componente. |

Flujo compacto de una apertura desde el launcher:

```text
click tab
  -> VantegrateCatalogAdapter abre/foca estado y calcula href
  -> router.push(href)
  -> App Router elige page concreta o dinámica
  -> page renderiza contenido
  -> TabsAutoTrack observa pathname y deduplica/foca el tab
  -> AppShell marca el href activo en WorkspaceTabBar
```

El detalle del grafo y las URLs está en [Registro de navegación](./navigation-registry.md).

## Límite de entorno

Las variables de entorno se leen en código de servidor. `BACK_URL` es la base
canónica del backend; algunos caminos conservan `BRAVIK_BACK_URL` como alias
heredado y existe fallback local. La convención es una URL base de host: el
código agrega `/api/...`.
[`resolveBackBaseUrl`](../../src/core/lib/backBaseUrl.ts) normaliza slash final
y un `/api` final accidental en los consumidores que lo usan.

También son configuración de servidor `NODE_ENV`, que decide el flag `secure` de
la cookie, y `SESSION_TTL_SECONDS`, con una hora como valor por defecto válido.

### Caveats actuales

- La navegación es estática y no se filtra por perfil en `resolveCoreNavigation`.
- PostgreSQL está planificado, pero no hay integración, endpoint de navegación,
  esquema, migraciones ni contrato ORM.
- No todos los consumidores de la URL del backend comparten todavía un único
  helper; hay compatibilidad heredada que debe tratarse con cuidado.
- El middleware permite bypasses explícitos de desarrollo/migración para algunas
  rutas; la autorización real debe mantenerse en layouts, páginas y handlers.
- Los componentes dormidos del sistema de tabs no deben documentarse como UI
  disponible en producción.
- El metadata raíz y la pantalla de login todavía conservan etiquetas visibles
  con una nomenclatura de producto anterior. La denominación vigente para
  documentación y evolución del producto es **Vantegrate OS**; al modificar esas
  superficies debe completarse el renombrado en el código.

## Siguiente lectura

- [Registro de navegación](./navigation-registry.md)
- [Sistema de diseño](./design-system.md)
- [Tabs](./tabs.md)
