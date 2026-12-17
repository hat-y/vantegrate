import { describe, expect, it } from 'vitest';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { VANTIOS_SETTING_GRANTS, filterVantiosRows, withActionGrants } from '../VantiosActionGrantsPane';

const action = (grantKey: string) => ({ grantKey }) as unknown as VantiosActionDto;

describe('withActionGrants', () => {
  const grants = [
    'tool.vantios:execute',
    'tool.vantios-arconte-approve:execute',
    'tool.vantios-orders-confirm:execute',
    'arconte_documents:read',
  ];

  it('never removes a grant when the action catalogue is not loaded', () => {
    expect(withActionGrants(grants, [], new Set())).toEqual([...grants].sort());
  });

  it('rewrites only the catalogue actions and keeps every other grant', () => {
    const catalogue = [
      action('tool.vantios-arconte-approve:execute'),
      action('tool.vantios-orders-confirm:execute'),
    ];
    expect(
      withActionGrants(grants, catalogue, new Set(['tool.vantios-orders-confirm:execute'])),
    ).toEqual(['arconte_documents:read', 'tool.vantios-orders-confirm:execute', 'tool.vantios:execute']);
  });
});

describe('withActionGrants and the models grant (S26)', () => {
  const MODELS = 'tool.vantios-models:execute';

  it('adds and removes the models grant like an action, keeping the rest', () => {
    const base = ['orders:edit', 'tool.vantios:execute'];
    expect(withActionGrants(base, [], new Set([MODELS]))).toEqual(['orders:edit', MODELS, 'tool.vantios:execute']);
    expect(withActionGrants([...base, MODELS], [], new Set())).toEqual(['orders:edit', 'tool.vantios:execute']);
    expect(withActionGrants([...base, MODELS], [], new Set([MODELS]))).toEqual([
      'orders:edit',
      MODELS,
      'tool.vantios:execute',
    ]);
  });
});

describe('withActionGrants and the conversations grant (S27)', () => {
  const CONVERSATIONS = 'tool.vantios-conversations:execute';

  it('adds and removes the conversations grant like any other, never touching the models one', () => {
    const base = ['orders:edit', 'tool.vantios-models:execute', 'tool.vantios:execute'];
    expect(withActionGrants(base, [], new Set([CONVERSATIONS, 'tool.vantios-models:execute']))).toEqual([
      'orders:edit',
      CONVERSATIONS,
      'tool.vantios-models:execute',
      'tool.vantios:execute',
    ]);
    // Switching it off removes only it.
    expect(withActionGrants([...base, CONVERSATIONS], [], new Set(['tool.vantios-models:execute']))).toEqual([
      'orders:edit',
      'tool.vantios-models:execute',
      'tool.vantios:execute',
    ]);
  });
});

describe('withActionGrants and the knowledge grant', () => {
  const KNOWLEDGE = 'tool.vantios-knowledge:execute';

  it('is listed with a Spanish label and toggles like any other, keeping the rest', () => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === KNOWLEDGE);
    expect(listed?.description).toContain('base de conocimiento');
    const base = ['orders:edit', 'tool.vantios-models:execute', 'tool.vantios:execute'];
    expect(withActionGrants(base, [], new Set([KNOWLEDGE]))).toEqual(['orders:edit', KNOWLEDGE, 'tool.vantios:execute']);
    expect(withActionGrants([...base, KNOWLEDGE], [], new Set(['tool.vantios-models:execute']))).toEqual([
      'orders:edit',
      'tool.vantios-models:execute',
      'tool.vantios:execute',
    ]);
  });
});

describe('withActionGrants and the attachments grant (S8)', () => {
  const ATTACH = 'tool.vantios-attachments:execute';

  it('is listed in Spanish, says the organization setting is needed too, and toggles keeping the rest', () => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === ATTACH);
    expect(listed?.label).toBe('VantiOS · Adjuntar archivos');
    expect(listed?.description).toContain('si la organización permite adjuntos');
    expect(withActionGrants(['tool.vantios:execute'], [], new Set([ATTACH]))).toEqual([ATTACH, 'tool.vantios:execute']);
    expect(withActionGrants([ATTACH, 'tool.vantios:execute'], [], new Set())).toEqual(['tool.vantios:execute']);
  });
});

