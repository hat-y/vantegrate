import { describe, expect, it } from 'vitest';
import { errorCopyForCode } from './errorCopy';
import { isPlainSpanish } from './plainSpanish';
import { BackendError, SafeError, errorText, safeFieldDetail, userMessage } from './userError';

describe('isPlainSpanish (real backend details)', () => {
  it.each([
    'No es un servidor válido: usá solo el nombre (por ejemplo imap.gmail.com), sin puerto ni https://.',
    'El modelo principal «vendor/otro-modelo» no está en el catálogo de modelos. Elegí uno de la lista.',
    'El modelo seleccionado no puede leer imágenes. Quitá las imágenes del mensaje o pedile a un administrador que elija un modelo con visión.',
    'El contacto está bloqueado.',
    'No se encontró el usuario',
    'Revisá los datos ingresados',
    'El campo ya está activo',
    'Esta acción ya se resolvió o venció.',
    'Debe quedar al menos una persona administradora activa en la organización',
    'Demasiados intentos de inicio de sesión; intentá de nuevo más tarde',
    'El archivo pesa más de 4 MB (4,1 MB). Subilo con menor resolución.',
    'El sitio web debe comenzar con https:// o http://',
    'El servidor rechazó el usuario o la contraseña.',
    'El CAE debería tener 14 dígitos y se leyeron 13.',
    'Esa dirección ya está en uso por otra casilla',
    'Primero configurá el servidor y la credencial de la lectura IMAP',
    'No se pudo leer el archivo «informe_final.pdf». Probá de nuevo.',
    'Escribinos a compras@bravik.com.ar para pedir acceso.',
    'La persona está desactivada: reactivala antes de cambiar su correo',
    'La lectura de documentos no está configurada.',
    'La integración de WhatsApp no está configurada.',
    'El servicio de inteligencia artificial tardó demasiado en responder. Probá de nuevo.',
    'El almacenamiento de archivos no está configurado.',
  ])('keeps %s', (detail) => {
    expect(isPlainSpanish(detail)).toBe(true);
  });

  it.each([
    'Se requiere Content-Type multipart/form-data',
    'El cuerpo debe ser un objeto JSON.',
    'No se pudo conectar (por ejemplo ECONNREFUSED) con la base db.internal',
    '',
    'Order is not draft',
    'Invalid credentials',
    'User not found',
    'invalid cursor',
    'database unavailable',
    'request body is not valid JSON for this route: x',
    'app \'arconte\' is hidden for this user',
    'missing capability tool.external-credentials:execute',
    'assigned_to must be me or a user id',
    'sourceConfigId must be the id in the path',
    'available 3, requested 5',
    'record serialization failed: missing field',
    'n8n returned HTTP 500',
    'OpenRouter no aceptó esa clave.',
    'No se pudo conectar con 127.0.0.1:5433.',
    'No se pudo conectar con db:5432.',
    'No se pudo llegar a https://api.example.com/v1.',
    'Tenés una contraseña temporal: cambiala (POST /api/v1/auth/password)',
    'El campo supplierName es obligatorio.',
    'El campo order_items no existe.',
    'Falta el permiso tool.models para hacer esto.',
    'La respuesta fue {"status":500}.',
    'No se encontró el usuario 0190a6c2-7b1e-7c3a-9c11-1a2b3c4d5e6f',
    'El dato no es válido: TypeError en la lectura.',
    'Error interno\n    at handler (server.js:10:3)',
    'No autorizado: HTTP 401',
  ])('rejects %j', (detail) => {
    expect(isPlainSpanish(detail)).toBe(false);
  });

  it('accepts every code copy', () => {
    for (const code of [
      'UNAUTHORIZED', 'CONFLICT', 'MODULE_NOT_LICENSED', 'PASSWORD_CHANGE_REQUIRED',
      'EMAIL_NOT_SENT', 'INTEGRATIONS_NOT_CONFIGURED', 'INTERNAL_ERROR', 'RATE_LIMITED',
      'CONVERSATION_CLOSED', 'OUTSIDE_MESSAGING_WINDOW', 'PASSWORD_TOO_WEAK', 'LINK_EXPIRED',
      'ARCONTE_INVALID_STATE', 'UPSTREAM_ERROR', 'STORAGE_ERROR', 'TENANT_NOT_FOUND',
    ]) {
      const copy = errorCopyForCode(code);
      expect(copy, code).toBeDefined();
      expect(isPlainSpanish(copy!), `${code}: ${copy}`).toBe(true);
    }
  });
});

