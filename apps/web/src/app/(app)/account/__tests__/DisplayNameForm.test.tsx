// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { DisplayNameForm } from '../DisplayNameForm';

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
      <DisplayNameForm initialName="Bravik Tool Admin" />
    </ToastProvider>,
  );
const field = () => screen.getByLabelText('Nombre') as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Guardar nombre' }) as HTMLButtonElement;

describe('DisplayNameForm (nombre editable)', () => {
  it('starts with the current name and nothing to save', () => {
    renderForm();
    expect(screen.queryByRole('heading', { name: 'Tu nombre' })).toBeNull();
    expect(field().value).toBe('Bravik Tool Admin');
    expect(save().disabled).toBe(true);
  });

  it('saves the trimmed name, confirms with a toast and refreshes the shell', async () => {
    fetchMock.mockResolvedValue(reply(200, { displayName: 'Facundo Gayoso' }));
    renderForm();
    fireEvent.change(field(), { target: { value: '  Facundo Gayoso ' } });
    fireEvent.click(save());

    expect(await screen.findByText('Guardamos tu nombre')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/account/display-name');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ displayName: 'Facundo Gayoso' });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(field().value).toBe('Facundo Gayoso');
    expect(save().disabled).toBe(true);
  });

  it('refuses an empty, over-long or control-character name without calling the server', () => {
    renderForm();
    for (const bad of ['', '   ', 'x'.repeat(121), 'a\u0007b']) {
      fireEvent.change(field(), { target: { value: bad } });
      expect(save().disabled, JSON.stringify(bad)).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a server refusal shows an alert, keeps what was typed and does not refresh', async () => {
    fetchMock.mockResolvedValue(reply(500, { message: 'boom' }));
    renderForm();
    fireEvent.change(field(), { target: { value: 'Otro' } });
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => expect(save().disabled).toBe(false));
    expect(field().value).toBe('Otro');
    expect(refresh).not.toHaveBeenCalled();
  });
});
