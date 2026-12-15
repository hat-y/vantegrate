# Arconte
Fuente: https://vantegrate.com/arconte

Arconte es el agente de IA de Vantegrate para procesamiento de documentos: extrae y valida los datos de facturas, remitos, órdenes de compra y contratos, sin templates y sin carga manual.

## Qué es Arconte y qué resuelve

Arconte es el agente de inteligencia artificial de Vantegrate que procesa facturas y documentos. Extrae los datos, los valida campo por campo contra las reglas de la empresa y los envía al ERP o sistema contable; lo que no da por seguro lo marca para revisión humana. Resuelve el cuello de botella administrativo de cargar a mano cada factura de proveedor, con errores y sin escala. Arconte no usa OCR tradicional ni templates fijos: entiende la estructura de cada documento, así que cuando un proveedor cambia su factura se adapta solo.

## Cómo funciona Arconte

El flujo de Arconte: se recibe una factura (PDF, imagen, email, WhatsApp, cualquier formato); Arconte identifica proveedor, productos, cantidades, precios, impuestos y totales; extrae los datos y valida cada campo contra las reglas de la empresa; los datos se envían al ERP o sistema contable; y si algo necesita validación, lo señala para revisión humana. Antes de leer, endereza la imagen, separa lotes de varias facturas en un mismo archivo y descarta duplicados por huella del archivo y número de comprobante. Después clasifica el tipo de documento, porque cada tipo tiene campos y reglas distintas.

## Documentos y entradas que procesa Arconte

Arconte procesa facturas, notas de crédito, remitos, órdenes de compra, contratos y recibos. Los documentos entran por una casilla dedicada de correo, una carpeta compartida, Drive o SharePoint, un webhook desde el portal de proveedores o WhatsApp. Lee PDF nativo y escaneado, JPG, PNG, TIFF multipágina y el XML de la factura electrónica. Entiende tablas complejas con varias columnas, subtotales y notas al pie, e identifica campos como proveedor, CUIT, número de factura, líneas, cantidades, precios unitarios, IVA, percepciones y total.

## Validación y revisión humana en Arconte

En Arconte cada campo tiene un valor, un puntaje de confianza y el resultado de sus validaciones: formato (por ejemplo, el dígito verificador del CUIT), aritmética (suma de líneas, subtotal, IVA y total) y contra los datos de la empresa (maestro de proveedores, órdenes de compra abiertas, precio acordado, cantidad contra remito, el llamado three-way match). En Argentina también consulta el CUIT del emisor contra la base APOC de ARCA. El umbral de confianza se configura por campo: si un campo queda por debajo, solo ese campo va a una cola de excepciones, con el recorte de la imagen original al lado, y la corrección vuelve al modelo.

## Aprobación e integración con el ERP en Arconte

Arconte enruta cada documento según reglas por monto, centro de costo, proveedor y tipo de comprobante, con aprobador que resuelve por mail o panel. Luego sale al sistema contable con cabecera, líneas y enlace al archivo original. Se conecta con Tango Gestión, Bejerman, SAP y cualquier sistema con API; si el sistema es viejo o cerrado se resuelve por importación de archivo o base intermedia. Cada comprobante lleva una clave única para no duplicar asientos al reprocesar. Si el ERP rechaza la carga, el documento vuelve a la cola con el error textual del ERP.

## Cuánto tarda implementar Arconte

La implementación de Arconte tarda entre 4 y 6 semanas hasta procesar en producción. Semanas 1 y 2: análisis de los tipos de documentos, conexión de sistemas y reglas de validación. Semanas 3 y 4: entrenamiento con documentos reales, ajustes de precisión y testing. Semanas 5 y 6: activación progresiva y acompañamiento posterior al lanzamiento. El plazo se cumple si del lado del cliente hay un referente que conozca el circuito de compras y acceso al sistema contable. Lo que lo estira suele ser esperar a un usuario del ERP o que las reglas de aprobación no estén escritas.

## Cuánto cuesta Arconte

Arconte no tiene precio de lista porque el precio sigue al volumen de documentos. El esquema se define en la propuesta entre los tres modelos de Vantegrate: implementación más suscripción, suscripción más créditos o servicio gestionado. La implementación se cotiza para cada empresa e incluye el relevamiento, la conexión a los sistemas, las reglas y el entrenamiento. No hay permanencia ni contrato mínimo. Antes de contratar, Vantegrate procesa un lote real de documentos del cliente y muestra el resultado campo por campo.

## Auditoría y datos en Arconte

Cada campo de Arconte guarda su rastro: valor extraído, confianza, coordenadas en la página, versión del modelo y, si alguien lo corrigió, quién y cuándo. El documento original queda inmutable junto al dato. La retención se configura según la política de la empresa; el sitio menciona que en Argentina el Código Civil y Comercial exige conservar los instrumentos respaldatorios por diez años (art. 328). Los documentos y datos son del cliente, viven en su entorno de Salesforce u Oracle Cloud Infrastructure y se exportan en formato abierto. Las certificaciones (SOC 2 Type II, ISO 27001) son de esas plataformas, no de Vantegrate.

## Qué no hace Arconte y cuándo no conviene

Arconte no es un ERP ni un sistema contable, no imputa cuentas por criterio propio (aplica las reglas de la empresa), no firma digitalmente, no presenta declaraciones ante el fisco y no emite comprobantes. Las anotaciones manuscritas las marca como excepción, no las inventa, y la lectura jurídica de un contrato sigue siendo de un abogado. No conviene con volumen bajo (pocas facturas por semana), con documentos que ya llegan estructurados por EDI o XML, o si nadie va a atender la cola de excepciones las primeras semanas. Arconte no reemplaza al equipo administrativo: elimina el tipeo.

## Industrias y cifras de Arconte

El sitio destaca Arconte para retail y distribución, manufactura, servicios financieros, y salud y logística. Cifras de terceros que cita: según Gartner, el aprendizaje automático puede llevar la precisión al rango alto del 90% en documentos legibles por máquina; según Ardent Partners (2025), procesar una factura cuesta en promedio USD 9,40, y los equipos de cuentas a pagar más eficientes gastan USD 2,78 y la procesan en 3,1 días contra 17,4 del resto. Son estudios externos, no garantías de Arconte; la precisión que vale es la medida con los documentos del cliente.

## Arconte frente al OCR tradicional

El OCR tradicional necesita una plantilla por formato de proveedor y se rompe cuando el proveedor cambia su factura. Arconte interpreta la estructura semántica del documento: sabe cuál es el total aunque nunca haya visto ese formato, funciona con cualquier formato desde el primer día y mejora con cada documento corregido.
