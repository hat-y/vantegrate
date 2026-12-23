import { describe, expect, it } from 'vitest';
import { VANTIOS_SETTING_GRANTS } from '../actionGrants';

/** What each permission has to tell whoever assigns it. */
const SAYS: Array<[grant: string, label: string, texts: string[]]> = [
  ['tool.external-credentials:execute', 'Credenciales externas', ['solo los últimos 4 caracteres', '«Administrar Configuración»']],
  ['tool.vantios-models:execute', 'Modelos', ['«Administrar Configuración»']],
  ['tool.vantios-conversations:execute', 'Conversaciones', ['«Administrar Configuración»']],
  ['tool.vantios-knowledge:execute', 'Conocimiento', ['base de conocimiento']],
  ['tool.vantios-attachments:execute', 'Adjuntar archivos', ['si la organización permite adjuntos']],
  ['tool.vantios-voice:execute', 'Notas de voz', ['el audio se descarta', 'si la organización permite notas de voz']],
  ['tool.vantios-arconte-read:execute', 'Consultar Arconte', []],
  ['tool.vantios-sellium-read:execute', 'Consultar Sellium', []],
  ['tool.vantios-console-read:execute', 'Consultar la consola de chat', ['acciones de la consola']],
  ['tool.vantios-records-read:execute', 'Consultar registros', []],
  ['tool.vantios-users-read:execute', 'Consultar usuarios', ['«Administrar Configuración»']],
  ['tool.vantios-visual-stats:execute', 'Estadísticas visuales', ['Solo puede graficar datos']],
];

describe('the permissions of VantiOS that are not actions', () => {
  it.each(SAYS)('%s is «%s» and says its conditions', (grantKey, label, texts) => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === grantKey);
    expect(listed?.label).toBe(label);
    expect(listed?.description).toBeTruthy();
    for (const text of texts) expect(listed?.description).toContain(text);
  });
});
