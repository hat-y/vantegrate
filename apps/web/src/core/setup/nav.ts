import type { SetupGroup, SetupItem, SetupSection } from './types';
import { VANTIOS_SETUP_GROUP } from './vantiosSection';

/** An existing registry item (`<section>/<item>`) shown in the sidebar, with the task-first copy. */
interface NavEntry {
  ref: string;
  label?: string;
  description?: string;
  hint?: string;
  keywords?: string;
}

interface NavGroupSpec {
  ID: string;
  LABEL: string;
  entries: NavEntry[];
}

const NAV: NavGroupSpec[] = [
  {
    ID: 'personas',
    LABEL: 'Personas y acceso',
    entries: [
      {
        ref: 'administracion/users',
        keywords: 'invitar persona alta correo contraseña enlace baja',
      },
      {
        ref: 'administracion/permission-sets',
        label: 'Conjuntos de permisos',
        keywords: 'rol permisos acceso clonar',
      },
      {
        ref: 'administracion/permission-set-groups',
        label: 'Grupos de conjuntos',
        keywords: 'equipo grupo excepción',
      },
    ],
  },
  {
    ID: 'empresa',
    LABEL: 'Empresa',
    entries: [
      {
        ref: 'administracion/empresa',
        label: 'Datos de la empresa',
        keywords: 'empresa nombre logo marca cuit razon social contacto zona horaria',
      },
      {
        ref: 'administracion/navegacion',
        keywords: 'mostrar pestaña pantalla menú orden nombre contratada',
      },
    ],
  },
  {
    ID: 'integraciones',
    LABEL: 'Integraciones',
    entries: [
      {
        ref: 'administracion/credenciales-externas',
        keywords: 'clave api key openrouter secreto token ia',
      },
      {
        ref: 'administracion/correo',
        keywords: 'email casilla mail reenvío alias adjuntos facturas arconte bandeja',
      },
    ],
  },
];

const APP_NAV: NavGroupSpec[] = [
  {
    ID: 'sellium',
    LABEL: 'Sellium',
    entries: [
      { ref: 'sellium/resumen' },
      { ref: 'sellium/canales' },
      {
        ref: 'administracion/carpetas',
        label: 'Carpetas y reglas',
        description:
          'Las conversaciones nuevas se acomodan solas según estas reglas, de arriba hacia abajo.',
        keywords: 'chat consola conversaciones bandeja',
      },
      {
        ref: 'agentes/general',
        label: 'Asistente del chat',
        description:
          'Responde primero y pasa la conversación a una persona cuando hace falta.',
        keywords: 'bot prompt chat',
      },
      { ref: 'sellium/modelo-ia' },
      { ref: 'sellium/consumo' },
    ],
  },
  {
    ID: 'arconte',
    LABEL: 'Arconte',
    entries: ['resumen', 'canales', 'lectura', 'alertas', 'modelo-ia', 'consumo'].map((id) => ({
      ref: `arconte/${id}`,
    })),
  },
  {
    ID: 'vantios',
    LABEL: 'VantiOS',
    // Every VantiOS page, in its own order: a page added there shows up here (gated by its permission).
    entries: VANTIOS_SETUP_GROUP.items.map((item) => ({ ref: `administracion/${item.ID}` })),
  },
];

function resolveGroupItems(
  entries: readonly NavEntry[],
  leaves: ReadonlyMap<string, SetupItem>,
): SetupItem[] {
  const items: SetupItem[] = [];
  for (const entry of entries) {
    const leaf = leaves.get(entry.ref);
    if (!leaf) continue;
    items.push({
      ...leaf,
      LABEL: entry.label ?? leaf.LABEL,
      DESCRIPTION: entry.description ?? leaf.DESCRIPTION,
      HINT: entry.hint,
      KEYWORDS: entry.keywords ?? leaf.KEYWORDS,
    });
  }
  return items;
}

function leafIndex(sections: readonly SetupSection[]): Map<string, SetupItem> {
  const index = new Map<string, SetupItem>();
  for (const section of sections) {
    const leaves = [...section.items, ...(section.groups ?? []).flatMap((g) => g.items)];
    for (const item of leaves) {
      index.set(`${section.ID}/${item.ID}`, {
        ...item,
        HREF: item.HREF ?? `/setup/${section.ID}/${item.ID}`,
      });
    }
  }
  return index;
}

/**
 * The sidebar, home and Quick Find view of Setup: the visible registry sections (already filtered by
 * licence and grant, see `setupSectionsFor`) regrouped by task, with product applications nested
 * under the collapsible `Aplicaciones` parent section and Laboratorio as an area of its own. Items keep their real URL in `HREF`.
 */
export function setupNavFor(sections: readonly SetupSection[]): SetupSection[] {
  const leaves = leafIndex(sections);
  const out: SetupSection[] = [];
  for (const group of NAV) {
    const items = resolveGroupItems(group.entries, leaves);
    if (items.length > 0) out.push({ ID: group.ID, LABEL: group.LABEL, items });
  }
  const appGroups: SetupGroup[] = [];
  for (const app of APP_NAV) {
    const items = resolveGroupItems(app.entries, leaves);
    if (items.length > 0) appGroups.push({ ID: app.ID, LABEL: app.LABEL, items });
  }
  const appPages = resolveGroupItems([{ ref: 'aplicaciones/consumo' }], leaves);
  if (appGroups.length > 0 || appPages.length > 0) {
    out.push({
      ID: 'aplicaciones',
      LABEL: 'Aplicaciones',
      items: appPages,
      groups: appGroups,
    });
  }
  const laboratory = resolveGroupItems([{ ref: 'laboratorio/agentes' }, { ref: 'laboratorio/ajustes' }], leaves);
  if (laboratory.length > 0) out.push({ ID: 'laboratorio', LABEL: 'Laboratorio', items: laboratory });
  return out;
}
