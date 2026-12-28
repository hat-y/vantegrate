import { describe, expect, it } from 'vitest';
import { setupSectionsFor } from '../sections';
import { setupNavFor } from '../nav';
import { matchSetupQuickFind } from '../quickFind';
import { EMAIL_MAILBOX_PERMISSION, EXTERNAL_CREDENTIALS_PERMISSION } from '../administracionSection';
import { VANTIOS_CONVERSATIONS_PERMISSION, VANTIOS_MODELS_PERMISSION } from '../vantiosSection';
import { SELLIUM_CHANNELS_GRANT } from '../permissions/featureCatalog';
import type { SetupSection } from '../types';

const nav = (modules: string[], permissions: string[] = []) =>
  setupNavFor(setupSectionsFor(modules, permissions));

function appsSection(sections: readonly SetupSection[]): SetupSection | undefined {
  return sections.find((s) => s.ID === 'aplicaciones');
}

describe('setupNavFor: grouping of the Setup sidebar', () => {
  it('groups core sections cleanly and nests product apps inside Aplicaciones', () => {
    const sections = nav(
      ['arconte', 'vantios'],
      [VANTIOS_MODELS_PERMISSION, EXTERNAL_CREDENTIALS_PERMISSION],
    );
    expect(sections.map((s) => s.LABEL)).toEqual([
      'Personas y acceso',
      'Empresa',
      'Integraciones',
      'Aplicaciones',
    ]);
    expect(
      sections
        .filter((s) => s.ID !== 'aplicaciones')
        .map((g) => [g.LABEL, g.items.map((i) => i.LABEL)]),
    ).toEqual([
      ['Personas y acceso', ['Usuarios', 'Conjuntos de permisos', 'Grupos de conjuntos']],
      ['Empresa', ['Datos de la empresa', 'Apps de la empresa']],
      ['Integraciones', ['Credenciales externas']],
    ]);

    const apps = appsSection(sections);
    expect(apps?.items.map((i) => [i.LABEL, i.HREF])).toEqual([['Consumo y topes', '/setup/aplicaciones/consumo']]);
    expect(apps?.groups?.map((g) => [g.LABEL, g.items.map((i) => i.LABEL)])).toEqual([
      [
        'Sellium',
        [
          'Carpetas y reglas',
          'Asistente del chat',
        ],
      ],
      [
        'Arconte',
        [
          'Resumen',
          'Canales y exportación',
          'Lectura y aprobación',
          'Alertas',
          'Modelo de IA',
          'Consumo y tope',
        ],
      ],
      ['VantiOS', ['Resumen', 'General', 'Modelo de IA', 'Consumo y tope', 'Instrucciones']],
    ]);
  });

  it('has the company spend for any licence that uses AI, and each app its own', () => {
    const hrefs = (modules: string[]) =>
      nav(modules)
        .flatMap((g) => [...g.items, ...(g.groups ?? []).flatMap((sub) => sub.items)])
        .map((i) => i.HREF)
        .filter((href) => href?.includes('consumo'));
    expect(hrefs(['sellium-chat'])).toEqual(['/setup/aplicaciones/consumo', '/setup/sellium/consumo']);
    expect(hrefs(['arconte'])).toEqual(['/setup/aplicaciones/consumo', '/setup/arconte/consumo']);
    expect(hrefs(['vantios'])).toEqual(['/setup/aplicaciones/consumo', '/setup/administracion/vantios-consumo']);
    // Orders alone use no AI.
    expect(hrefs(['sellium-orders'])).toEqual([]);
  });

  it('finds the spend from the Setup search', () => {
    const found = matchSetupQuickFind(nav(['arconte']), 'gasto').hits.map((h) => [h.area, h.label]);
    expect(found).toContainEqual(['Aplicaciones', 'Consumo y topes']);
    expect(found).toContainEqual(['Aplicaciones · Arconte', 'Consumo y tope']);
  });

  it('lists every VantiOS page the tenant may see inside Aplicaciones -> VantiOS', () => {
    const vantios = (perms: string[]) =>
      appsSection(nav(['vantios'], perms))
        ?.groups?.find((g) => g.ID === 'vantios')!
        .items.map((i) => i.LABEL);
    expect(vantios([VANTIOS_MODELS_PERMISSION, VANTIOS_CONVERSATIONS_PERMISSION])).toEqual([
      'Resumen',
      'General',
      'Modelo de IA',
      'Consumo y tope',
      'Instrucciones',
      'Conversaciones',
    ]);
    expect(vantios([])).not.toContain('Conversaciones');
  });

  it('hides Arconte and VantiOS without their licence while keeping Sellium under Aplicaciones', () => {
    const sections = nav([]);
    expect(sections.map((g) => g.LABEL)).toEqual([
      'Personas y acceso',
      'Empresa',
      'Aplicaciones',
    ]);
    expect(appsSection(sections)?.groups?.map((g) => g.LABEL)).toEqual(['Sellium']);
  });

  it('shows the general model of VantiOS only with the models grant', () => {
    const items = (perms: string[]) =>
      appsSection(nav(['vantios'], perms))
        ?.groups?.find((g) => g.ID === 'vantios')
        ?.items.map((i) => i.LABEL);
    expect(items([])).toEqual(['Resumen', 'General', 'Consumo y tope', 'Instrucciones']);
    expect(items([VANTIOS_MODELS_PERMISSION])).toEqual([
      'Resumen',
      'General',
      'Modelo de IA',
      'Consumo y tope',
      'Instrucciones',
    ]);
  });

  it('keeps every existing URL as the link of its item', () => {
    const hrefs = nav(['arconte', 'vantios'], [VANTIOS_MODELS_PERMISSION])
      .flatMap((g) => [...g.items, ...(g.groups ?? []).flatMap((sub) => sub.items)])
      .filter((i) => !i.COMING_SOON)
      .map((i) => i.HREF);
    expect(hrefs).toEqual([
      '/setup/administracion/users',
      '/setup/administracion/permission-sets',
      '/setup/administracion/permission-set-groups',
      '/setup/administracion/empresa',
      '/setup/administracion/navegacion',
      '/setup/aplicaciones/consumo',
      '/setup/administracion/carpetas',
      '/setup/agentes/general',
      '/setup/arconte/resumen',
      '/setup/arconte/canales',
      '/setup/arconte/lectura',
      '/setup/arconte/alertas',
      '/setup/arconte/modelo-ia',
      '/setup/arconte/consumo',
      '/setup/administracion/vantios-resumen',
      '/setup/administracion/vantios',
      '/setup/administracion/vantios-modelo',
      '/setup/administracion/vantios-consumo',
      '/setup/administracion/vantios-instrucciones',
    ]);
  });

  it('has no «Próximamente» row: the menu only lists what works', () => {
    expect(
      nav([])
        .flatMap((g) => [...g.items, ...(g.groups ?? []).flatMap((sub) => sub.items)])
        .filter((i) => i.COMING_SOON),
    ).toEqual([]);
  });

  it('lists Personas y acceso without the permission catalogue', () => {
    const personas = nav([]).find((g) => g.ID === 'personas');
    expect(personas?.items.map((i) => i.ID)).toEqual([
      'users',
      'permission-sets',
      'permission-set-groups',
    ]);
  });

  it('no longer says the menu tabs define the tabs of the permission sets', () => {
    const hints = nav([])
      .flatMap((g) => [...g.items, ...(g.groups ?? []).flatMap((sub) => sub.items)])
      .map((i) => `${i.HINT ?? ''} ${i.DESCRIPTION ?? ''}`);
    expect(hints.join(' ')).not.toContain('pestañas existen');
  });
});

