# Trazzo
Fuente: https://vantegrate.com/trazzo

Trazzo es el agente de IA de Vantegrate para gestión de última milla: optimiza rutas, gestiona la ejecución con una app para conductores, genera pruebas de entrega digitales y notifica a los clientes en tiempo real.

## Qué es Trazzo y qué resuelve

Trazzo es el agente de inteligencia artificial de Vantegrate para última milla. Planifica, ejecuta, comprueba y comunica cada entrega. Resuelve operaciones de entrega que dependen de llamadas, papeles y planificación manual de rutas, clientes que llaman para preguntar dónde está su pedido y la falta de prueba digital ante un reclamo o una entrega no reconocida. Sirve a distribuidores con flota propia, e-commerce con despacho propio, couriers y operadores de última milla, y empresas de transporte.

## Cómo funciona Trazzo

El flujo de Trazzo: los pedidos ingresan desde el ERP o sistema de gestión; Trazzo optimiza las rutas con IA considerando ventanas horarias, restricciones vehiculares y prioridades; el conductor recibe la ruta en su app móvil; en cada parada registra la entrega con foto, firma digital y coordenadas GPS; el cliente recibe una notificación automática del estado; si hay un rechazo o incidencia se documenta en el momento; y operaciones tiene visibilidad en tiempo real. Si un conductor se retrasa o hay un rechazo, Trazzo recalcula la ruta del resto de las entregas.

## Optimización de rutas en Trazzo

El motor de Trazzo decide al mismo tiempo qué unidad lleva cada pedido, en qué orden y a qué hora, respetando ventanas de recepción, capacidad por vehículo (peso, volumen, pallets, frío), jornada del conductor, restricciones de circulación urbana y tiempo de descarga. Antes geocodifica las direcciones; las ambiguas van a una bandeja de excepciones. El planificador revisa las hojas de ruta propuestas y puede forzar cambios antes de despacharlas. Planifica sobre la flota que haya: unidades propias, fleteros contratados o una combinación.

## App para conductores y prueba de entrega digital en Trazzo

La app de Trazzo para conductores muestra la parada siguiente, navega paso a paso, registra entregas y reporta incidencias, y funciona offline: las evidencias suben solas al volver la señal, con la hora real del evento. La prueba de entrega digital (POD) junta foto, firma electrónica, coordenadas GPS, hora exacta, nombre de quien recibió y número de remito. No reemplaza al remito donde la normativa lo exige: convive con él. Los motivos de rechazo son tipificados (cliente ausente, domicilio inexistente, mercadería dañada, etc.) y el cliente ausente puede reprogramar por chat.

## Notificaciones y seguimiento en Trazzo

Trazzo notifica al cliente por SMS, WhatsApp o email cuándo sale el pedido, cuándo está en camino y cuándo se entregó, lo que reduce las llamadas de "¿dónde está mi pedido?". Los avisos por WhatsApp salen por la WhatsApp Business Platform oficial de Meta. El equipo de operaciones ve en un tablero la posición de cada vehículo, el estado de cada entrega y las incidencias. Al cierre del día Trazzo concilia lo despachado, lo entregado y lo devuelto por línea, y marca las discrepancias abiertas.

## Integraciones de Trazzo

Trazzo recibe los pedidos del ERP, WMS o e-commerce mediante conectores directos con Salesforce, SAP, Oracle y Microsoft Dynamics, o por API REST y webhooks; para una prueba acotada también puede arrancar con un archivo. El estado de cada entrega, su motivo de excepción y el enlace a la evidencia se escriben de vuelta en el pedido original. Convive con el rastreo satelital que ya tenga la flota: la posición viene del teléfono del conductor, sin cambiar el hardware del camión.

## Cuánto tarda implementar Trazzo

La implementación de Trazzo tarda entre 4 y 8 semanas. Semanas 1 y 2: análisis de la operación (rutas, vehículos, restricciones, puntos de entrega) e integración con el ERP. Semanas 3 y 4: configuración del motor de optimización y de la app para conductores, con testing con rutas reales. Semanas 5 a 8: activación progresiva, entrenamiento de conductores con acompañamiento en calle y acompañamiento operativo. Lo que más estira el plazo suele ser una base de direcciones sucia o incompleta, que se limpia primero.

## Cuánto cuesta Trazzo

Trazzo no tiene precio de lista: el esquema se define en la propuesta entre los tres modelos de Vantegrate (implementación más suscripción, suscripción más créditos o servicio gestionado) y se cotiza según el volumen de entregas, la cantidad de vehículos y las integraciones. No hay permanencia ni contrato mínimo. Si se avisa a los clientes por WhatsApp, esos mensajes se pagan directo a Meta. Los datos son del cliente: rutas, comprobantes e historial quedan en su instancia de Salesforce u Oracle Cloud Infrastructure y son exportables.

## Qué no hace Trazzo y cuándo no conviene

Trazzo es un agente de última milla, no una suite logística: no es un TMS de larga distancia (no licita fletes ni liquida viajes), no es un WMS (no gestiona ubicaciones ni picking), no emite comprobantes fiscales ni administra mantenimiento de flota, combustible o legajos de conductores. No conviene si se reparten siempre las mismas paradas fijas con el mismo vehículo (poco que optimizar) ni si solo se necesita saber dónde está la unidad (alcanza un equipo de rastreo). Requiere que el pedido exista en un sistema.

## Cifra citada por el sitio sobre Trazzo

El sitio de Vantegrate cita, como caso publicado de otra empresa, un 8% menos de combustible por pedido en la optimización de rutas de Tesco (fuente: Satalia). Es un dato de terceros y no un resultado garantizado de Trazzo.
