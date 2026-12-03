# Documentación técnica del frontend

Documentación viva del frontend de **Vantegrate OS**. Describe cómo está
organizado el código hoy, qué archivos son mecanismo genérico y cuáles son
política de producto, y qué partes del roadmap todavía no están implementadas.

> **Convención de estado** Esta documentación etiqueta explícitamente cada
> bloque como **Actual** (lo que el código hace hoy) o **Planificado** (lo que
> el código aún no hace, pero los tipos y comentarios dejan preparado). No se
> mezclan.

---

## Para qué sirve

El frontend implementa una consola estilo Salesforce: el usuario abre
aplicaciones, cada una expone pestañas, las pestañas abiertas sobreviven a
recargas y se sincronizan entre pestañas del navegador. La arquitectura separa
**mecanismo genérico** (qué es una pestaña, cómo se persiste, cómo se
sincroniza) de **política de producto** (qué apps existen, qué textos se
muestran, qué atajos se montan).

---

## Ruta de lectura recomendada

1. [Arquitectura del frontend](./architecture/frontend-architecture.md) — mapa de capas, fronteras server/client, sesión y BFF.
2. [Registro de navegación](./architecture/navigation-registry.md) — grafo estático, URLs y resolución de `COMPONENT_KEY`.
3. [Sistema de diseño](./architecture/design-system.md) — Tailwind v4 CSS-first, tokens y primitivas.
4. [Tabs](./architecture/tabs.md) — estado, persistencia y sincronización del workspace.
5. [Core vs custom](./architecture/core-vs-custom.md) — criterio para ubicar cambios.
6. [Navegación desde Postgres](./roadmap/postgres-navigation.md) — **Planificado, no implementado**.

| Si necesitás…                                                        | Andá a                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Entender las capas, el montaje y la sesión                           | [architecture/frontend-architecture.md](./architecture/frontend-architecture.md) |
| Seguir el grafo, las URLs y el registry                              | [architecture/navigation-registry.md](./architecture/navigation-registry.md) |
| Extender tokens y componentes visuales                               | [architecture/design-system.md](./architecture/design-system.md)             |
| Entender el modelo de pestañas de punta a punta                      | [architecture/tabs.md](./architecture/tabs.md)                               |
| Saber dónde poner código nuevo (core vs custom)                      | [architecture/core-vs-custom.md](./architecture/core-vs-custom.md)           |
| Entender por qué la navegación no viene de una base de datos todavía | [roadmap/postgres-navigation.md](./roadmap/postgres-navigation.md)           |

---

## Capítulos

### Arquitectura

- **[frontend-architecture.md](./architecture/frontend-architecture.md)** — mapa de capas, árbol de montaje verificado, fronteras server/client, sesión y Route Handlers/BFF.
- **[navigation-registry.md](./architecture/navigation-registry.md)** — grafo estático de Sellium, tipos, registry de componentes, URLs y realidad del acceso por perfil.
- **[design-system.md](./architecture/design-system.md)** — arquitectura Tailwind v4 CSS-first, tokens, tipografía, primitivas y reglas de extensión.
- **[tabs.md](./architecture/tabs.md)** — capítulo principal del workspace. Cubre el modelo mental, las responsabilidades por archivo, los flujos de _open / render / persist / sync / close / reopen / logout_, los nombres de claves verificados y las limitaciones conocidas.
- **[core-vs-custom.md](./architecture/core-vs-custom.md)** — la frontera entre `src/core/` (mecanismo) y `src/custom/` (política), con la costura `TabsConfig`, la dirección de dependencia y una lista de cotejo para decidir dónde va el código nuevo.

### Roadmap

- **[postgres-navigation.md](./roadmap/postgres-navigation.md)** —
  **Planificado, no implementado**. Resume qué delega hoy el código a un backend
  de navegación (Postgres u otro), qué permanece indefinido, y qué archivo es el
  punto de extensión cuando se implemente.

---

## Convenciones que usan estos documentos

- **Actual** vs **Planificado** se etiqueta en cada sección. Si no aparece la etiqueta, asumí **Actual**.
- Los nombres de archivo y de función se citan tal como existen en el
  repositorio. Si un archivo no está donde dice el documento, el documento está
  desactualizado: abrir un PR para corregirlo.
- Los flujos se dibujan en ASCII plano. No se introduce dependencia de Mermaid
  ni de ningún renderizador.
- Los enlaces a archivos son relativos a la raíz del repositorio.