describe('setupNavFor: Credenciales externas', () => {
  it('shows only with the grant, in its own Integraciones group, linking to its page', () => {
    const groups = (perms: string[]) => nav([], perms).map((g) => g.ID);
    expect(groups([])).not.toContain('integraciones');
    expect(groups([VANTIOS_MODELS_PERMISSION])).not.toContain('integraciones');
    const group = nav([], [EXTERNAL_CREDENTIALS_PERMISSION]).find((g) => g.ID === 'integraciones');
    expect(group?.items.map((i) => [i.LABEL, i.HREF])).toEqual([
      ['Credenciales externas', '/setup/administracion/credenciales-externas'],
    ]);
  });

  it('needs no module licence', () => {
    expect(nav([], [EXTERNAL_CREDENTIALS_PERMISSION]).some((g) => g.ID === 'integraciones')).toBe(
      true,
    );
  });
});

describe('setupNavFor: Correo', () => {
  const integraciones = (perms: string[]) =>
    nav([], perms).find((g) => g.ID === 'integraciones');

  it('is hidden without the grant, and the grant of another integration does not show it', () => {
    expect(integraciones([])).toBeUndefined();
    expect(integraciones([EXTERNAL_CREDENTIALS_PERMISSION])?.items.map((i) => i.LABEL)).toEqual([
      'Credenciales externas',
    ]);
  });

  it('shows in Integraciones with the grant, with no module licence, linking to its page', () => {
    expect(integraciones([EMAIL_MAILBOX_PERMISSION])?.items.map((i) => [i.LABEL, i.HREF])).toEqual([
      ['Correo', '/setup/administracion/correo'],
    ]);
    expect(
      integraciones([EXTERNAL_CREDENTIALS_PERMISSION, EMAIL_MAILBOX_PERMISSION])?.items.map(
        (i) => i.LABEL,
      ),
    ).toEqual(['Credenciales externas', 'Correo']);
  });

  it('is found by Quick Find only with the grant', () => {
    const find = (perms: string[]) =>
      matchSetupQuickFind(nav([], perms), 'correo').hits.map((h) => h.href);
    expect(find([])).not.toContain('/setup/administracion/correo');
    expect(find([EMAIL_MAILBOX_PERMISSION])).toContain('/setup/administracion/correo');
  });
});

