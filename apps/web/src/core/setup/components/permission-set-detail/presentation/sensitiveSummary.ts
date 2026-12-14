import { PERM_PHRASE, type Summary } from '../model';

export type SensitiveTarget = 'datos' | 'apps';
export type SensitiveSentences = { sentences: string[]; target: SensitiveTarget | null };

type Kind = 'delete' | 'view_all' | 'modify_all';
const KIND_OF_PHRASE = new Map<string, Kind>([
  [PERM_PHRASE.delete, 'delete'],
  [PERM_PHRASE.view_all, 'view_all'],
  [PERM_PHRASE.modify_all, 'modify_all'],
]);

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

function kindsPhrase(kinds: Set<Kind>): string {
  const out: string[] = [];
  if (kinds.has('delete')) out.push('borrar registros');
  if (kinds.has('view_all') && kinds.has('modify_all')) out.push('ver o modificar los de otras personas');
  else if (kinds.has('view_all')) out.push('ver los de otras personas');
  else if (kinds.has('modify_all')) out.push('modificar los de otras personas');
  return out.join(' y ');
}

/**
 * The sensitive permissions of the summary in a few short sentences grouped by kind (delete, see or
 * change other people's records), one per set of objects that share the same kinds, plus the VantiOS
 * actions that cannot be undone. Presentation only: it reads what `buildSummary` already decided.
 */
export function sensitiveSentences(summary: Summary): SensitiveSentences {
  const byObject = new Map<string, Set<Kind>>();
  const irreversible: string[] = [];
  const byApp = new Map<string, string[]>();
  for (const line of summary.can) {
    for (const part of line.parts) {
      if (!part.sensitive) continue;
      const kind = KIND_OF_PHRASE.get(part.text);
      if (kind) {
        const set = byObject.get(line.title) ?? new Set<Kind>();
        set.add(kind);
        byObject.set(line.title, set);
      } else if (line.title === 'VantiOS') {
        irreversible.push(part.text);
      } else {
        byApp.set(line.title, [...(byApp.get(line.title) ?? []), part.text]);
      }
    }
  }

  const groups = new Map<string, { phrase: string; objects: string[] }>();
  for (const [object, kinds] of byObject) {
    const phrase = kindsPhrase(kinds);
    const group = groups.get(phrase) ?? { phrase, objects: [] };
    group.objects.push(object);
    groups.set(phrase, group);
  }
  const sentences = [...groups.values()].map((g) => `Puede ${g.phrase} en ${joinNames(g.objects)}.`);
  for (const [app, names] of byApp) sentences.push(`En ${app} puede ${joinNames(names)}.`);
  if (irreversible.length > 0) {
    sentences.push(`En VantiOS puede hacer acciones que no se pueden deshacer: ${irreversible.join(', ')}.`);
  }
  const target: SensitiveTarget | null = byObject.size > 0 ? 'datos' : irreversible.length > 0 || byApp.size > 0 ? 'apps' : null;
  return { sentences, target };
}
