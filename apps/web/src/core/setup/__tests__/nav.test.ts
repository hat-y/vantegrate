import { describe, expect, it } from 'vitest';
import { setupSectionsFor } from '../sections';
import { setupNavFor } from '../nav';
import { EXTERNAL_CREDENTIALS_PERMISSION } from '../administracionSection';
import { VANTIOS_CONVERSATIONS_PERMISSION, VANTIOS_MODELS_PERMISSION } from '../vantiosSection';

const nav = (modules: string[], permissions: string[] = []) =>
  setupNavFor(setupSectionsFor(modules, permissions));
const labels = (modules: string[], permissions: string[] = []) =>
  nav(modules, permissions).map((g) => [g.LABEL, g.items.map((i) => i.LABEL)]);

describe('setupNavFor: grouping of the Setup sidebar', () => {
  it('groups a tenant with every licence by task, in the approved order', () => {
    expect(labels(['arconte', 'vantios'], [VANTIOS_MODELS_PERMISSION, EXTERNAL_CREDENTIALS_PERMISSION])).toEqual([
      ['Personas y acceso', ['Usuarios', 'Conjuntos de permisos', 'Grupos de conjuntos']],
      ['Empresa', ['Moneda']],
      ['Apps y menú', ['Apps y pestañas del menú']],
      ['Integraciones', ['Credenciales externas']],
      [
        'Sellium',
        [
          'Carpetas y reglas',
          'Asistente del chat',
          'Modelos de lenguaje',
          'Plantillas de prompt',
          'Herramientas',
        ],
      ],
      [
        'Arconte',
        [
          'Canales de ingreso',
          'Código fiscal del documento',
          'Lectura y aprobación',
          'Alertas',
          'Pantallas y exportación',
        ],
      ],
      ['VantiOS', ['General', 'Consumo y topes', 'Instrucciones por cliente']],
    ]);
  });

  it('lists every VantiOS page the tenant may see, including Conversaciones with its grant', () => {
    const vantios = (perms: string[]) =>
      nav(['vantios'], perms).find((g) => g.ID === 'vantios')!.items.map((i) => i.LABEL);
    expect(vantios([VANTIOS_MODELS_PERMISSION, VANTIOS_CONVERSATIONS_PERMISSION])).toEqual([
      'General',
      'Consumo y topes',
      'Instrucciones por cliente',
      'Conversaciones',
    ]);
    expect(vantios([])).not.toContain('Conversaciones');
  });

  it('hides Arconte and VantiOS without their licence', () => {
    expect(nav([]).map((g) => g.LABEL)).toEqual([
      'Personas y acceso',
      'Empresa',
      'Apps y menú',
      'Sellium',
    ]);
  });

  it('has no VantiOS Modelos entry, with or without its grant: it lives inside Consumo y topes', () => {
    const items = (perms: string[]) =>
      nav(['vantios'], perms)
        .find((g) => g.ID === 'vantios')
        ?.items.map((i) => i.LABEL);
    expect(items([])).toEqual(['General', 'Consumo y topes', 'Instrucciones por cliente']);
    expect(items([VANTIOS_MODELS_PERMISSION])).toEqual(['General', 'Consumo y topes', 'Instrucciones por cliente']);
  });

  it('keeps every existing URL as the link of its item', () => {
    const hrefs = nav(['arconte', 'vantios'], [VANTIOS_MODELS_PERMISSION])
      .flatMap((g) => g.items)
      .filter((i) => !i.COMING_SOON)
      .map((i) => i.HREF);
    expect(hrefs).toEqual([
      '/setup/administracion/users',
      '/setup/administracion/permission-sets',
      '/setup/administracion/permission-set-groups',
      '/setup/administracion/moneda',
      '/setup/administracion/navegacion',
      '/setup/administracion/carpetas',
      '/setup/agentes/general',
      '/setup/arconte/canales',
      '/setup/arconte/fiscal',
      '/setup/arconte/lectura',
      '/setup/arconte/alertas',
      '/setup/arconte/pantallas',
      '/setup/administracion/vantios',
      '/setup/administracion/vantios-consumo',
      '/setup/administracion/vantios-instrucciones',
    ]);
  });

  it('shows the three Agentes stubs as Próximamente rows with no link', () => {
    const soon = nav([]).flatMap((g) => g.items).filter((i) => i.COMING_SOON);
    expect(soon.map((i) => i.LABEL)).toEqual([
      'Modelos de lenguaje',
      'Plantillas de prompt',
      'Herramientas',
    ]);
    expect(soon.every((i) => i.HREF === undefined)).toBe(true);
  });

  it('lists Personas y acceso without the permission catalogue', () => {
    const personas = nav([]).find((g) => g.ID === 'personas');
    expect(personas?.items.map((i) => i.ID)).toEqual(['users', 'permission-sets', 'permission-set-groups']);
  });

  it('no longer says the menu tabs define the tabs of the permission sets', () => {
    const hints = nav([]).flatMap((g) => g.items).map((i) => `${i.HINT ?? ''} ${i.DESCRIPTION ?? ''}`);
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
    expect(nav([], [EXTERNAL_CREDENTIALS_PERMISSION]).some((g) => g.ID === 'integraciones')).toBe(true);
  });
});
