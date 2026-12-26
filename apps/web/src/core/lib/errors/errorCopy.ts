import type { FieldDefinition } from '@/core/types/customObjects';
import { isPlainSpanish } from './plainSpanish';

const ERROR_CODE_COPY: Record<string, string> = {
  VALIDATION: 'Revisá los datos ingresados.',
  VALIDATION_ERROR: 'Revisá los datos ingresados.',
  SCHEMA_VALIDATION: 'La respuesta del servidor no tiene un formato válido.',
  RESERVED_FIELD: 'Este campo está reservado y no se puede modificar.',
  OBJECT_NOT_FOUND: 'No se encontró el objeto solicitado.',
  RECORD_NOT_FOUND: 'No se encontró el registro solicitado.',
  CUSTOMER_NOT_FOUND: 'No se encontró el cliente.',
  PRODUCT_NOT_FOUND: 'No se encontró el producto.',
  LOOKUP_TARGET_MISSING: 'El registro relacionado no existe o está inactivo.',
  ORDER_CURRENCY_MISMATCH:
    'Ese producto está en otra moneda. Un pedido lleva una sola moneda: hacé otro pedido para venderlo.',
  STOCK_INSUFFICIENT: 'No hay stock suficiente para confirmar el pedido.',
  INVALID_STATE_TRANSITION:
    'Ese cambio de estado no es válido para este pedido.',
  ORDER_EMPTY: 'El pedido no tiene productos.',
  STOCK_ADJUST_REQUIRED: 'Para cambiar el stock hace falta el permiso «Ajustar stock».',
  DUPLICATE_SKU: 'Ya hay otro producto con ese SKU.',
  INVALID_EMAIL: 'Escribí un correo válido, como nombre@dominio.com.',
  ORDER_ITEM_NOT_FOUND: 'Esa línea ya no está en el pedido.',
  PROMOTED_COLUMN_PENDING: 'Este campo todavía está terminando de configurarse.',
  FORBIDDEN: 'No tenés permisos para realizar esta acción.',
  FIELD_PERMISSION: 'No tenés permiso para este campo.',
  READ_ONLY_FIELD: 'Este campo es de solo lectura y no se puede modificar.',
  UNKNOWN_FIELD: 'Se envió un campo que no existe en este objeto.',
  EMPTY_PATCH: 'No hay cambios para guardar.',
  INVALID_FILTER_KEY: 'El filtro usa un campo que no existe o no se puede filtrar.',
  PRECONDITION_FAILED:
    'La vista cambió desde que la abriste. Recargá e intentá de nuevo.',
  VIEW_LIMIT_REACHED:
    'Alcanzaste el máximo de vistas guardadas para este objeto.',
  APP_DENIED: 'No tenés acceso a esta aplicación.',
  NOT_FOUND: 'No se encontró lo que buscabas.',
  UNAUTHORIZED: 'Tu sesión venció. Iniciá sesión de nuevo.',
  PASSWORD_CHANGE_REQUIRED: 'Tenés una contraseña temporal: cambiala antes de continuar.',
  CONFLICT: 'Ese elemento ya existe o cambió mientras lo editabas.',
  UNKNOWN_ROLE: 'Ese rol no existe.',
  ROLE_NOT_FOUND: 'No se encontró el rol.',
  SELF_PARENT: 'Un rol no puede depender de sí mismo.',
  CYCLE_DETECTED: 'Ese cambio dejaría un rol dependiendo de sí mismo.',
  ROLE_HAS_CHILDREN: 'El rol todavía tiene roles hijos.',
  ROLE_HAS_USERS: 'El rol todavía tiene usuarios asignados.',
  PERMISSION_SET_NOT_FOUND: 'No se encontró el conjunto de permisos.',
  LAST_SETUP_MANAGER: 'Debe quedar al menos una persona administradora activa.',
  LAB_BUSY: 'Ya hay una prueba en curso en esta empresa. Esperá a que termine.',
  LAB_CAP_REACHED: 'Se llegó al tope mensual de pruebas. Lo podés cambiar en Laboratorio, Ajustes.',
  LAB_KEY_UNAVAILABLE: 'La clave elegida para las pruebas no se puede usar. Elegí otra en Laboratorio, Ajustes.',
  PLATFORM_PERMISSION: 'Ese acceso lo administra el equipo de Vantegrate.',
  PERMISSION_SET_MANAGED:
    'Este conjunto de permisos es de solo lectura y no se puede modificar.',
  CANNOT_DEACTIVATE_SELF: 'No podés desactivar tu propia cuenta.',
  DUPLICATE_PERMISSION_SET: 'Ya existe un conjunto de permisos con esa clave.',
  UNKNOWN_PERMISSION: 'Ese permiso no existe.',
  EXPIRATION_IN_PAST: 'El vencimiento debe ser una fecha futura.',
  GRANT_NOT_FOUND: 'La persona no tiene ese conjunto de permisos.',
  USER_NOT_FOUND: 'No se encontró el usuario.',
  GROUP_NOT_FOUND: 'No se encontró el grupo.',
  SET_NOT_FOUND: 'No se encontró el conjunto de permisos.',
  DUPLICATE_GROUP: 'Ya existe un grupo con esa clave.',
  MUTING_SET_NOT_FOUND: 'No se encontró el conjunto de silenciado.',
  DUPLICATE_MUTING_SET: 'Ya existe un conjunto de silenciado con esa clave.',
  GROUP_HAS_MUTING_SET: 'El grupo ya tiene un conjunto de silenciado.',
  MUTED_KEY_NOT_IN_GROUP: 'El grupo no otorga el permiso que querés silenciar.',
  ARCONTE_RUN_NOT_FOUND: 'No se encontró esa lectura.',
  MODULE_NOT_LICENSED: 'Ese módulo no está habilitado para tu organización.',
  CONFIG_NOT_EDITABLE: 'Solo se pueden editar y publicar los borradores.',
  CONFIG_NOT_PUBLISHED: 'El asistente todavía no tiene una configuración publicada.',
  UNRESOLVED_PLACEHOLDER: 'La plantilla usa un marcador sin valor.',
  CONVERSATION_NOT_FOUND: 'La conversación ya no existe.',
  CONVERSATION_CLOSED: 'Esa conversación está cerrada.',
  CHANNEL_READ_ONLY: 'Ese canal es solo de recepción: no se puede responder.',
  CONTACT_BLOCKED: 'El contacto está bloqueado.',
  CONVERSATION_ALREADY_CLOSED: 'Esa conversación ya está cerrada.',
  CONVERSATION_NOT_CLOSED: 'Esa conversación no está cerrada.',
  NO_INTERVENTION_PENDING: 'La conversación no tiene un pedido pendiente.',
  MESSAGE_NOT_FOUND: 'No se encontró el mensaje.',
  MESSAGE_NOT_RETRYABLE: 'Ese mensaje no se puede reintentar.',
  OUTSIDE_MESSAGING_WINDOW:
    'Pasaron más de 24 horas del último mensaje del contacto: ya no se le puede escribir.',
  CONVERSATION_NOT_LIVE: 'Esa conversación lleva más de 24 horas sin actividad.',
  HUMAN_CONTROL_ALREADY_TAKEN: 'Una persona ya tiene el control de esa conversación.',
  HUMAN_CONTROL_NOT_TAKEN: 'El bot ya tiene el control de esa conversación.',
  HUMAN_CONTROL_REQUIRED: 'Tomá el control de la conversación para escribir.',
  FOLDER_NOT_FOUND: 'Esa carpeta ya no existe.',
  FOLDER_ARCHIVED: 'La carpeta de destino está archivada.',
  DUPLICATE_FOLDER_KEY: 'Ya existe una carpeta con esa clave.',
  FOLDER_RULE_NOT_FOUND: 'No se encontró la regla.',
  EMAIL_NOT_SENT:
    'Se guardó, pero no se pudo enviar el correo. Revisá la configuración de correo.',
  PASSWORD_TOO_WEAK: 'La contraseña es demasiado débil. Elegí una más larga o variada.',
  LINK_INVALID: 'El enlace ya no es válido.',
  LINK_EXPIRED: 'El enlace venció.',
  EMAIL_IN_USE: 'Ese correo ya lo usa otra persona de la organización.',
  USER_INACTIVE: 'La persona está desactivada.',
  DUPLICATE_APP: 'Ya existe una aplicación con ese identificador.',
  DUPLICATE_CHANNEL_LINE: 'Esa línea ya está registrada.',
  CHANNEL_LINE_NOT_FOUND: 'No se encontró la línea.',
  INTEGRATIONS_NOT_CONFIGURED: 'Las integraciones todavía no están configuradas.',
  DUPLICATE_TAB: 'Ya existe una pestaña con ese identificador.',
  APP_NOT_FOUND: 'No se encontró la aplicación.',
  TAB_NOT_FOUND: 'No se encontró la pestaña.',
  INVALID_OBJECT: 'El objeto elegido no existe o está inactivo.',
  INVALID_ORDER: 'El orden enviado está desactualizado. Recargá e intentá de nuevo.',
  AI_APP_CAP_REACHED:
    'Se llegó al tope de inteligencia artificial de esta aplicación. Vuelve a funcionar el mes que viene.',
  RATE_LIMITED: 'Hiciste demasiados intentos. Esperá un momento e intentá de nuevo.',
  ARCONTE_DOCUMENT_NOT_FOUND: 'No se encontró el documento.',
  ARCONTE_INVALID_STATE: 'El estado del documento no permite esa acción.',
  ARCONTE_FEATURE_OFF: 'Esa función está desactivada para tu organización.',
  ARCONTE_VALIDATION_ERRORS:
    'El documento tiene errores de validación: corregilos antes de aprobar.',
  ARCONTE_NOTHING_TO_EXPORT: 'No hay documentos aprobados para exportar.',
  EMAIL_MAILBOX_NOT_FOUND: 'No se encontró la casilla.',
  EMAIL_MAILBOX_KEY_TAKEN: 'Ya hay una casilla con esa clave.',
  EMAIL_ADDRESS_TAKEN: 'Esa dirección ya está en uso por otra casilla.',
  EMAIL_IMAP_NOT_CONFIGURED:
    'Primero configurá el servidor y la credencial de la lectura IMAP.',
  EMAIL_IMAP_TEST_FAILED: 'No se pudo conectar con el servidor de correo.',
  PROVIDER_UNAUTHORIZED: 'No se pudo autorizar la conexión con el servicio.',
  CREDENTIAL_MANAGED_BY_CHANNEL:
    'Esta credencial se administra desde la integración del canal.',
  CREDENTIALS_NOT_CONFIGURED: 'Todavía no se pueden guardar credenciales cifradas.',
  CREDENTIAL_UNREADABLE:
    'No se pudo leer la credencial guardada. Un administrador debe volver a cargarla.',
  METHOD_NOT_ALLOWED: 'Esta acción no está permitida.',
  TENANT_NOT_FOUND: 'No hay una empresa activa para esta dirección.',
  NOT_READY: 'El servidor todavía no está listo. Intentá de nuevo.',
  INTERNAL_ERROR: 'Ocurrió un error en el servidor. Intentá de nuevo.',
  REQUEST_TIMEOUT: 'La solicitud tardó demasiado. Intentá de nuevo.',
  PAYLOAD_TOO_LARGE: 'El contenido es demasiado grande.',
  REQUEST_HEADER_FIELDS_TOO_LARGE: 'La solicitud es demasiado grande.',
  PERMISSIONS_UNAVAILABLE: 'No se pudieron cargar tus permisos. Intentá de nuevo.',
  UPSTREAM_ERROR: 'Un servicio externo no respondió bien. Intentá de nuevo.',
  UPSTREAM_MALFORMED: 'Un servicio externo dio una respuesta que no es válida.',
  UPSTREAM_TIMEOUT: 'Un servicio externo tardó demasiado en responder. Intentá de nuevo.',
  UPSTREAM_NOT_CONFIGURED: 'Ese servicio todavía no está configurado.',
  STORAGE_ERROR: 'No se pudo acceder al archivo. Intentá de nuevo.',
  STORAGE_NOT_CONFIGURED: 'El almacenamiento de archivos todavía no está configurado.',
  VANTIOS_TRANSCRIPTION_BUSY:
    'El servicio de transcripción está saturado. Probá de nuevo en unos segundos.',
  VANTIOS_TRANSCRIPTION_TIMEOUT:
    'La transcripción de la nota de voz tardó demasiado. Probá de nuevo.',
  VANTIOS_TRANSCRIPTION_FAILED: 'No se pudo transcribir la nota de voz. Probá de nuevo.',
  VANTIOS_VOICE_UNAVAILABLE: 'Las notas de voz no están disponibles en este momento.',
};

