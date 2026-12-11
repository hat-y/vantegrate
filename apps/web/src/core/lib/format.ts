/**
 * format — helpers de presentación compartidos para el chat.
 *
 * Acá viven las funciones puras que se usan tanto en el sidebar
 * (cliente) como en el thread page (servidor). Mantenerlas en un solo
 * lugar evita que el formato de un teléfono o el mapping de canal
 * diverja entre los dos.
 *
 * Funciones:
 *   - formatPhone(raw)              → "+54 9 11 4567-8901" | '' si el
 *                                     dato no parece un teléfono.
 *   - getChannelLabel(channel)      → "WhatsApp" / "Instagram" / etc.
 *   - getChannelGradient(channel)   → clase Tailwind del avatar
 *                                      (verde primary corporativo,
 *                                      independientemente del canal).
 *   - getInitials(conversation)     → "JD" / "42" para el avatar.
 *   - getContactDisplay(conversation) → { title, subtitle } para filas
 *                                     y headers, defensivo contra
 *                                     phoneNumber basura.
 */

import type { Conversation } from '@/core/modules/chat/lib/chatClient';

// ============================================================================
// Teléfono
// ============================================================================

/**
 * Formateador liviano. Cubre los casos más comunes (AR / BR / US) y
 * degrada a un formato genérico para el resto.
 *
 * Defensivo:
 *   - Si el input está vacío → ''.
 *   - Si los dígitos están fuera del rango razonable de un teléfono
 *     (E.164: 7..15 dígitos), devolvemos ''. Esto evita escupir IDs
 *     internos (chat IDs de Telegram, IDs de ManyChat, etc.) que por
 *     error terminan en el campo phoneNumber.
 *   - Si no quedan dígitos (input era todo símbolos), devolvemos
 *     string vacío también.
 *
 * El caller decide qué hacer con el '' (típicamente: caer al label
 * de canal vía getChannelLabel).
 */
