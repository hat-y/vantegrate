// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { ConversationDetail } from '../ConversationDetail';
import { CONV_ID, EXPORT_TEXT, stubConversationsApi, type ConvApi } from './conversationFixtures';
import { json } from './fixtures';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

let api: ConvApi;
let back: ReturnType<typeof vi.fn>;
const NB = '\u00A0';
/** Testing Library compares text with every whitespace run (a no-break space too) collapsed to one space. */
const sp = (text: string) => text.replace(/\u00A0/g, ' ');

beforeEach(() => {
  api = stubConversationsApi();
  back = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

function renderDetail(id = CONV_ID) {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <ConversationDetail id={id} onBack={back as never} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const turnRow = (n: number) =>
  screen.getAllByTestId('conversation-turn').find((r) => r.getAttribute('data-turn') === String(n)) as HTMLElement;
const behind = (n: number) => within(turnRow(n)).getByRole('complementary');
const chat = (n: number) => within(turnRow(n)).getByRole('article');

async function open() {
  renderDetail();
  await screen.findAllByTestId('conversation-turn');
}

describe('a conversation (artboard 05, state 2)', () => {
  it('shows who, the app, when and the totals of the conversation in one strip', async () => {
    await open();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Facturas de noviembre y pedido de Almacén Don Raúl');
    expect(screen.getByRole('link', { name: 'Marcela Ibáñez' }).getAttribute('href')).toBe(
      '/setup/administracion/users?usuario=u1',
    );
    // The replay is a page of Setup, not the chat: its marks do not move.
    expect(document.querySelector('svg.vantios-logo')).toBeTruthy();
    expect(document.querySelector('.vantios-mark')).toBeNull();
    expect(screen.getByText('jue 10 dic, 16:42')).toBeTruthy();
    expect(screen.getByText(sp(`US$${NB}0,0021`))).toBeTruthy();
    expect(screen.getByText(sp(`38,2${NB}s`))).toBeTruthy();
    const errors = screen.getByText('Errores');
    expect(within(errors).getByText('1')).toBeTruthy();
    expect(screen.getByLabelText('1 valoraciones buenas y 1 malas')).toBeTruthy();
    expect(screen.getByText('Apertura registrada')).toBeTruthy();
    // The tokens are in the tooltip of the cost.
    const cost = screen.getByText('Costo total');
    expect(within(cost).getByRole('tooltip').textContent).toContain('15.600');
    expect(within(cost).getByRole('tooltip').textContent).toContain('1.070');
  });

  it('puts what the person saw (the chat) and what happened behind it side by side, one row per turn', async () => {
    await open();
    expect(screen.getAllByTestId('conversation-turn')).toHaveLength(5);
    expect(within(chat(1)).getByText('¿Cómo cerró noviembre con las facturas?')).toBeTruthy();
    expect(within(chat(1)).getByText('53 facturas').tagName).toBe('STRONG');
    expect(within(behind(1)).getByText('Calculando resumen')).toBeTruthy();
    expect(within(behind(1)).getByText('arconte.insights')).toBeTruthy();
    expect(within(behind(1)).getByText('53 facturas · 38 aprobadas')).toBeTruthy();
    // Behind each turn, the app, tab and record it was asked from.
    expect(within(behind(3)).getByText('Sellium › Pedidos › PED-2041')).toBeTruthy();
    // Consumption: one discreet line, with model, tokens and times in a tooltip.
    const cons = within(behind(1)).getByText(sp(`3,0${NB}s · US$${NB}0,0004`));
    const tip = within(cons.closest('span[tabindex]') as HTMLElement).getByRole('tooltip');
    expect(tip.textContent).toContain('openai/gpt-6-luna');
    expect(tip.textContent).toContain('3.120');
    expect(tip.textContent).toContain(`1,1${NB}s`);
  });

  it('keeps a turn with no tools to one line', async () => {
    await open();
    const line = within(behind(4)).getByText(sp(`Respondió sin usar herramientas · 1,2${NB}s`));
    expect(line).toBeTruthy();
    expect(within(behind(4)).queryByText('Turno 4')).toBeNull();
  });

  it('flags an empty result with the data one click away: arguments and what the tool returned', async () => {
    await open();
    const call = within(behind(2));
    expect(call.getByText('0 documentos')).toBeTruthy();
    expect(call.getByText('Datos incorrectos')).toBeTruthy();
    expect(call.getByText('La persona marcó 👎: «Tenía 38 aprobadas este mes»')).toBeTruthy();
    const details = behind(2).querySelector('details') as HTMLDetailsElement;
    fireEvent.click(within(details).getByText('Ver datos'));
    expect(within(details).getByLabelText('Argumentos de arconte.list_docs').textContent).toBe('{\n  "query": "aprobadas"\n}');
    expect(within(details).getByLabelText('Resultado de arconte.list_docs').textContent).toBe('{\n  "total": 0\n}');
  });

  it('takes the untrusted-data wrapper off the result and says when it was clipped', async () => {
    await open();
    expect(within(behind(1)).getByLabelText('Resultado de arconte.insights').textContent).toBe('{\n  "total": 53\n}');
    expect(within(behind(5)).getByText(/Se guardó recortado/)).toBeTruthy();
    expect(within(behind(1)).queryByText(/Se guardó recortado/)).toBeNull();
  });

  it('shows what went wrong in a turn with an error, and the partial answer the person saw', async () => {
    await open();
    const b = within(behind(5));
    expect(b.getAllByText('Error').length).toBeGreaterThan(0);
    expect(b.getByText('error: timeout')).toBeTruthy();
    expect(b.getByText('Qué pasó').parentElement?.textContent).toContain('VantiOS tardó demasiado en responder. Probá de nuevo.');
    expect(b.getByText('Qué pasó').parentElement?.textContent).toContain('La persona vio una respuesta cortada.');
    expect(within(chat(5)).getByText(/\[interrumpido\]/)).toBeTruthy();
    expect(within(chat(5)).getByRole('alert').textContent).toContain('VantiOS tardó demasiado');
    // The error box has no «Retomar»: this is a record, nobody can resume it.
    expect(within(chat(5)).queryByRole('button', { name: 'Retomar' })).toBeNull();
    // 30 s is slow: the line is flagged.
    expect(b.getByText(sp(`30,0${NB}s · US$${NB}0,0004`)).className).toContain('text-status-danger');
  });

  it('shows the action the model proposed, who confirmed it and the audit, both sides', async () => {
    await open();
    const b = within(behind(3));
    expect(b.getAllByText('orders.confirm').length).toBeGreaterThan(0);
    expect(b.getByText('la persona confirmó 16:48 · auditado')).toBeTruthy();
    const details = behind(3).querySelectorAll('details')[1] as HTMLDetailsElement;
    fireEvent.click(within(details).getByText('Ver datos'));
    expect(within(details).getByText('Auditoría')).toBeTruthy();
    expect(within(details).getByText('Marcela Ibáñez (persona, no el modelo)')).toBeTruthy();
    expect(within(details).getByText(sp(`14,0${NB}s`))).toBeTruthy();
    expect(within(chat(3)).getByText('¿Confirmo el pedido PED-2041?')).toBeTruthy();
    expect(within(chat(3)).getByText(/Aprobado por Marcela Ibáñez/)).toBeTruthy();
    // Nobody can confirm from here.
    expect(within(chat(3)).queryByRole('button', { name: 'Aprobar' })).toBeNull();
  });

  it('shows the person\'s thumbs under the answer, read only', async () => {
    await open();
    expect(within(chat(2)).getByRole('img', { name: 'Marcó la respuesta como mala: Datos incorrectos' })).toBeTruthy();
    expect(within(chat(1)).getByRole('img', { name: 'Marcó la respuesta como buena' })).toBeTruthy();
    expect(within(chat(4)).queryByRole('img', { name: /Marcó/ })).toBeNull();
    expect(within(chat(2)).queryByRole('button', { name: 'Respuesta útil' })).toBeNull();
  });
});

describe('linked selection and «Solo con problema»', () => {
  it('selects a turn with a click on either side and with Enter or Space on the chat', async () => {
    await open();
    expect(turnRow(1).getAttribute('data-selected')).toBeNull();
    fireEvent.click(behind(2));
    expect(turnRow(2).getAttribute('data-selected')).toBe('true');
    fireEvent.click(chat(3));
    expect(turnRow(3).getAttribute('data-selected')).toBe('true');
    expect(turnRow(2).getAttribute('data-selected')).toBeNull();
    fireEvent.keyDown(chat(4), { key: 'Enter' });
    expect(turnRow(4).getAttribute('data-selected')).toBe('true');
    fireEvent.keyDown(chat(1), { key: ' ' });
    expect(turnRow(1).getAttribute('data-selected')).toBe('true');
  });

  it('shows only the turns with an error or a thumb down, counts them, and shows all again', async () => {
    await open();
    const toggle = screen.getByRole('button', { name: /Solo con problema/ });
    expect(toggle.textContent).toContain('2');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.textContent).toContain('2 de 5');
    expect(screen.getAllByTestId('conversation-turn').map((r) => r.getAttribute('data-turn'))).toEqual(['2', '5']);
    expect(screen.getByTestId('conversation-status').textContent).toBe('Mostrando solo turnos con problema.');
    fireEvent.click(toggle);
    expect(screen.getAllByTestId('conversation-turn')).toHaveLength(5);
    expect(screen.getByTestId('conversation-status').textContent).toBe('Mostrando todos los turnos.');
  });
});

describe('«Copiar para análisis» and «Ver texto» (S30)', () => {
  it('copies the exported text with the Clipboard API and says so', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar para análisis' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(EXPORT_TEXT));
    expect(await screen.findByText('Pegalo en el chat con el agente para analizarlo.')).toBeTruthy();
    expect(api.urls.filter((u) => u.endsWith('/export'))).toEqual([`/api/setup/vantios/conversations/${CONV_ID}/export`]);
    expect(screen.getByTestId('conversation-status').textContent).toBe('Conversación copiada para análisis.');
  });

  it('falls back to a hidden textarea when the browser refuses the clipboard', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) } });
    const exec = vi.fn(() => true);
    Object.assign(document, { execCommand: exec });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar para análisis' }));
    await waitFor(() => expect(exec).toHaveBeenCalledWith('copy'));
    expect(await screen.findByText('Pegalo en el chat con el agente para analizarlo.')).toBeTruthy();
    expect(document.querySelector('textarea[readonly]')).toBeNull();
  });

  it('points to «Ver texto» when nothing can copy', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) } });
    Object.assign(document, { execCommand: vi.fn(() => false) });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar para análisis' }));
    expect(await screen.findByText('Usá «Ver texto» y copialo a mano.')).toBeTruthy();
  });

  it('says it could not prepare the text when the export fails, and copies nothing', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    api.exportText = () => json({ detail: 'Se cayó' }, 500);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar para análisis' }));
    expect(await screen.findByText('Ocurrió un error en el servidor. Intentá de nuevo.')).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('shows the text in a dialog with a description, copies it from there and closes with Escape before going back', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Ver texto' }));
    const dialog = await screen.findByRole('dialog', { name: 'Texto para analizar' });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(within(dialog).getByText(/Queda registrado que exportaste esta conversación/)).toBeTruthy();
    const pre = await within(dialog).findByLabelText('Texto exportado');
    expect(pre.textContent).toBe(EXPORT_TEXT);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copiar para análisis' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(EXPORT_TEXT));
    // One export: opening the text is the audited export; copying from it does not ask again.
    expect(api.urls.filter((u) => u.endsWith('/export'))).toHaveLength(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(back).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('shows why the text could not be loaded', async () => {
    api.exportText = () => json({ detail: 'Sin permiso' }, 403);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Ver texto' }));
    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Sin permiso');
    expect((within(dialog).getByRole('button', { name: 'Copiar para análisis' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('opening, going back and what can go wrong', () => {
  it('asks the server every time it is opened (each opening is audited), never from a cache', async () => {
    const first = renderDetail();
    await screen.findAllByTestId('conversation-turn');
    first.unmount();
    renderDetail();
    await screen.findAllByTestId('conversation-turn');
    expect(api.urls.filter((u) => u === `/api/setup/vantios/conversations/${CONV_ID}`)).toHaveLength(2);
  });

  it('goes back with Volver and with the first crumb link\'s page Escape, but not with Escape inside a field', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /Volver a la lista/ }));
    expect(back).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(back).toHaveBeenCalledTimes(2);
  });

  it('says the conversation no longer exists (the person deleted it or it expired) and lets go back', async () => {
    renderDetail('0194f3b4-5c20-7d19-8a3e-2f6b91c0d4ff');
    expect((await screen.findByRole('alert')).textContent).toContain('ya no existe');
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(back).toHaveBeenCalled();
  });

  it('says it is not allowed on a 403', async () => {
    api.detail = () => json({ detail: 'missing capability' }, 403);
    renderDetail();
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso');
  });
});
