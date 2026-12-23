// How the tests read the screen of a group: it has the tabs of a set, so asking for a section opens the
// tab that holds it, as a person would.
import { fireEvent, screen, within } from '@testing-library/react';

const TAB_OF: Record<string, RegExp> = {
  'Qué puede hacer': /^Resumen/,
  'Datos del grupo': /^Resumen/,
  'Conjuntos incluidos': /^Conjuntos/,
  Excepciones: /^Conjuntos/,
  Personas: /^Personas/,
};

export const section = (name: string): HTMLElement => {
  if (!screen.queryByRole('region', { name })) fireEvent.click(screen.getByRole('tab', { name: TAB_OF[name] }));
  return screen.getByRole('region', { name });
};

/** The grid «Permisos sobre los datos» as sentences: «Pedidos · ver, eliminar», only what is allowed. */
export function gridLines(root: HTMLElement): string[] {
  const table = within(root).queryByRole('table', { name: 'Permisos sobre los datos' });
  if (!table) return [];
  const [head, ...rows] = within(table).getAllByRole('row');
  const names = within(head).getAllByRole('columnheader').slice(1).map((h) => (h.textContent ?? '').toLowerCase());
  return rows.flatMap((row) => {
    const allowed = within(row)
      .getAllByRole('cell')
      .flatMap((cell, i) => ((cell.textContent ?? '').startsWith('Sí') ? [names[i]] : []));
    return allowed.length > 0 ? [`${within(row).getByRole('rowheader').textContent} · ${allowed.join(', ')}`] : [];
  });
}

/** What the group can do, and what its exceptions take away. */
export const resultItems = (): string[] => {
  const detail = within(section('Qué puede hacer')).queryByRole('button', { name: 'Ver detalle' });
  if (detail) fireEvent.click(detail);
  const root = section('Qué puede hacer');
  return [...gridLines(root), ...within(root).queryAllByRole('listitem').map((li) => li.textContent ?? '')];
};

const sets = () => fireEvent.click(screen.getByRole('tab', { name: /^Conjuntos/ }));

/** Picks an item of the «···» of a row. */
export const rowAction = (row: string, action: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Acciones de «${row}»` }));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
};

export const addSet = (label: string) => {
  sets();
  const old = screen.queryByLabelText('Conjunto para agregar') as HTMLSelectElement | null;
  if (old) {
    fireEvent.change(old, { target: { value: [...old.options].find((o) => o.text === label)!.value } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar conjunto' }));
    return;
  }
  fireEvent.click(screen.getByRole('button', { name: 'Agregar conjunto' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Agregar conjunto' }));
  fireEvent.click(dialog.getByRole('radio', { name: new RegExp(`^${label}`) }));
  fireEvent.click(dialog.getByRole('button', { name: 'Agregar' }));
};

export const removeSet = (label: string) => {
  sets();
  const old = screen.queryByRole('button', { name: `Quitar «${label}» del grupo` });
  if (old) fireEvent.click(old);
  else rowAction(label, 'Quitar del grupo');
};

export const addException = (key: string) => {
  sets();
  const old = screen.queryByLabelText('Permiso que quitan');
  if (!old) fireEvent.click(screen.getByRole('button', { name: 'Agregar excepción' }));
  const root = old ? screen : within(screen.getByRole('dialog', { name: 'Agregar excepción' }));
  fireEvent.change(old ?? root.getByLabelText('Qué le quitás'), { target: { value: key } });
  fireEvent.click(root.getByRole('button', { name: 'Agregar excepción' }));
};

export const removeException = (phrase: string) => {
  sets();
  const old = screen.queryByRole('button', { name: `Quitar excepción «${phrase}»` });
  if (old) fireEvent.click(old);
  else rowAction(phrase, 'Quitar excepción');
};