describe('errorText', () => {
  it('never shows the detail of a server failure', () => {
    expect(errorText({ status: 500, detail: 'El detalle en español.' })).toBe(
      'Ocurrió un error en el servidor. Intentá de nuevo.',
    );
    expect(errorText({ status: 502, detail: 'x', fallback: 'No se pudo guardar.' })).toBe(
      'No se pudo guardar.',
    );
    expect(errorText({ status: 0, detail: 'fetch failed' })).toBe(
      'No hay conexión con el servidor. Revisá tu red y reintentá.',
    );
  });

  it('uses the copy of a specific code on a server failure', () => {
    expect(errorText({ status: 503, code: 'EMAIL_NOT_SENT', fallback: 'x' })).toBe(
      errorCopyForCode('EMAIL_NOT_SENT'),
    );
  });

  it('keeps the curated detail of a failed IMAP test', () => {
    expect(
      errorText({
        status: 502,
        code: 'EMAIL_IMAP_TEST_FAILED',
        detail: 'El servidor rechazó el usuario o la contraseña.',
      }),
    ).toBe('El servidor rechazó el usuario o la contraseña.');
  });

  it.each([
    'UPSTREAM_NOT_CONFIGURED',
    'UPSTREAM_TIMEOUT',
    'UPSTREAM_ERROR',
    'UPSTREAM_MALFORMED',
    'STORAGE_NOT_CONFIGURED',
    'STORAGE_ERROR',
    'NOT_READY',
  ])('keeps the curated Spanish detail of %s, only when it passes the gate', (code) => {
    const detail = 'La lectura no está disponible en este momento.';
    expect(errorText({ status: 503, code, detail })).toBe(detail);
    expect(errorText({ status: 503, code, detail: 'n8n returned HTTP 500' })).toBe(
      errorCopyForCode(code),
    );
  });

  it.each(['INTERNAL_ERROR', 'SOMETHING_NEW', undefined])(
    'never shows the detail of another server failure (%s)',
    (code) => {
      expect(errorText({ status: 500, code, detail: 'No se pudo leer la tabla.' })).toBe(
        'Ocurrió un error en el servidor. Intentá de nuevo.',
      );
    },
  );

  it('on 4xx goes detail, code, fallback, status', () => {
    const base = { status: 409, code: 'CONTACT_BLOCKED' };
    expect(errorText({ ...base, detail: 'El contacto está bloqueado.' })).toBe(
      'El contacto está bloqueado.',
    );
    expect(errorText({ ...base, detail: 'contact is blocked', fallback: 'x' })).toBe(
      errorCopyForCode('CONTACT_BLOCKED'),
    );
    expect(errorText({ status: 409, detail: 'nope', fallback: 'No se pudo guardar.' })).toBe(
      'No se pudo guardar.',
    );
    expect(errorText({ status: 404, detail: 'nope' })).toBe('No se encontró lo que buscabas.');
  });
});

describe('userMessage', () => {
  const fallback = 'No se pudo guardar.';

  it('shows the message of safe errors only', () => {
    expect(userMessage(new SafeError('El contacto está bloqueado.'), fallback)).toBe(
      'El contacto está bloqueado.',
    );
    expect(userMessage(new TypeError('Failed to fetch'), fallback)).toBe(fallback);
    expect(userMessage(new Error('El contacto está bloqueado.'), fallback)).toBe(fallback);
    expect(userMessage(new SyntaxError('Unexpected token <'), fallback)).toBe(fallback);
    expect(userMessage(undefined, fallback)).toBe(fallback);
  });

  it('gates strings and serialized errors that crossed a server action', () => {
    expect(userMessage('El contacto está bloqueado.', fallback)).toBe('El contacto está bloqueado.');
    expect(userMessage({ message: 'backend returned 500: {}' }, fallback)).toBe(fallback);
  });

  it('replaces an unsafe message of a safe error by the copy of its code', () => {
    class Coded extends SafeError {
      readonly code = 'RECORD_NOT_FOUND';
    }
    expect(userMessage(new Coded('getRecord(x): missing id'), fallback)).toBe(
      'No se encontró el registro solicitado.',
    );
  });
});

describe('BackendError', () => {
  it('has a safe message and keeps status, code and body', () => {
    const body = { detail: 'Order is not draft', code: 'ORDER_EMPTY', errors: [] };
    const err = new BackendError(409, body);
    expect(err.message).toBe('El pedido no tiene productos.');
    expect([err.status, err.code, err.body]).toEqual([409, 'ORDER_EMPTY', body]);
  });
});

describe('safeFieldDetail', () => {
  it('keeps the quantities of a stock shortage', () => {
    expect(safeFieldDetail('available 3, requested 5')).toBe('hay 3 disponibles y se pidieron 5');
  });

  it('keeps machine hints and Spanish, translates the rest', () => {
    expect(safeFieldDetail('level:2')).toBe('level:2');
    expect(safeFieldDetail('hint:add_length')).toBe('hint:add_length');
    expect(safeFieldDetail('El correo no es válido.')).toBe('El correo no es válido.');
    expect(safeFieldDetail('required')).toBe('este campo es obligatorio');
    expect(safeFieldDetail('must be a UUID')).toBe('revisá el valor ingresado');
  });
});
