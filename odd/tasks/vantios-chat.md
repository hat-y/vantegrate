# VantiOS · Chat con IA en VantegrateOS

Asistente VantiOS dentro de VantegrateOS (Web, después Tauri), con streaming real, tools filtradas por permisos, confirmación humana, cupo por tenant, configuración en Setup e instrucciones por cliente en capas.
Fuente: `~/Downloads/vantegrateos-brand-kit/vantios_plan_arquitectura_y_costos.md`. Diseño aprobado: `design/vantios-chat/` (01–06). Rama `feat/vantios-phase-1`, sobre el backend sin commitear de Cursor.

## Specs

- **S1 · Ícono del chat.** "En descargas en el vantegrateos brand kit esta el VdeLogo.gif que es el que tiene que estar como en el chat." El FAB, el avatar del panel y el de cada respuesta usan VdeLogo (`design/vantios-chat/01`), no el astrolabio `public/vantios/icon-light.svg`.
- **S2 · Favicon e íconos de apps.** "dentro del vantegrate icon pack esta el favicon que vamos a utilizar tanto para el favicon como tal y tambien como icono de aplicaciones desktop y mobile si hace falta." Fuente: `vantegrate-icon-pack/navy/` (favicon.svg, favicon.ico, apple-touch-icon.png, icon-192/512.png, tauri-app-icon-1024.png).
- **S3 · Animaciones.** "le falta como animaciones al abrir y demas." Panel acoplado que entra deslizando en Desktop, bottom sheet que sube en Mobile, bienvenida escalonada, FAB que levita con halo, pasos de tools spinner → check con micro-pop, `prefers-reduced-motion` respetado (artboards 01, 02, 04, 05).
- **S4 · Fluido y con permisos.** "esto debe funcionar fluido, debe poder manejarse tambien con permisos porque esto lo van a utilizar los usuarios". Streaming SSE real de punta a punta (BFF sin buffer), primer token p50 < 800 ms; el modelo solo ve las tools que el usuario puede usar; FLS antes de inyectar datos; permisos nuevos `tool.vantios:use`, adjuntos, voz y ver consumo.
- **S5 · Configuración.** "debemos de plantear tambien en un apartado de configuracion alguna configuracion que se pueda realizar en esta VantiOS". Setup > VantiOS (`setup:manage`) según artboard 03: General, Modelos y consumo, Herramientas y permisos, Conocimiento, Privacidad y retención; preferencias del usuario en el panel (artboard 01/04).
- **S6 · Contexto por cliente.** "estaria bueno tener un contexto para cada cliente pero eso realmente no se como seria." Arquitectura aprobada ("Okey si me gusta"): prompt en capas armado en Rust — 1 Núcleo (código, bloqueado, versionado) · 2 Perfil del cliente (tabla versionada `ai_tenant_profiles`, borrador/publicado, semilla `tenants/<slug>/vantios/perfil.md`) · 3 Base por app + agregado del cliente · 4 Contexto del momento · 5 Datos de tools/KB delimitados como no confiables. Las instrucciones nunca dan permisos. Revisión al publicar y "Probar borrador" respondiendo como un usuario (artboard 06). Reemplaza `tenant_settings.oficio_*`.
- **S7 · Ver las tools.** "como responderia y como se veria cuando busca tools o busca algo". Cada tool emite `TOOL_CALL_START`/`TOOL_CALL_RESULT` con etiqueta legible, resultado y duración; la respuesta terminada resume "Usó N herramientas · X s" desplegable, con fuentes (artboard 04).
- **S8 · Arquitectura.** "SIempre hay que buscar la mejor arquitectura y demas". Contratos en `vantegrate-core-types` (typeshare), errores RFC 9457, UUIDv7, dinero en centavos/NUMERIC, RLS en toda tabla nueva, proveedor LLM detrás de un trait.
- **S9 · Decisiones.** Mantener el backend de Cursor y rehacer el frontend; "OpenRouter ahora, con interfaz para cambiar" (Gemini después); fase 1 = "Chat real: UI, streaming y LLM de lectura", "Configuración en Setup", "Favicon e íconos de apps", "Confirmación humana y cuotas". Fuera de esta fase: adjuntos/OCR, voz, base de conocimiento RAG, Batch API (los botones de adjuntar y micrófono no se muestran hasta su fase).

## Tasks

