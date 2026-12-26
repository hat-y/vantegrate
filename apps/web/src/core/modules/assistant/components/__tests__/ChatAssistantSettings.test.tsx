// @vitest-environment jsdom
// «Quién atiende» (T28b5): in whose name the chat assistant acts and which published one attends.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as plainRender, screen, waitFor } from '@testing-library/react';
import { renderWithToasts as render } from './AssistantRuntimeSettings.testUtils';
import type { ChatAssistantDto } from '@vantegrate/api-types';

const save = vi.hoisted(() => vi.fn());
vi.mock('@/core/modules/assistant/lib/assistantRuntimeActions', () => ({
  saveChatAssistantAction: save,
}));
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const { default: ChatAssistantSettings } = await import('../ChatAssistantSettings');

const ANA = { id: 'u-ana', name: 'Ana Paz', active: true, canCreateCustomers: true, canCreateOrders: true };

function dto(over: Partial<ChatAssistantDto> = {}): ChatAssistantDto {
  return {
    person: ANA,
    attendingBotId: 'acme-web',
    people: [
      { id: 'u-ana', name: 'Ana Paz' },
      { id: 'u-beto', name: 'Beto Ruiz' },
    ],
    bots: [{ botId: 'acme-web', name: 'Sol' }],
    ...over,
  };
}
const ready = (over?: Partial<ChatAssistantDto>) => ({ kind: 'ready', value: dto(over) }) as const;
const person = () => screen.getByLabelText('A nombre de quién actúa') as HTMLSelectElement;
const saveButton = () => screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ChatAssistantSettings', () => {
  it('shows who was chosen and says what the person is for, with nothing to save yet', () => {
    render(<ChatAssistantSettings state={ready()} canWrite />);
    expect(screen.getByRole('heading', { name: 'Quién atiende' })).toBeTruthy();
    expect(person().value).toBe('u-ana');
    expect(screen.getByText(/quedan a su nombre y con sus permisos/)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByTestId('assistant-person-warning')?.textContent).toBe('');
  });

  it.each([
    [undefined, /Sin nadie elegido, los pedidos pasan a una persona/],
    [{ ...ANA, active: false }, /Esa persona está inactiva: los pedidos pasan a una persona/],
    [{ ...ANA, canCreateOrders: false }, /No puede cargar pedidos: pasan a una persona/],
    [{ ...ANA, canCreateCustomers: false }, /No puede cargar clientes: los pedidos pasan a una persona/],
    [
      { ...ANA, canCreateCustomers: false, canCreateOrders: false },
      /No puede cargar clientes ni pedidos: pasan a una persona/,
    ],
  ])('warns, without blocking, about %o', (chosen, text) => {
    render(<ChatAssistantSettings state={ready({ person: chosen })} canWrite />);
    expect(screen.getByTestId('assistant-person-warning').textContent).toMatch(text);
    expect(person().disabled).toBe(false);
  });

  it('keeps a chosen person who is no longer active in the list', () => {
    render(
      <ChatAssistantSettings
        state={ready({ person: { ...ANA, active: false }, people: [{ id: 'u-beto', name: 'Beto Ruiz' }] })}
        canWrite
      />,
    );
    expect(person().value).toBe('u-ana');
    expect(person().selectedOptions[0]?.textContent).toBe('Ana Paz (inactiva)');
  });

  it('saves the chosen person and shows what the server answered', async () => {
    save.mockResolvedValue({
      ok: true,
      value: dto({ person: { id: 'u-beto', name: 'Beto Ruiz', active: true, canCreateCustomers: true, canCreateOrders: false } }),
    });
    render(<ChatAssistantSettings state={ready()} canWrite />);
    fireEvent.change(person(), { target: { value: 'u-beto' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByTestId('assistant-person-warning').textContent).toMatch(/No puede cargar pedidos: pasan a una persona/));
    expect(save).toHaveBeenCalledWith({ userId: 'u-beto', botId: null });
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText('Cambios guardados.')).toBeTruthy();
  });

  it('keeps the assistant chosen before when only the person changes', async () => {
    save.mockResolvedValue({ ok: true, value: dto() });
    render(<ChatAssistantSettings state={ready({ botId: 'acme-web' })} canWrite />);
    fireEvent.change(person(), { target: { value: 'u-beto' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledWith({ userId: 'u-beto', botId: 'acme-web' }));
  });

  it('can leave it with nobody', async () => {
    save.mockResolvedValue({ ok: true, value: dto({ person: undefined }) });
    render(<ChatAssistantSettings state={ready()} canWrite />);
    fireEvent.change(person(), { target: { value: '' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledWith({ userId: null, botId: null }));
  });

  it('keeps the choice and says why when saving fails', async () => {
    save.mockResolvedValue({ ok: false, error: 'No tenés permisos para realizar esta acción.' });
    render(<ChatAssistantSettings state={ready()} canWrite />);
    fireEvent.change(person(), { target: { value: 'u-beto' } });
    fireEvent.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permisos');
    expect(person().value).toBe('u-beto');
    expect(saveButton().disabled).toBe(false);
  });

  it('keeps the choice and offers to try again when saving does not answer', async () => {
    save.mockRejectedValue(new Error('fetch failed'));
    render(<ChatAssistantSettings state={ready()} canWrite />);
    fireEvent.change(person(), { target: { value: 'u-beto' } });
    fireEvent.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo guardar');
    expect(saveButton().disabled).toBe(false);
  });

  it('asks which assistant attends only when more than one is published', async () => {
    render(<ChatAssistantSettings state={ready()} canWrite />);
    expect(screen.queryByLabelText('Qué asistente atiende')).toBeNull();
    cleanup();
    const bots = [
      { botId: 'acme-web', name: 'Sol' },
      { botId: 'acme-mayorista', name: 'Sol' },
    ];
    save.mockResolvedValue({ ok: true, value: dto({ bots, botId: 'acme-mayorista', attendingBotId: 'acme-mayorista' }) });
    render(<ChatAssistantSettings state={ready({ bots })} canWrite />);
    const bot = screen.getByLabelText('Qué asistente atiende') as HTMLSelectElement;
    expect(bot.value).toBe('acme-web');
    // Two with the same name are told apart.
    expect(new Set(Array.from(bot.options, (o) => o.textContent)).size).toBe(2);
    fireEvent.change(bot, { target: { value: 'acme-mayorista' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledWith({ userId: 'u-ana', botId: 'acme-mayorista' }));
  });

  it('says when there is nothing published or nobody to choose', () => {
    render(<ChatAssistantSettings state={ready({ bots: [], attendingBotId: undefined, people: [], person: undefined })} canWrite />);
    expect(screen.getByText(/Todavía no hay un asistente publicado/)).toBeTruthy();
    expect(screen.getByText(/No hay personas activas para elegir/)).toBeTruthy();
  });

  it('only shows without the permission', () => {
    render(<ChatAssistantSettings state={ready()} canWrite={false} />);
    expect(person().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
    expect(screen.getByText(/Solo lectura/)).toBeTruthy();
  });

  it('does not call it read-only, nor move, while the permissions load', () => {
    render(<ChatAssistantSettings state={ready()} canWrite={false} checking />);
    expect(screen.queryByText(/Solo lectura/)).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(person().disabled).toBe(true);
  });

  it('follows what the page reloads, such as a first publication', () => {
    const { rerender } = plainRender(
      <ChatAssistantSettings state={ready({ bots: [], attendingBotId: undefined })} canWrite />,
    );
    expect(screen.getByText(/Todavía no hay un asistente publicado/)).toBeTruthy();
    rerender(
      <ChatAssistantSettings
        state={ready({ bots: [{ botId: 'a', name: 'Vera' }], attendingBotId: 'a' })}
        canWrite
      />,
    );
    expect(screen.queryByText(/Todavía no hay un asistente publicado/)).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it('keeps what is being chosen when the page reloads', async () => {
    save.mockResolvedValue({ ok: true, value: dto() });
    const { rerender } = plainRender(<ChatAssistantSettings state={ready()} canWrite />);
    fireEvent.change(person(), { target: { value: 'u-beto' } });
    const bots = [
      { botId: 'acme-web', name: 'Sol' },
      { botId: 'b', name: 'Vera' },
    ];
    rerender(<ChatAssistantSettings state={ready({ bots, attendingBotId: 'b' })} canWrite />);
    expect(person().value).toBe('u-beto');
    // What was not touched follows the page.
    expect((screen.getByLabelText('Qué asistente atiende') as HTMLSelectElement).value).toBe('b');
    fireEvent.click(saveButton());
    await waitFor(() => expect(save).toHaveBeenCalledWith({ userId: 'u-beto', botId: null }));
  });

  it('keeps every warning short enough for the two lines it reserves on a phone', () => {
    const chosen = [
      undefined,
      { ...ANA, name: 'Maximiliano Fernández de la Fuente y Aguirre', active: false },
      { ...ANA, name: 'Maximiliano Fernández de la Fuente y Aguirre', canCreateOrders: false, canCreateCustomers: false },
    ];
    for (const who of chosen) {
      render(<ChatAssistantSettings state={ready({ person: who })} canWrite />);
      expect(screen.getByTestId('assistant-person-warning').textContent!.length).toBeLessThanOrEqual(80);
      cleanup();
    }
  });

  it('says a 403 in plain words, without offering to try again', () => {
    render(<ChatAssistantSettings state={{ kind: 'forbidden' }} canWrite />);
    expect(screen.getByText(/No tenés permiso para ver quién atiende/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers to try again when it could not be loaded', () => {
    render(<ChatAssistantSettings state={{ kind: 'error' }} canWrite />);
    expect(screen.getByRole('alert').textContent).toContain('No se pudo cargar quién atiende');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalled();
  });
});