describe('setupNavFor: Modelo de IA of Arconte and of Sellium (S13)', () => {
  const entry = (modules: string[], perms: string[], group: string) =>
    appsSection(nav(modules, perms))
      ?.groups?.find((g) => g.ID === group)
      ?.items.find((i) => i.ID === 'modelo-ia');

  it('shows in the Setup of each licensed app, with the VantiOS licence and the models grant, linking to its page', () => {
    const all = ['arconte', 'sellium-chat', 'vantios'];
    expect(entry(all, [VANTIOS_MODELS_PERMISSION], 'arconte')?.HREF).toBe('/setup/arconte/modelo-ia');
    expect(entry(all, [VANTIOS_MODELS_PERMISSION], 'sellium')?.HREF).toBe('/setup/sellium/modelo-ia');
    expect(entry(['sellium-orders', 'vantios'], [VANTIOS_MODELS_PERMISSION], 'sellium')).toBeTruthy();
  });

  it('matches both Sellium and Arconte Modelo de IA without Quick Find key collision', () => {
    const all = ['arconte', 'sellium-chat', 'vantios'];
    const match = matchSetupQuickFind(nav(all, [VANTIOS_MODELS_PERMISSION]), 'modelo');
    expect(match.hits.map((h) => h.href)).toEqual([
      '/setup/sellium/modelo-ia',
      '/setup/arconte/modelo-ia',
      '/setup/administracion/vantios-modelo',
    ]);
    expect(match.matchedItemKeys.has('aplicaciones/sellium/modelo-ia')).toBe(true);
    expect(match.matchedItemKeys.has('aplicaciones/arconte/modelo-ia')).toBe(true);
  });

  it('is not there without the models grant (only administrators), without the VantiOS licence, or without the app', () => {
    const all = ['arconte', 'sellium-chat', 'vantios'];
    for (const group of ['arconte', 'sellium']) {
      expect(entry(all, [], group)).toBeUndefined();
      expect(entry(['arconte', 'sellium-chat'], [VANTIOS_MODELS_PERMISSION], group)).toBeUndefined();
    }
    expect(entry(['sellium-chat', 'vantios'], [VANTIOS_MODELS_PERMISSION], 'arconte')).toBeUndefined();
    expect(entry(['arconte', 'vantios'], [VANTIOS_MODELS_PERMISSION], 'sellium')).toBeUndefined();
    const sections = setupSectionsFor(['arconte', 'sellium-chat', 'vantios'], []);
    expect(JSON.stringify(sections.find((s) => s.ID === 'sellium'))).not.toContain('modelo-ia');
    expect(JSON.stringify(sections.find((s) => s.ID === 'arconte'))).not.toContain('modelo-ia');
  });
});