const FALLBACK_ERROR_COPY = 'Ocurrió un error. Intentá de nuevo.';
const FALLBACK_ISSUE_COPY = 'revisá el valor ingresado';

const ISSUE_PHRASES: Array<[phrase: string, suffix: string]> = [
  ['invalid input: expected number, received string', 'debe ser un número'],
  ['invalid input: expected date, received string', 'debe ser una fecha válida'],
  ['invalid input: expected boolean, received string', 'debe ser sí o no'],
  ['value must be one of:', 'seleccioná una opción válida'],
];

/** Spanish copy for a backend error code, or undefined when there is none (no generic fallback). */
export function errorCopyForCode(code: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(ERROR_CODE_COPY, code)
    ? ERROR_CODE_COPY[code]
    : undefined;
}

/** Map a CustomObjectError.code to a Spanish banner copy. */
export function humanizeErrorCode(code: string): string {
  return ERROR_CODE_COPY[code] ?? FALLBACK_ERROR_COPY;
}

export function issueSuffix(message: string): string {
  const normalized = message.trim().toLowerCase();
  for (const [phrase, suffix] of ISSUE_PHRASES) {
    if (normalized.includes(phrase)) return suffix;
  }
  const stock = /^available (-?[\d.]+), requested (-?[\d.]+)$/.exec(normalized);
  if (stock) return `hay ${stock[1]} disponibles y se pidieron ${stock[2]}`;
  if (normalized === 'required') return 'este campo es obligatorio';
  return isPlainSpanish(message) ? message.trim().replace(/\.$/, '') : FALLBACK_ISSUE_COPY;
}

/**
 * Translate a backend validation issue to a Spanish field-level message.
 * Nested paths resolve their final segment against the field apiName.
 */
export function humanizeIssue(
  issue: { path: string; message: string },
  fields: FieldDefinition[],
): string {
  if (!issue.path) return issueSuffix(issue.message);

  const apiName = issue.path.split('.').pop() ?? issue.path;
  const field = fields.find((candidate) => candidate.apiName === apiName);
  const label = field?.label ?? issue.path;
  return `${label}: ${issueSuffix(issue.message)}`;
}
