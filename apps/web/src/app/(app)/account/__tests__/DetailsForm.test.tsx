// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { DetailsForm } from '../DetailsForm';

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  refresh.mockReset();
  vi.unstubAllGlobals();
});

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const renderForm = () =>
  render(
    <ToastProvider>
      <DetailsForm initial={{ displayName: 'Ana Paz', jobTitle: '', phone: '341 555-0198' }} />
    </ToastProvider>,
  );
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;

describe('DetailsForm (nombre, cargo y teléfono)', () => {
  it('starts with what is stored and nothing to save, spaces around it included', () => {
    renderForm();
    expect([field('Nombre').value, field('Cargo (opcional)').value, field('Teléfono (opcional)').value]).toEqual([
      'Ana Paz',
      '',
      '341 555-0198',
    ]);
    expect(save().disabled).toBe(true);
    type('Nombre', ' Ana Paz ');
    expect(save().disabled).toBe(true);
  });

  it('sends only what changed', async () => {
    fetchMock.mockResolvedValue(reply(200, { displayName: 'Ana Paz', jobTitle: 'Jefa', phone: '341 555-0198' }));
    renderForm();
    type('Cargo (opcional)', 'Jefa');
    fireEvent.click(save());
    await screen.findByText('Guardamos tus datos');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({ jobTitle: 'Jefa' });
  });

  it('sends the three trimmed, null for an emptied one, and refreshes the shell', async () => {
    fetchMock.mockResolvedValue(reply(200, { displayName: 'Ana', jobTitle: 'Encargada', phone: null }));
    renderForm();
    type('Nombre', ' Ana ');
    type('Cargo (opcional)', ' Encargada ');
    type('Teléfono (opcional)', '  ');
    fireEvent.click(save());

    expect(await screen.findByText('Guardamos tus datos')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, init.method]).toEqual(['/api/account/details', 'PATCH']);
    expect(JSON.parse(String(init.body))).toEqual({ displayName: 'Ana', jobTitle: 'Encargada', phone: null });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(field('Cargo (opcional)').value).toBe('Encargada');
    expect(save().disabled).toBe(true);
  });

  it.each([
    ['Nombre', ['', '   ', 'x'.repeat(121), 'a\u0007b']],
    ['Cargo (opcional)', ['x'.repeat(81), 'a\u0007b', '\u200b']],
    ['Teléfono (opcional)', ['12345', '555-0198 casa', '1'.repeat(21)]],
  ])('says under «%s» what is wrong, takes the keyboard there and calls nobody', (label, values) => {
    renderForm();
    for (const bad of values) {
      type(label, bad);
      fireEvent.click(save());
      const error = screen.getByRole('alert');
      expect(field(label).getAttribute('aria-describedby')).toContain(error.id);
      expect(document.activeElement).toBe(field(label));
    }
    expect(fetchMock).not.toHaveBeenCalled();
    type(label, 'Ana 341 555-0198'.slice(label === 'Teléfono (opcional)' ? 4 : 0));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps what is typed while it saves, still to be saved', async () => {
    let answer: (r: Response) => void = () => {};
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)));
    renderForm();
    type('Cargo (opcional)', 'Jefa');
    fireEvent.click(save());
    type('Cargo (opcional)', 'Jefa de depósito');
    answer(reply(200, { displayName: 'Ana Paz', jobTitle: 'Jefa', phone: '341 555-0198' }));
    await screen.findByText('Guardamos tus datos');
    expect(field('Cargo (opcional)').value).toBe('Jefa de depósito');
    expect(save().disabled).toBe(false);
  });

  it('a server failure says so, keeps what was typed and does not refresh', async () => {
    fetchMock.mockResolvedValue(reply(500, { message: 'boom' }));
    renderForm();
    type('Cargo (opcional)', 'Jefa');
    fireEvent.click(save());
    expect((await screen.findByRole('alert')).textContent).not.toContain('boom');
    await waitFor(() => expect(save().disabled).toBe(false));
    expect(field('Cargo (opcional)').value).toBe('Jefa');
    expect(refresh).not.toHaveBeenCalled();
  });
});
