import { describe, expect, it } from 'vitest';
import { setupSectionsFor } from '../sections';
import { setupNavFor } from '../nav';
import { VANTIOS_MODELS_PERMISSION } from '../vantiosSection';

const nav = (modules: string[], permissions: string[] = []) =>
  setupNavFor(setupSectionsFor(modules, permissions));
const labels = (modules: string[], permissions: string[] = []) =>
  nav(modules, permissions).map((g) => [g.LABEL, g.items.map((i) => i.LABEL)]);

describe('setupNavFor: grouping of the Setup sidebar', () => {
  it('groups a tenant with every licence by task, in the approved order', () => {
    expect(labels(['arconte', 'vantios'], [VANTIOS_MODELS_PERMISSION])).toEqual([
      ['Personas y acceso', ['Usuarios', 'Conjuntos de permisos', 'Grupos de conjuntos']],
      ['Empresa', ['Moneda']],
      ['Apps y menú', ['Apps y pestañas del menú']],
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
          'Preguntas',
          'Pantallas y exportación',
        ],
      ],
      ['VantiOS', ['General', 'Modelos', 'Consumo y topes', 'Instrucciones por cliente']],
    ]);
  });

  it('hides Arconte and VantiOS without their licence', () => {
    expect(nav([]).map((g) => g.LABEL)).toEqual([
      'Personas y acceso',
      'Empresa',
      'Apps y menú',
      'Sellium',
    ]);
  });

  it('keeps VantiOS Modelos behind its grant', () => {
    const items = (perms: string[]) =>
      nav(['vantios'], perms)
        .find((g) => g.ID === 'vantios')
        ?.items.map((i) => i.LABEL);
    expect(items([])).toEqual(['General', 'Consumo y topes', 'Instrucciones por cliente']);
    expect(items([VANTIOS_MODELS_PERMISSION])).toContain('Modelos');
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
      '/setup/arconte/preguntas',
      '/setup/arconte/pantallas',
      '/setup/administracion/vantios',
      '/setup/administracion/vantios-modelos',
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

  it('does not list the permission catalogue yet', () => {
    const all = nav(['arconte', 'vantios']).flatMap((g) => g.items.map((i) => i.LABEL));
    expect(all).not.toContain('Catálogo de permisos');
  });
});