describe('setupNavFor: what each account can reach does not depend on how the menu is grouped', () => {
  const reachable = (modules: string[], permissions: string[]) =>
    nav(modules, permissions)
      .flatMap((g) => [...g.items, ...(g.groups ?? []).flatMap((sub) => sub.items)])
      .filter((i) => !i.COMING_SOON)
      .map((i) => i.HREF)
      .sort();

  it('an administrator with every licence and grant', () => {
    expect(
      reachable(
        ['sellium-chat', 'sellium-orders', 'arconte', 'vantios'],
        [
          EXTERNAL_CREDENTIALS_PERMISSION,
          EMAIL_MAILBOX_PERMISSION,
          SELLIUM_CHANNELS_GRANT,
          VANTIOS_MODELS_PERMISSION,
          VANTIOS_CONVERSATIONS_PERMISSION,
        ],
      ),
    ).toEqual([
      '/setup/administracion/carpetas',
      '/setup/administracion/correo',
      '/setup/administracion/credenciales-externas',
      '/setup/administracion/empresa',
      '/setup/administracion/navegacion',
      '/setup/administracion/permission-set-groups',
      '/setup/administracion/permission-sets',
      '/setup/administracion/users',
      '/setup/administracion/vantios',
      '/setup/administracion/vantios-consumo',
      '/setup/administracion/vantios-conversaciones',
      '/setup/administracion/vantios-instrucciones',
      '/setup/administracion/vantios-modelo',
      '/setup/administracion/vantios-resumen',
      '/setup/agentes/general',
      '/setup/aplicaciones/consumo',
      '/setup/arconte/alertas',
      '/setup/arconte/canales',
      '/setup/arconte/consumo',
      '/setup/arconte/lectura',
      '/setup/arconte/modelo-ia',
      '/setup/arconte/resumen',
      '/setup/sellium/canales',
      '/setup/sellium/consumo',
      '/setup/sellium/modelo-ia',
      '/setup/sellium/resumen',
    ]);
  });

  it('an account with no extra grant and only Sellium', () => {
    expect(reachable(['sellium-chat'], [])).toEqual([
      '/setup/administracion/carpetas',
      '/setup/administracion/empresa',
      '/setup/administracion/navegacion',
      '/setup/administracion/permission-set-groups',
      '/setup/administracion/permission-sets',
      '/setup/administracion/users',
      '/setup/agentes/general',
      '/setup/aplicaciones/consumo',
      '/setup/sellium/consumo',
      '/setup/sellium/resumen',
    ]);
  });
});

describe('setupNavFor: Canales (S31)', () => {
  const hrefs = (modules: string[], perms: string[]) =>
    nav(modules, perms)
      .flatMap((g) => [...g.items, ...(g.groups ?? []).flatMap((sub) => sub.items)])
      .map((i) => i.HREF);

  it('needs its grant and the Sellium chat licence', () => {
    expect(hrefs(['sellium-chat'], [SELLIUM_CHANNELS_GRANT])).toContain('/setup/sellium/canales');
    expect(hrefs(['sellium-chat'], [])).not.toContain('/setup/sellium/canales');
    expect(hrefs(['sellium-orders'], [SELLIUM_CHANNELS_GRANT])).not.toContain('/setup/sellium/canales');
  });
});
