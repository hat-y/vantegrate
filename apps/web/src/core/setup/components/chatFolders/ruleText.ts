import type { ChatFolderRuleDto } from '@vantegrate/api-types';

export const CHANNEL_NAMES: Record<string, string> = {
  Whatsapp: 'WhatsApp',
  Instagram: 'Instagram',
  TikTok: 'TikTok',
  Web: 'Web',
  Email: 'Correo',
};

/** «Cuando viene por WhatsApp y pide una persona.» */
export function describeRule(rule: ChatFolderRuleDto): string {
  const parts: string[] = [];
  if (rule.matchChannel) {
    const channel = rule.matchChannel === 'Web' ? 'la web' : (CHANNEL_NAMES[rule.matchChannel] ?? rule.matchChannel);
    parts.push(`viene por ${channel}`);
  }
  if (rule.matchNeedsHuman != null) {
    parts.push(rule.matchNeedsHuman ? 'pide una persona' : 'no pide una persona');
  }
  if (rule.matchIsHitl != null) {
    parts.push(rule.matchIsHitl ? 'una persona tomó el control' : 'responde el asistente del chat');
  }
  if (rule.matchIsClosed != null) {
    parts.push(rule.matchIsClosed ? 'está cerrada' : 'está abierta');
  }
  if (parts.length === 0) return 'Sin criterios.';
  const head = parts.slice(0, -1);
  const sentence = head.length ? `${head.join(', ')} y ${parts[parts.length - 1]}` : parts[0];
  return `Cuando ${sentence}.`;
}
