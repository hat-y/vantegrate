# Metrix
Fuente: https://vantegrate.com/metrix

Metrix es el agente de IA de Vantegrate para business intelligence conversacional: se le pregunta en español y responde con datos exactos de los propios sistemas de la empresa, en segundos.

## Qué es Metrix y qué resuelve

Metrix es el agente de inteligencia artificial de Vantegrate para BI conversacional. Cualquier persona de la organización pregunta en lenguaje natural (por ejemplo "¿cómo viene el mes?" o "dame el top 10 de clientes") y obtiene datos reales con visualización automática, sin SQL, sin dashboards y sin esperar reportes. Resuelve que los datos existan pero no se pueda llegar a ellos: reportes que tardan días, decisiones sin datos y un equipo de BI saturado de pedidos repetitivos. Sirve a CEO, gerentes comerciales, jefes de operaciones y al propio equipo de BI.

## Cómo funciona Metrix

Cuando alguien pregunta, Metrix primero resuelve la identidad de quien pregunta y sus permisos. Después interpreta la intención y la traduce a la capa semántica (donde cada métrica está definida una sola vez, con fórmula, período y dueño), genera la consulta ya acotada a esos permisos y la ejecuta contra el sistema de origen. La respuesta vuelve con la cifra, el período, el filtro y la fuente, y la interacción queda auditada. Cada respuesta es una consulta real a la base de datos: Metrix no inventa ni estima la cifra. Ante una pregunta ambigua pide precisión en vez de adivinar.

## Canales e integraciones de Metrix

Metrix se consulta desde WhatsApp, Slack, Microsoft Teams o la interfaz web. Se conecta a bases relacionales (SQL Server, PostgreSQL, MySQL, Oracle Database), almacenes analíticos (BigQuery, Snowflake, Amazon Redshift, Databricks), ERP (Tango Gestión, Bejerman, SAP, NetSuite), CRM (Salesforce) y cualquier sistema con API o vista SQL. No copia los datos a una base propia: los consulta donde viven, con usuario de solo lectura. Convive con Power BI y Tableau sin reemplazarlos.

## Permisos y seguridad en Metrix

En Metrix los permisos se aplican antes de ejecutar la consulta, no filtrando la respuesta después: un jefe de sucursal que pregunta por ventas obtiene las de su sucursal. Las columnas sensibles (sueldos, datos personales, márgenes) se enmascaran por rol. Cada pregunta queda registrada con usuario, hora, consulta ejecutada y filas devueltas. La implementación corre sobre Salesforce u Oracle Cloud Infrastructure; las certificaciones como SOC 2 Type II e ISO 27001 son de esas plataformas, no de Vantegrate. Metrix solo lee: no escribe en los sistemas.

## Cuánto tarda implementar Metrix

Metrix se implementa en 6 a 8 semanas. Semanas 1 y 2: discovery (fuentes de datos, métricas clave y glosario de negocio). Semanas 3 y 4: construcción (conexión de sistemas, capa semántica y permisos). Semanas 5 y 6: validación con usuarios piloto y ajustes de precisión. Semanas 7 y 8: rollout con capacitación, activación por área y soporte intensivo. El plazo es real si las fuentes son accesibles y alguien del cliente tiene autoridad para definir métricas, por ejemplo qué es un cliente activo.

## Cuánto cuesta Metrix

Metrix no tiene precio de lista: el esquema se define en la propuesta entre los tres modelos de Vantegrate (implementación más suscripción, suscripción más créditos o servicio gestionado). La implementación se cotiza e incluye la conexión de fuentes, la capa semántica, los permisos y el entrenamiento del agente. No hay permanencia ni contrato mínimo, y si el equipo consulta por WhatsApp esos mensajes se pagan directo a Meta. El costo depende de cuántas fuentes se conectan, cuántas métricas se modelan y el volumen de consultas.

## Qué no hace Metrix y cuándo no conviene

Metrix no limpia datos sucios: si los maestros están duplicados o la información está en planillas dispersas, primero hay que ordenar el dato. No es un data warehouse ni una herramienta ETL, no escribe en los sistemas, no hace modelos predictivos ni forecasting (contesta sobre lo que pasó y lo que está pasando) y no reemplaza al equipo de BI. Para explorar una hipótesis durante horas cruzando muchas dimensiones, un tablero sigue siendo mejor; Metrix rinde en la pregunta puntual y frecuente.

## Metrix frente a conectar ChatGPT a una base de datos

Un modelo genérico conectado a una base escribe una consulta plausible sobre tablas que no entiende. Metrix resuelve la pregunta contra una capa semántica donde las métricas ya están definidas y recién después genera la consulta: quien decide qué significa "venta neta" es el equipo de la empresa, no el modelo. Si el ERP y el CRM dan números distintos, se acuerda en el discovery una definición por métrica con un dueño, y toda respuesta sale de ahí.

## Propiedad de los datos en Metrix

Los datos son del cliente y nunca se mudan: siguen en sus sistemas y Metrix los consulta con permisos de solo lectura. Lo que se construye en el proyecto (modelo de métricas, definiciones, jerarquías y reglas de negocio de la capa semántica) también es del cliente y se entrega documentado. Si se corta el servicio, las bases quedan como estaban. Metrix no exige tener un data warehouse, pero es tan bueno como los datos que lee.
