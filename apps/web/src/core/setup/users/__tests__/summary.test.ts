import { describe, expect, it } from 'vitest';
import type { Abilities, ObjectAbility } from '../../components/abilities/model';
import { summarize } from '../summary';

type Action = ObjectAbility['can'] extends ReadonlySet<infer A> ? A : never;

const lines = (...can: Action[]) => {
  const objects: ObjectAbility[] = [{ resource: 'order', label: 'Pedidos', level: '', can: new Set(can) }];
  return summarize({ objects, screens: [] } as unknown as Abilities, []);
};

describe('What a person can do, in a sentence', () => {
  it('says what is missing only when it is', () => {
    expect(lines('read')[0]).toMatchObject({ title: 'Ve: Pedidos', detail: 'No puede cambiarlos' });
    expect(lines('read', 'create', 'edit')[0]).toMatchObject({ title: 'Ve, crea y edita: Pedidos', detail: 'No puede eliminarlos' });
    expect(lines('read', 'create', 'edit', 'delete')[0].detail).toBeUndefined();
  });

  it('never says they cannot change records they can modify for everyone', () => {
    expect(lines('read', 'view_all', 'modify_all')[0].detail).toBe('Incluye los de otras personas');
  });

  it('names the apps they do not enter', () => {
    expect(summarize({ objects: [], screens: [] } as unknown as Abilities, ['Arconte'])).toEqual([
      { allowed: false, title: 'No entra a Arconte' },
    ]);
  });
});