export function formatPhone(raw: string | null | undefined): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  // Defensive: rango E.164.
  if (digits.length < 7 || digits.length > 15) return '';

  // Argentina mobile: +54 9 NXX XXX-XXXX (13 dígitos, prefijo 549)
  if (digits.length === 13 && digits.startsWith('549')) {
    return `+${digits.slice(0, 2)} 9 ${digits.slice(3, 5)} ${digits.slice(5, 9)}-${digits.slice(9)}`;
  }
  // Argentina landline o sin 9: +54 NXX XXX-XXXX (12 dígitos)
  if (digits.length === 12 && digits.startsWith('54')) {
    return `+${digits.slice(0, 2)} ${digits.slice(2, 4)} ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  // Brazil: +55 NXX XXXXX-XXXX (12 o 13 dígitos)
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    return `+${digits.slice(0, 2)} ${digits.slice(2, 4)} ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  // US / Canada: +1 (NXX) XXX-XXXX (11 dígitos)
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  // LATAM celular 11 dígitos: (NXX) XXXX-XXXX
  if (digits.length === 11) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 7)}-${digits.slice(7)}`;
  }
  // Genérico: +CC (XXX) XXX-XXXX, asume últimos 9 como número local.
  if (digits.length >= 10 && digits.length <= 14) {
    const numLen = 9;
    const ccLen = Math.max(0, digits.length - numLen);
    const cc = digits.slice(0, ccLen);
    const num = digits.slice(ccLen);
    return `+${cc} (${num.slice(0, 3)}) ${num.slice(3, 6)}-${num.slice(6)}`;
  }
  // Corto pero con dígitos: prefix con +.
  return `+${digits}`;
}

// ============================================================================
// Canal
// ============================================================================

const CHANNEL_LABELS: Record<string, string> = {
  whatsapp: 'WhatsApp',
  wa: 'WhatsApp',
  email: 'Correo',
  mail: 'Correo',
  instagram: 'Instagram',
  ig: 'Instagram',
  tiktok: 'TikTok',
  tt: 'TikTok',
  facebook: 'Facebook',
  fb: 'Facebook',
  messenger: 'Messenger',
  telegram: 'Telegram',
  sms: 'SMS',
  web: 'Web chat',
  webchat: 'Web chat',
  website: 'Web chat',
  widget: 'Web chat',
};

/** Sólo WhatsApp guarda un teléfono como clave de sesión. */
export function isWhatsAppChannel(channel: string | null | undefined): boolean {
  const c = (channel ?? '').trim().toLowerCase();
  return c === 'whatsapp' || c === 'wa';
}

function isWebChannel(channel: string | null | undefined): boolean {
  const c = (channel ?? '').trim().toLowerCase();
  return c === 'web' || c === 'webchat' || c === 'website' || c === 'widget';
}

export const WEB_VISITOR_LABEL = 'Visitante web';

export function getChannelLabel(channel: string | null | undefined): string {
  if (!channel) return '';
  const normalized = channel.toLowerCase();
  if (CHANNEL_LABELS[normalized]) return CHANNEL_LABELS[normalized];
  // Canal desconocido: mostrar el valor crudo capitalizado en vez de
  // dejarlo vacío. Mejor que 'Otro' porque el usuario probablemente
  // reconoce su propia nomenclatura interna.
  return channel.charAt(0).toUpperCase() + channel.slice(1);
}

/**
 * Avatar surface class. Kept here as a single function so all three
 * avatars in the chat (sidebar row, thread page, AppShell user) read
 * with the same `bg-primary text-white` token. The previous channel
 * gradient table was dropped: the brand is Sellium (green primary),
 * not "WhatsApp = green / Instagram = pink". Use
 * `getChannelLabel(channel)` if you need to surface the underlying
 * channel semantically (e.g. in a tooltip or accessibility label).
 */
export function getChannelGradient(channel: string | null | undefined): string {
  // Argument intentionally ignored: the brand is the brand (Sellium green
  // primary), independent of the channel. Kept in the signature so external
  // callers can pass it without TS errors — the channel dimension belongs
  // to getChannelLabel(channel).
  void channel;
  return 'bg-primary text-white';
}

// ============================================================================
// Avatar (iniciales)
// ============================================================================

export function getInitials(
  c: Pick<Conversation, 'displayName' | 'phoneNumber'> &
    Partial<Pick<Conversation, 'channel'>>
): string {
  const name = c.displayName?.trim() ?? '';
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }
  // Only a WhatsApp session key is a phone: any other channel's is an id.
  if (c.channel !== undefined && !isWhatsAppChannel(c.channel)) return '?';
  const digits = (c.phoneNumber ?? '').replace(/\D/g, '');
  return digits.slice(-2) || '?';
}

// ============================================================================
// Label de fila / header del thread
// ============================================================================

/**
 * Devuelve { title, subtitle } para una fila del inbox o el header
 * de un thread, manejando el caso donde phoneNumber viene con basura
 * (chat IDs, identificadores numéricos que no son teléfonos, etc).
 *
 * Reglas:
 *   - Si hay displayName: title = nombre, subtitle = teléfono
 *     formateado. Si el teléfono no es válido → subtitle = canal
 *     (WhatsApp / Telegram…) o ''.
 *   - Si NO hay displayName pero hay un teléfono válido: title =
 *     teléfono, subtitle = canal.
 *   - Si NO hay displayName y el teléfono no es válido: title = canal
 *     (o 'Sin nombre'), subtitle = ''. Esto evita mostrar IDs crudos
 *     como label.
 *   - Si no hay nada: title 'Sin nombre', subtitle ''.
 *
 * Garantía: nunca se renderea el phoneNumber crudo cuando formatPhone
 * lo rechaza. El usuario siempre ve un canal humano (WhatsApp / IG /
 * etc) o 'Sin número', en lugar de un ID numérico largo.
 */
export function getContactDisplay(c: Conversation): {
  title: string;
  subtitle: string;
} {
  const channelLabel = getChannelLabel(c.channel);
  // The session key of the other channels is a web session / subscriber id,
  // never a phone: it is not formatted as one.
  const phone =
    c.phoneNumber && isWhatsAppChannel(c.channel) ? formatPhone(c.phoneNumber) : '';

  if (!phone && !c.displayName && isWebChannel(c.channel)) {
    return { title: WEB_VISITOR_LABEL, subtitle: channelLabel };
  }
  if (c.displayName) {
    return {
      title: c.displayName,
      subtitle: phone || channelLabel,
    };
  }
  if (phone) {
    return {
      title: phone,
      subtitle: channelLabel,
    };
  }
  return {
    title: channelLabel || 'Sin nombre',
    subtitle: '',
  };
}

// ============================================================================
// Contadores (server-safe — se usan desde server y client components)
// ============================================================================

export function countPriority(conversations: Conversation[]): number {
  return conversations.filter((c) => c.needsHumanIntervention).length;
}

export function countHitl(conversations: Conversation[]): number {
  return conversations.filter((c) => c.isHumanInTheLoop).length;
}

// ============================================================================
// Extracción heurística de teléfono desde mensajes
// ============================================================================

/**
 * WORKAROUND: cuando conversation.phoneNumber no parece un teléfono
 * válido (ej. para canales Web donde el back guardó el subscriber ID
 * de ManyChat en vez del teléfono capturado en el flujo), intentamos
 * encontrar un número en los propios mensajes que el cliente tipeó.
 *
 * Patrones soportados (en mensajes inbound / del cliente):
 *   - 'contacto es 3702123212'
 *   - 'mi número 3702-123212'
 *   - 'mi celular: 3702123212'
 *   - 'whatsapp 3702123212'
 *
 * Recorremos de más reciente a más antiguo: lo más probable es que el
 * cliente tipee su teléfono en las últimas interacciones.
 *
 * NO es un reemplazo de un back bien armado. Si el back captura
 * correctamente el teléfono en conversation.phoneNumber, este helper
 * no se usa.
 */
export function extractPhoneFromMessages(
  messages: ReadonlyArray<{
    text: string;
    isInbound: boolean;
  }>
): string | null {
  // Sólo mensajes del cliente. De más reciente a más antiguo.
  const inbound = messages.filter((m) => m.isInbound).reverse();

  // Palabras clave que suelen anteceder al teléfono en español.
  const pattern =
    /(?:contacto|celular|celu|tel[eé]fono|tel|n[uú]mero|whatsapp|wpp|w\.?a\.?)\s*(?:es|:)?\s*(\+?\d[\d\s\-]{6,18}\d)/gi;

  for (const m of inbound) {
    const text = m.text ?? '';
    if (!text) continue;
    const matches = text.matchAll(pattern);
    for (const match of matches) {
      const raw = match[1];
      if (!raw) continue;
      // Limpiar separadores visuales para que formatPhone los
      // re-formatee (ej. "3702-123212" → "+54 ...").
      const cleaned = raw.replace(/[\s\-]/g, '');
      const formatted = formatPhone(cleaned);
      if (formatted) return formatted;
    }
  }
  return null;
}