describe('withActionGrants and the voice grant (S8)', () => {
  const VOICE = 'tool.vantios-voice:execute';

  it('is listed in Spanish, says the audio is discarded and the setting is needed too, and toggles keeping the rest', () => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === VOICE);
    expect(listed?.label).toBe('VantiOS · Notas de voz');
    expect(listed?.description).toContain('el audio se descarta');
    expect(listed?.description).toContain('si la organización permite notas de voz');
    expect(withActionGrants(['tool.vantios:execute'], [], new Set([VOICE]))).toEqual([VOICE, 'tool.vantios:execute']);
    expect(withActionGrants([VOICE, 'tool.vantios:execute'], [], new Set())).toEqual(['tool.vantios:execute']);
  });
});

describe('withActionGrants and the read grants per app (S6)', () => {
  const READS: Array<[string, string]> = [
    ['tool.vantios-arconte-read:execute', 'Consultar Arconte'],
    ['tool.vantios-sellium-read:execute', 'Consultar Sellium'],
    ['tool.vantios-console-read:execute', 'Consultar la consola de chat'],
    ['tool.vantios-records-read:execute', 'Consultar registros'],
  ];

  it.each(READS)('%s is listed as «%s» and says it only reads what the screen already allows', (grantKey, label) => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === grantKey);
    expect(listed?.label).toBe(`VantiOS · ${label}`);
    expect(listed?.description).toContain('solo puede leer lo que el permiso de la pantalla ya permite');
  });

  it('the console grant warns that console actions need it to find conversations', () => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === 'tool.vantios-console-read:execute');
    expect(listed?.description).toContain('acciones de la consola');
  });

  it('toggles each one independently and keeps the rest', () => {
    const [arconte, sellium] = [READS[0][0], READS[1][0]];
    const base = ['orders:edit', 'tool.vantios:execute', arconte, sellium];
    expect(withActionGrants(base, [], new Set([sellium]))).toEqual(['orders:edit', sellium, 'tool.vantios:execute']);
    expect(withActionGrants(['orders:edit'], [], new Set([arconte]))).toEqual(['orders:edit', arconte]);
  });
});

describe('withActionGrants and the visual stats grant', () => {
  const VISUAL_STATS = 'tool.vantios-visual-stats:execute';

  it('is listed in Spanish and toggles cleanly keeping unrelated grants', () => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === VISUAL_STATS);
    expect(listed?.label).toBe('VantiOS · Estadísticas visuales');
    expect(listed?.description).toContain('Solo puede graficar datos');
    expect(withActionGrants(['tool.vantios:execute'], [], new Set([VISUAL_STATS]))).toEqual([
      'tool.vantios-visual-stats:execute',
      'tool.vantios:execute',
    ]);
    expect(withActionGrants([VISUAL_STATS, 'tool.vantios:execute'], [], new Set())).toEqual([
      'tool.vantios:execute',
    ]);
  });
});

describe('withActionGrants and users read/write grants', () => {
  const USERS_READ = 'tool.vantios-users-read:execute';

  it('lists users-read in Spanish with setup:manage requirement and toggles cleanly', () => {
    const listed = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === USERS_READ);
    expect(listed?.label).toBe('VantiOS · Consultar usuarios');
    expect(listed?.description).toContain('Setup');
    expect(withActionGrants(['tool.vantios:execute'], [], new Set([USERS_READ]))).toEqual([
      USERS_READ,
      'tool.vantios:execute',
    ]);
    expect(withActionGrants([USERS_READ, 'tool.vantios:execute'], [], new Set())).toEqual([
      'tool.vantios:execute',
    ]);
  });

  it('groups users write actions under Usuarios in filterVantiosRows', () => {
    const userAction = {
      key: 'users.create',
      grantKey: 'tool.vantios-users-create:execute',
      app: 'users',
      label: 'Crear usuario',
      description: 'Crea un usuario nuevo',
    } as unknown as VantiosActionDto;
    const { groups } = filterVantiosRows([userAction], 'Usuarios');
    expect(groups).toEqual([
      {
        app: 'users',
        label: 'Usuarios',
        items: [userAction],
      },
    ]);
  });
});
