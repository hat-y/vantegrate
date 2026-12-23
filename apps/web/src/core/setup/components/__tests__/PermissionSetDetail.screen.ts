// How the tests move through «Permisos»: the list of apps, one app, the fields of one data object.
import { fireEvent, screen, within } from '@testing-library/react';

export async function openApp(name: string) {
  fireEvent.click(await screen.findByRole('tab', { name: /^Permisos/ }));
  const back = screen.queryByRole('button', { name: 'Todas las apps' });
  if (back) {
    if (screen.queryByRole('heading', { level: 2, name })) return;
    fireEvent.click(back);
  }
  const table = await screen.findByRole('table', { name: 'Apps' });
  fireEvent.click(await within(table).findByRole('button', { name }));
}

export const panel = () => within(screen.getByRole('tabpanel'));

export function openFields(label: string) {
  const button = screen.getByRole('button', { name: new RegExp(`^Campos de ${label}:`) });
  if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
}
