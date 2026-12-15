# Seguridad de Vantegrate
Fuente: https://vantegrate.com/seguridad

Vantegrate no opera infraestructura propia: cada implementación corre íntegramente sobre Salesforce o sobre Oracle Cloud Infrastructure y hereda sus controles de seguridad.

## Dónde corren los datos de Vantegrate

Cada implementación de Vantegrate corre 100% sobre Salesforce o 100% sobre la infraestructura Cloud de Oracle (OCI), según el stack tecnológico, el sector y los requisitos regulatorios del cliente. Los agentes de Vantegrate operan dentro de esas plataformas: los datos no salen del entorno auditado, cada acción respeta el modelo de permisos del cliente y el rastro de auditoría queda en su propia instancia. Vantegrate no copia los datos del cliente a infraestructura externa ni opera una capa intermedia que guarde una copia.

## Residencia de datos en Vantegrate

La región donde residen los datos depende de la plataforma e instancia contratadas, y Vantegrate asesora durante el aprovisionamiento. Con requisitos estrictos de residencia, el modelo de OCI permite fijar la implementación a una región determinada. Los registros de acceso y de cambios viven en el entorno del cliente, no en un sistema de Vantegrate.

## Cifrado en Vantegrate

El sitio indica cifrado AES-256 para datos en reposo y TLS para datos en tránsito (TLS 1.3 según la descripción de la suite), configurados por defecto en ambas plataformas. En la página de inicio también menciona claves con rotación automática y opción Bring Your Own Key vía Salesforce Shield.

## Datos del cliente y uso de la información en Vantegrate

Los datos son del cliente. Según el sitio, Vantegrate aplica Zero Data Retention con LLMs, no usa la información del cliente para entrenar modelos ni para ningún fin distinto del servicio contratado, y no utiliza los datos de la organización con fines distintos a la prestación del servicio contratado.

## Auditoría y trazabilidad en Vantegrate

Cada consulta, acción y decisión de los agentes queda registrada con usuario, timestamp y contexto, con logs disponibles por API según el sitio. También se registran el historial de cambios de cada registro relevante, los logins, los cambios de configuración y las acciones administrativas, con servicios de auditoría avanzada y cifrado adicional según la plataforma elegida.

## Permisos y control de acceso en Vantegrate

El control de acceso incluye autenticación multifactor (MFA) recomendada y configurable, Single Sign-On (SSO) con el proveedor de identidad corporativo, restricciones por rango de IP y tiempo de espera de sesión configurable. El modelo de permisos es granular por usuario, rol, área y dato sensible: reglas de visibilidad, seguridad a nivel de campo y segregación de funciones entre roles operativos, supervisores y administradores. Cada agente opera bajo los perfiles y conjuntos de permisos que define el cliente y que puede revocar.

## Certificaciones y cumplimiento de Vantegrate

Las certificaciones corresponden a las plataformas (Salesforce y Oracle), no a Vantegrate, y son verificables en sus sitios oficiales. El sitio lista: ISO 27001 / 27017 / 27018, SOC 1 / SOC 2 / SOC 3 (los reportes SOC 2 Type II que cubren la implementación son de Salesforce y de Oracle), PCI DSS Level 1, GDPR, HIPAA y FedRAMP. Vantegrate no tiene certificación SOC 2 propia: la implementación hereda los controles auditados de las plataformas.

## Privacidad y protección de datos personales en Vantegrate

Los datos se procesan bajo los marcos que cubren las plataformas, incluidos GDPR (Unión Europea), LGPD (Brasil) y regímenes estadounidenses para sectores específicos. En Argentina, la Ley 25.326 de Protección de Datos Personales se cumple con controles configurables: gestión del consentimiento, derechos de acceso y rectificación, y políticas de retención. Vantegrate firma acuerdos de procesamiento de datos (DPA) con los clientes que lo requieran y facilita los de la plataforma elegida. La retención se define en el entorno del cliente.

## Quién hace qué en la seguridad de Vantegrate

La seguridad es una responsabilidad compartida. La plataforma (Salesforce u Oracle) se ocupa de la infraestructura física y lógica, el cifrado, los centros de datos, el monitoreo, la respuesta a incidentes y las pruebas de penetración. Vantegrate se ocupa del diseño seguro de los agentes de IA, la configuración del modelo de permisos, las buenas prácticas, las integraciones externas y el acompañamiento. La empresa cliente activa MFA, define sus políticas de acceso, aprueba el alcance de los flujos, capacita a su equipo y monitorea la actividad de sus usuarios.

## Seguridad en cada producto de Vantegrate

Sellium y Revio: conversaciones, contactos y consentimientos residen en la infraestructura del cliente, con WhatsApp Business mediante proveedores oficiales. Commerce: pedidos, catálogo y listas de precios residen en la implementación del cliente; los datos de tarjeta los procesa la pasarela y nunca pasan por la tienda. Arconte: documentos con cifrado en reposo y permisos por usuario y carpeta. Metrix: las consultas respetan los permisos del usuario, los datos restringidos no se exponen al motor analítico y cada consulta se audita. Trazzo: datos operativos con permisos diferenciados por rol.

## Revisión de seguridad con el equipo del cliente

Vantegrate ofrece una sesión técnica con el CISO, IT o el responsable que designe el cliente, donde muestra la arquitectura y comparte la documentación necesaria para la evaluación de seguridad. Se puede coordinar por WhatsApp con un especialista (https://wa.me/5491167379306) o desde https://vantegrate.com/demo.
