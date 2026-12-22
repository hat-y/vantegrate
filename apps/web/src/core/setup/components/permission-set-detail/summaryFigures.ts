/** The figures and the «can / cannot» lines of the summary of a set, all derived from the draft. */
import type { SummaryLine } from '../../users/summary';
import { summarize } from '../../users/summary';
import type { Abilities } from '../abilities/model';
import { SETUP_APP, type AppEntry } from './catalogue';
import { lowerFirst } from '../permission-set-groups/grantPhrase';
import { entryOf } from './controls';

export type Share = { have: number; of: number; names: string };

export type SetFigures = {
  data: Share;
  apps: Share;
  sensitive: { total: number; hint: string };
  can: SummaryLine[];
  cannot: SummaryLine[];
};

const list = (names: string[]) => {
  if (names.length > 3) return `${names.slice(0, 2).join(', ')} y ${names.length - 2} más`;
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`;
};

export function setFigures(abilities: Abilities, apps: ReadonlyArray<AppEntry>, grants: ReadonlyArray<string>): SetFigures {
  const held = new Set(grants);
  const { objects } = abilities;
  const seen = objects.filter((o) => o.can.has('read'));
  const unseen = objects.filter((o) => !o.can.has('read'));

  const real = apps.filter((a) => a.id !== SETUP_APP);
  // An app with screens is open through them: an action shared with another app does not open it.
  const used = real.filter((app) => {
    const tabs = app.screens.flatMap((s) => s.tab ?? []);
    return tabs.length > 0 ? tabs.some((t) => entryOf(grants, t) !== 'no') : app.actions.some((a) => held.has(a.key));
  });

  const deletes = objects.filter((o) => o.can.has('delete')).length;
  const others = objects.filter((o) => o.can.has('view_all') || o.can.has('modify_all')).length;
  const actions = new Set(apps.flatMap((a) => a.actions.filter((x) => x.sensitive && held.has(x.key)).map((x) => x.key)))
    .size;
  const perms = ['delete', 'view_all', 'modify_all'] as const;
  const total = actions + objects.reduce((n, o) => n + perms.filter((p) => o.can.has(p)).length, 0);

  const lines = summarize(abilities, real.map((a) => a.label));
  const cannot: SummaryLine[] = [];
  if (deletes === 0 && objects.length > 0) cannot.push({ allowed: false, title: 'Eliminar datos' });
  if (others === 0 && seen.length > 0) {
    cannot.push({ allowed: false, title: 'Ver los datos de otras personas', detail: 'Solo ve los suyos' });
  }
  cannot.push(...lines.filter((l) => !l.allowed).map((l) => ({ ...l, title: l.title.replace(/^No entra a/, 'Entrar a') })));

  return {
    data: {
      have: seen.length,
      of: objects.length,
      names: unseen.length === 0 ? 'Ve todos' : `No ve ${list(unseen.map((o) => lowerFirst(o.label)))}`,
    },
    apps: { have: used.length, of: real.length, names: list(used.map((a) => a.label)) || 'Ninguna' },
    sensitive: {
      total,
      hint:
        total === 0
          ? 'Ninguno'
          : [
              deletes ? `Elimina en ${deletes}` : null,
              others ? `ve los de todos en ${others}` : null,
              actions ? `${actions} en acciones` : null,
            ]
              .filter(Boolean)
              .join(' · '),
    },
    can: lines.filter((l) => l.allowed),
    cannot,
  };
}
