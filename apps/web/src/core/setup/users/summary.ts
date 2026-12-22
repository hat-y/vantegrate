import { APP_WIDE, SETUP_ROW, type Abilities, type ObjectAbility } from '../components/abilities/model';

/** One sentence of «Qué puede hacer»: `allowed` false is something the person cannot get into. */
export type SummaryLine = { allowed: boolean; title: string; detail?: string };

const MAX_NAMES = 4;

export function joinNames(names: string[]): string {
  const shown = names.length > MAX_NAMES ? [...names.slice(0, MAX_NAMES - 1), `${names.length - MAX_NAMES + 1} más`] : names;
  return shown.length < 2 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} y ${shown.at(-1)}`;
}

const VERBS = [
  ['read', 'ver'],
  ['create', 'crear'],
  ['edit', 'editar'],
  ['delete', 'eliminar'],
] as const;

const lowerFirst = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);

const PRESENT: Record<(typeof VERBS)[number][1], string> = { ver: 've', crear: 'crea', editar: 'edita', eliminar: 'elimina' };

function objectLines(objects: ReadonlyArray<ObjectAbility>): SummaryLine[] {
  const groups = new Map<string, { title: string; detail?: string; names: string[] }>();
  for (const { label, can } of objects) {
    if (can.size === 0) continue;
    const verbs = joinNames(VERBS.filter(([action]) => can.has(action)).map(([, verb]) => PRESENT[verb]));
    // Without one of these it can neither list nor change anything of it.
    if (!verbs) continue;
    const others = can.has('view_all') || can.has('modify_all');
    const limit = can.has('modify_all') ? null : !can.has('create') && !can.has('edit') && !can.has('delete') ? 'cambiarlos' : can.has('delete') ? null : 'eliminarlos';
    const detail = [limit ? `No puede ${limit}` : null, others ? 'Incluye los de otras personas' : null].filter(Boolean).join('. ');
    const title = verbs.charAt(0).toUpperCase() + verbs.slice(1);
    const key = `${title}|${detail}`;
    const group = groups.get(key) ?? { title, detail: detail || undefined, names: [] };
    group.names.push(label);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ title, detail, names }) => ({
    allowed: true,
    title: `${title}: ${joinNames(names)}`,
    detail,
  }));
}

/**
 * The effective abilities in a few plain lines: the data first, then each app of the company
 * (`apps`, by label). An app is said to be closed when nothing of it opens, whatever is held inside.
 * The records of its object screens still open by link when the object has a record page, and the
 * line says which do and which need the app.
 */
export function summarize({ objects, screens }: Abilities, apps: ReadonlyArray<string>): SummaryLine[] {
  const entered: SummaryLine[] = [];
  const closed: SummaryLine[] = [];
  for (const app of new Set([...apps, ...screens.map((s) => s.app)])) {
    const mine = screens.filter((s) => s.app === app);
    const open = mine.filter((s) => s.access === 'menu' || s.access === 'open');
    const actions = mine.filter((s) => s.access !== 'closed').flatMap((s) => s.actions.map((a) => a.label));
    const setup = mine.find((s) => s.id === SETUP_ROW);
    if (open.length === 0 && actions.length === 0) {
      const read = mine.filter((s) => s.records);
      const byLink = read.filter((s) => !s.noPage).map((s) => lowerFirst(s.name));
      const needApp = read.filter((s) => s.noPage).map((s) => lowerFirst(s.name));
      // What else waits for the app: everything that is not a screen of an object.
      const stuck = mine.some((s) => s.records === undefined);
      if (read.length > 0) {
        const detail = [
          byLink.length > 0 ? `Abre ${joinNames(byLink)} con un enlace` : null,
          needApp.length > 0 ? `Para ver ${joinNames(needApp)} hace falta la app` : null,
          stuck ? 'Lo demás de adentro no lo puede usar' : null,
        ];
        closed.push({ allowed: false, title: `No ve la app ${app}`, detail: detail.filter(Boolean).join('. ') });
        continue;
      }
      const inside = setup
        ? `Para usar ${joinNames(setup.actions.map((a) => a.label))} hace falta «Administrar Configuración»`
        : 'Tiene permisos adentro que así no puede usar';
      closed.push({ allowed: false, title: `No entra a ${app}`, detail: stuck ? inside : undefined });
      continue;
    }
    const names = [...open.filter((s) => s.name !== APP_WIDE).map((s) => s.name), ...actions];
    entered.push({
      allowed: true,
      title: open.length === 0 ? app : setup ? `Administra ${app}` : `Usa ${app}`,
      detail: names.length > 0 ? joinNames(names) : undefined,
    });
  }
  return [...objectLines(objects), ...entered, ...closed];
}
