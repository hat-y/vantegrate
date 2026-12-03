# Vantegrate Core (Template Repo)

Este repositorio representa la versión **Core v1** del núcleo de la plataforma **Vantegrate**. Está diseñado como un **template base** del cual se derivará un repositorio independiente por cada cliente. 

Por esta razón, la arquitectura establece una **separación estricta y obligatoria** entre el código del núcleo (`src/core/`) y el código específico del cliente (`src/custom/`).

---

## 1. Concepto del Producto

Vantegrate Core implementa una consola web inspirada en el modelo de navegación y permisos de **Salesforce**:
- **Apps**: Contenedores de alto nivel (ej. "Core", "Administración") que agrupan pestañas.
- **Tabs (Pestañas)**: Entradas de navegación dentro de una aplicación. Cada pestaña renderiza un componente de código real programado en React.
- **Configuración por DB**: La base de datos gobierna qué apps/tabs existen, el orden, los iconos y qué perfiles tienen acceso. Cada tab guarda un `COMPONENT_KEY` (string, ej: `"DashboardPage"`).
- **Registry de Componentes**: Un mapa en código asocia cada `COMPONENT_KEY` con un componente React. Al navegar, el sistema resuelve la clave contra el registry y renderiza dinámicamente la página.

---

## 2. Arquitectura de Carpetas: `core/` vs `custom/`

Para mantener la base de código actualizable a futuro, se aplica la siguiente estructura:

- **`src/core/` [READ-ONLY]**: Código del núcleo base (conexiones, autenticación, layout, páginas genéricas). **Nunca se debe modificar en repositorios de clientes**. Recibe actualizaciones vía `git pull upstream`.
- **`src/custom/` [WRITE]**: Todo el desarrollo propio del cliente vive aquí. El template incluye la carpeta de páginas y el archivo de registry listos para ser extendidos.

### Excepciones documentadas (sellium-product-setup y derivados)

A partir del SDD `sellium-product-setup` (commits `3f209b7+`), este
fork declara excepciones explícitas al read-only de `src/core/`:

- **`src/core/design-system/`** (nuevo): el *design tokens layer* del
  producto Sellium (paleta, tipografía, escala de radios, sombras,
  utilities custom) es configuración base compartible entre forks de
  este cliente y vive en `core/` para que los tokens sean uniformes
  en todas las apps del fork. Los *componentes* específicos (Sidebar,
  ChatThread, etc.) siguen viviendo en `src/custom/` — `core/` solo
  aporta valores y reglas CSS, no componentes.

Cualquier cambio a los archivos dentro de `src/core/design-system/`
debe mergearse upstream para que los demás forks del cliente queden
sincronizados. Si lo único que necesitás es ajustar un detalle
visual, considerá si el cambio es **de tokens** (entonces va en
`core/design-system/`) o **de layout/markup** (entonces va en
`src/custom/`).

#### Documented exception: `src/core/components/comparator/` and `src/core/lib/comparator/` (added: feat(core): promote-comparator)

After the `feat(core): promote-comparator` change, the comparator
surface (UI components, type-safe backend client, lightweight RSC
client) ships as core functionality of the template. Forks do **not**
need to copy any code into `src/custom/`. The shipping model:

- `src/core/components/comparator/` — components are core.
- `src/core/lib/comparator/` — backend client is core.
- `src/core/registry/componentRegistry.ts` declares the route under the
  `COMPONENT_KEY` `ComparatorPage`.
- Per-fork customization goes through `src/custom/lib/nav.ts` (which
  tabs are visible) and the persisted `localStorage` state (model ID
  defaults). No compat shim is needed — there is no `src/custom/
  components/comparator/*` shadow anymore; everything comparator is
  pure core.

Like the design-system exception, changes to these comparator paths
belong in the upstream template. Forks should keep client-specific
navigation and persisted defaults in their custom layer rather than
forking the core comparator implementation.

### ¿Cómo agregar una página propia para un cliente?
1. **Crear el componente**: Cree el archivo React (ej: `MyCustomPage.tsx`) dentro de `src/custom/pages/`.
2. **Registrar el componente**: Edite `src/custom/registry.custom.ts` e inserte la clave de mapeo:
   ```typescript
   import MyCustomPage from './pages/MyCustomPage';
   
   export const customRegistry = {
     MyCustomPage: MyCustomPage,
   };
   ```
3. **Insertar en la Base de Datos**: Inserte un registro en la tabla `TABS` con `COMPONENT_KEY = 'MyCustomPage'` y asócielo al perfil correspondiente en `TAB_PROFILES`.

---

## 3. Configuración de Variables de Entorno

Copie el archivo `.env.example` como `.env` y configure las variables
necesarias:

```bash
cp .env.example .env
```

### Variables en `.env`:
- `JWT_SECRET`: Llave secreta compartida con el backend para verificar tokens JWT de sesión.
- `NODE_ENV`: Ambiente de ejecución (`development` | `production`).
- `BRAVIK_BACK_URL` (o `BACK_URL` / `CHAT_BACKEND_URL`): URL base del backend Fastify/Postgres.
- `INTERNAL_SERVICE_TOKEN` (opcional): Token para comunicación interna entre servicios.

La persistencia de usuarios y la autenticación son responsabilidad exclusiva
del backend. Este frontend verifica la cookie `vantegrate_session` (firmada
con `JWT_SECRET`) y propaga las credenciales al backend vía BFF interno
(`/api/core/[...path]`).

---

## 4. Servidor de Desarrollo

Levanta la consola localmente en modo desarrollo:
```bash
npm run dev
```

La consola estará disponible en [http://localhost:3000](http://localhost:3000).

---

## 5. Control de Accesos y Seguridad

1. **Sesiones Seguras**: Al iniciar sesión con éxito via `POST /api/auth/login`, se emite un token JWT almacenado en una Cookie `httpOnly`, lo que previene accesos maliciosos por JavaScript.
2. **Middleware**: Protege todas las rutas de navegación (`/(app)/*`), forzando redirecciones a `/login` si no se detecta la cookie.
3. **Verificación en el Backend (mTLS & Roles)**: El servidor valida los permisos a nivel de base de datos antes de responder en la API de navegación (`/api/navigation`), y al renderizar el componente en la ruta dinámica (`/[appName]/[tabKey]`).
---

## 6. Sellium tabs — data-plane migration

The Sellium operator tabs (Clientes, Productos, Pedidos) now read/write through the
custom-objects data plane at `/api/objects/{Customer|Product|Order}/records/*`.
Legacy endpoints (`/api/bravik/customers`, `/api/bravik/orders`) are no longer
consumed by these tabs. The BFF proxies live at:

- `/api/objects/[...path]` — record CRUD forwarding
- `/api/admin/custom-objects/[...path]` — admin lifecycle (forward-compatible seam)

Tracked under `openspec/changes/vantegratecore-custom-objects-tabs/`.
