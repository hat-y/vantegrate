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

/** A row that does not exist yet: visible as «Próximamente», never a link or a search result. */
interface SoonEntry {
  soon: string;
  label: string;
  description: string;
}

interface NavGroupSpec {
  ID: string;
  LABEL: string;
  entries: (NavEntry | SoonEntry)[];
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
        ref: 'administracion/moneda',
        label: 'Moneda',
        keywords: 'pesos dólares ARS USD importes',
      },
    ],
  },
  {
    ID: 'apps',
    LABEL: 'Apps y menú',
    entries: [
      {
        ref: 'administracion/navegacion',
        label: 'Apps y pestañas del menú',
        keywords: 'ocultar mostrar pestaña menú',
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
      {
        soon: 'modelos',
        label: 'Modelos de lenguaje',
        description: 'Qué modelo de IA usa cada agente y sus parámetros.',
      },
      {
        soon: 'plantillas',
        label: 'Plantillas de prompt',
        description: 'Plantillas pre-armadas como punto de partida para un agente.',
      },
      {
        soon: 'herramientas',
        label: 'Herramientas',
        description: 'Funciones que los agentes pueden invocar durante una conversación.',
      },
    ],
  },
  {
    ID: 'arconte',
    LABEL: 'Arconte',
    entries: ['canales', 'fiscal', 'lectura', 'alertas', 'pantallas', 'modelo-ia'].map((id) => ({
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
  entries: readonly (NavEntry | SoonEntry)[],
  leaves: ReadonlyMap<string, SetupItem>,
): SetupItem[] {
  const items: SetupItem[] = [];
  for (const entry of entries) {
    if ('soon' in entry) {
      items.push({
        ID: entry.soon,
        LABEL: entry.label,
        DESCRIPTION: entry.description,
        COMING_SOON: true,
      });
      continue;
    }
    const leaf = leaves.get(entry.ref);
    if (!leaf) continue;
    items.push({
      ...leaf,
      LABEL: entry.label ?? leaf.LABEL,
      DESCRIPTION: entry.description ?? leaf.DESCRIPTION,
      HINT: entry.hint,
      KEYWORDS: entry.keywords,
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
 * under the collapsible `Aplicaciones` parent section. Items keep their real URL in `HREF`.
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
  if (appGroups.length > 0) {
    out.push({
      ID: 'aplicaciones',
      LABEL: 'Aplicaciones',
      items: [],
      groups: appGroups,
    });
  }
  return out;
}