| ID | Specs | Tarea | Ruta | Commit |
|---|---|---|---|---|
| T1 | S1, S2 | Assets de marca: favicon/app icons del pack navy en `apps/web/src/app`, manifest PWA, VdeLogo optimizado (WebP animado) en `public/vantios/` | inline | — |
| T2 | S8, S4 | Contratos VantiOS en `vantegrate-core-types` (hilos, mensajes, eventos SSE, acciones pendientes, settings, perfil) + typeshare; errores RFC 9457 | inline | — |
| T3 | S5, S6, S4, S8 | Migración: `ai_tenant_profiles` versionada, `ai_tenant_settings`, `ai_pending_actions`, `ai_usage_ledger` (UUIDv7, RLS); quitar `oficio_*`; tests RLS. Risk: item 1, 2 | inline | — |
| T4 | S9, S6, S8 | Trait `LlmProvider` + OpenRouter con streaming y tool calling; compositor de capas del prompt | worker | — |
| T5 | S4, S7 | Turno real: SSE streaming en Axum, loop de tools filtradas por permisos + FLS, replay `Last-Event-ID`, cancelación, ledger y cupo | worker | — |
| T6 | S4, S7 | Confirmación humana: `ACTION_CONFIRM_REQUIRED`, confirmar/rechazar, auditoría. Risk: item 2 | inline | — |
| T7 | S4 | Permisos `tool.vantios:use`, adjuntos, voz, consumo: seed, gating en `/me` y navegación, fixtures de tests. Risk: item 2 | inline | — |
| T8 | S5, S6 | API de Setup: settings, perfil borrador/publicar/versiones/diff/volver, revisión al publicar, "probar como" | worker | — |
| T9 | S1, S3, S4, S7 | BFF streaming + chat Desktop (artboards 01/04): FAB, panel, streaming, pasos, confirmación, historial, preferencias | worker | — |
| T10 | S3, S4 | Mobile: pestaña VantiOS + bottom sheet (02/05), `visualViewport` | worker | — |
| T11 | S5, S6 | UI Setup VantiOS (03) e Instrucciones por cliente (06) | worker | — |
| T12 | S4, S8 | Verificación final: gates de AGENTS.md, suite de contratos completa, revisión independiente de los items de riesgo | verify | — |

## Log

- **L1** (pedido original): "Bueno estabamos trabajando en un plan para poder implementar el chat con IA dentro del Vantegrate. Este plan lo estaba haciendo con cursor pero realmente siento que le falta alguans cosas y ademas tambien me agrego mal el icono, le falta como animaciones al abrir y demas. En descargas en el vantegrateos brand kit esta el VdeLogo.gif que es el que tiene que estar como en el chat. Y dentro del vantegrate icon pack esta el favicon que vamos a utilizar tanto para el favicon como tal y tambien como icono de aplicaciones desktop y mobile si hace falta. Lo importante en esta sesion es poder realizar de buena manera y siguiendo. Si no me equivoco el .md que esta dentro de esa carpeta tambien era el plan que debiamos de leer para poder hacer profesional este chat. Podemos empezar a analizarlo, hay que recordar que esto debe funcionar fluido, debe poder manejarse tambien con permisos porque esto lo van a utilizar los usuarios, y debemos de plantear tambien en un apartado de configuracion alguna configuracion que se pueda realizar en esta VantiOS, que te parece? Podemos iniciar para poder ver el plan??"
- **L2** Decisiones: mantener backend / rehacer frontend; OpenRouter con interfaz; mockups primero; fase 1 = chat real, Setup, íconos, confirmación y cuotas.
- **L3** Pedido: "Me falta el chat abierto tanto en desktop, como mobile. Tambien el hecho de las instrucciones del agente esto como lo vamos a controlar, porque acordate que por cada cliente es distinto digamos su contexto asi que estaria bueno tener un contexto para cada cliente pero eso realmente no se como seria. Me gustaria poder ver las demas opciones que tambien agregaste ahi. Si es posible en el momento que me pongas un ejemplo de como responderia y como se veria cuando busca tools o busca algo, eso estaria bastante bueno verlo tambien. SIempre hay que buscar la mejor arquitectura y demas"
- **L4** Diseño `design/vantios-chat/`: 01 panel desktop, 02 sheet mobile, 03 Setup, 04 estados desktop, 05 estados mobile, 06 instrucciones por cliente. Aprobado: "Okey si me gusta" (incluye arquitectura de capas y `ai_tenant_profiles`).
- **L5** Hallazgos del backend de Cursor: ids con `Uuid::now_v7` (ok); `begin()` fija solo `app.tenant_id`; DTOs armados con `json!` (viola regla 3); sin LLM real (`phase1-reader`); el BFF y el cliente bufferizan el SSE.
