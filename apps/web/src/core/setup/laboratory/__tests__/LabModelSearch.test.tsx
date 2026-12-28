// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { at, button, click, OPENAI, open, QWEN, USED } from './harness';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const combo = (name: string) => screen.findByRole<HTMLInputElement>('combobox', { name });
const options = () => screen.queryAllByRole('option').map((o) => o.textContent);
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const key = (box: HTMLElement, name: string) => fireEvent.keyDown(box, { key: name });
const active = (box: HTMLElement) =>
  document.getElementById(box.getAttribute('aria-activedescendant') ?? '')?.textContent;
/** With the catalogue already there. */
const ready = async (name = 'Modelo') => {
  const box = await combo(name);
  await waitFor(() => expect(box.value).toBe('Gemini Lite, el de hoy'));
  return box;
};

beforeEach(() => at(''));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › elegir un modelo buscándolo (S43)', () => {
  it('shows the name and the price of each, with the one in use marked', async () => {
    open();
    const box = await ready();
    expect(box.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(box);
    expect(box.getAttribute('aria-expanded')).toBe('true');
    expect(box.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(options()).toEqual([
      'Gemini LiteEl de hoyUS$ 0,10 / 0,40 por millón',
      'GPT MiniUS$ 0,20 / 0,80 por millón',
      'Qwén VisiónUS$ 0,30 / 0,90 por millón',
    ]);
  });

  it.each([
    ['vision', ['Qwén Visión']],
    ['QWEN', ['Qwén Visión']],
    ['openai', ['GPT Mini']],
    ['Góogle', ['Gemini Lite']],
  ])('«%s» finds by name or provider, ignoring case and accents', async (text, names) => {
    open();
    const box = await ready();
    type(box, text);
    expect(screen.getAllByRole('option').map((o) => o.textContent?.split(/US\$|El de hoy/)[0])).toEqual(names);
  });

  it('says when nothing matches, and leaving gives back the chosen one', async () => {
    open();
    const box = await ready();
    type(box, 'zzz');
    expect(options()).toEqual([]);
    expect(screen.getByText('No hay ningún modelo con ese texto.')).toBeTruthy();
    key(box, 'Tab');
    expect(box.value).toBe('Gemini Lite, el de hoy');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('is used whole with the keyboard', async () => {
    open();
    const box = await ready();
    box.focus();
    key(box, 'ArrowDown');
    expect(active(box)).toContain('Gemini Lite');
    key(box, 'ArrowDown');
    expect(active(box)).toContain('GPT Mini');
    key(box, 'ArrowUp');
    key(box, 'ArrowUp');
    expect(active(box)).toContain('Qwén Visión');
    key(box, 'Enter');
    expect(box.value).toBe('Qwén Visión');
    expect(screen.queryByRole('listbox')).toBeNull();
    // Selected, so that the next letter replaces the name.
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, box.value.length]);
    type(box, 'gpt');
    key(box, 'Enter');
    expect(box.value).toBe('GPT Mini');
    type(box, 'qwen');
    key(box, 'Escape');
    expect(box.value).toBe('GPT Mini');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes with Escape the list and not the window; a second Escape closes the window', async () => {
    at('&vista=pruebas');
    open();
    await click('Nueva prueba');
    const box = await combo('Modelo a probar');
    fireEvent.click(box);
    await screen.findByRole('option', { name: /GPT Mini/ });
    key(box, 'Escape');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    key(box, 'Escape');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a press elsewhere closes it, without losing that press', async () => {
    open();
    const box = await ready();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('heading', { level: 1 }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('does not offer the models already chosen in a new test', async () => {
    at('&vista=pruebas');
    open();
    await click('Nueva prueba');
    const first = await combo('Modelo a probar');
    fireEvent.click(first);
    fireEvent.click(await screen.findByRole('option', { name: /GPT Mini/ }));
    await click('Agregar otro modelo');
    const second = await combo('Segundo modelo');
    fireEvent.click(second);
    const names = within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .map((o) => o.textContent?.split('US$')[0]);
    expect(names).toEqual(['Gemini LiteEl de hoy, para comprobar', 'Qwén Visión']);
    fireEvent.click(screen.getByRole('option', { name: /Qwén/ }));
    expect([first.value, second.value]).toEqual(['GPT Mini', 'Qwén Visión']);
    expect((await button('Empezar prueba')).disabled).toBe(false);
  });

  it('sends the model chosen by searching', async () => {
    const { posts } = open({ 'POST /arconte/read': () => ({ body: { results: [] } }) });
    const box = await ready();
    type(box, 'qwen');
    fireEvent.click(screen.getByRole('option', { name: /Qwén/ }));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:doc', revokeObjectURL: () => undefined }));
    fireEvent.change(await screen.findByLabelText('Elegir documento'), {
      target: { files: [new File(['%PDF-'], 'f.pdf', { type: 'application/pdf' })] },
    });
    await click('Leer');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ model: QWEN, compare: true });
    expect([USED, OPENAI]).not.toContain(posts()[0].body?.model);
  });

  const PRICE = 'US$ 0,20 / 0,80 por millón';
  const described = (box: HTMLElement) =>
    (box.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');

  it('keeps the price of the chosen one in sight, in «Probar»', async () => {
    open();
    const box = await ready();
    expect(screen.getByText('US$ 0,10 / 0,40 por millón')).toBeTruthy();
    type(box, 'gpt');
    key(box, 'Enter');
    expect(screen.getByText(PRICE)).toBeTruthy();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(described(box)).toContain(PRICE);
  });

  it('keeps it in «Nueva prueba» too', async () => {
    at('&vista=pruebas');
    open();
    await click('Nueva prueba');
    const box = await combo('Modelo a probar');
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole('option', { name: /GPT Mini/ }));
    expect(screen.getByText(PRICE)).toBeTruthy();
  });

  it('writes the whole name under a field too narrow for it', async () => {
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(400);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(200);
    open();
    await ready();
    expect(screen.getByText('Gemini Lite, el de hoy · US$ 0,10 / 0,40 por millón')).toBeTruthy();
    vi.restoreAllMocks();
  });

  it('writes the whole name when the field gets narrower, as on turning a phone', async () => {
    const watching = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly tell: () => void) {}
        observe(el: Element) {
          watching.set(el, this.tell);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(200);
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(200);
    open();
    const box = await ready();
    const whole = 'Gemini Lite, el de hoy · US$ 0,10 / 0,40 por millón';
    expect(screen.queryByText(whole)).toBeNull();
    width.mockReturnValue(150);
    act(() => watching.get(box)?.());
    expect(screen.getByText(whole)).toBeTruthy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the chosen one again on leaving without picking, however one leaves', async () => {
    open();
    const box = await ready();
    box.focus();
    type(box, 'gpt');
    fireEvent.blur(box);
    expect(box.value).toBe('Gemini Lite, el de hoy');
    // Coming back, the search is still there to be picked from.
    fireEvent.focus(box);
    expect(box.value).toBe('gpt');
    fireEvent.click(screen.getByRole('option', { name: /GPT Mini/ }));
    expect(box.value).toBe('GPT Mini');
  });

  it('brings the whole list into sight when it opens', async () => {
    const shown = vi.fn();
    Element.prototype.scrollIntoView = function (this: Element) {
      shown(this.getAttribute('role'));
    };
    open();
    fireEvent.click(await ready());
    expect(shown).toHaveBeenLastCalledWith('listbox');
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});
