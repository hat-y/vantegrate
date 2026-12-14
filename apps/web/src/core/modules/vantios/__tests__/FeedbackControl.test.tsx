// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FeedbackControl } from '../FeedbackControl';
import type { ChatFeedback } from '../chatTypes';

afterEach(cleanup);

/** The control with the state a chat keeps for one answer. */
function Harness({
  save,
  initial = null,
}: {
  save: (next: ChatFeedback | null) => Promise<boolean>;
  initial?: ChatFeedback | null;
}) {
  const [value, setValue] = useState<ChatFeedback | null>(initial);
  return (
    <FeedbackControl
      value={value}
      onChange={async (next) => {
        const ok = await save(next);
        if (ok) setValue(next);
        return ok;
      }}
    />
  );
}

const up = () => screen.getByRole('button', { name: 'Respuesta útil' });
const down = () => screen.getByRole('button', { name: 'Respuesta no útil' });

describe('👍/👎 under an answer (S28)', () => {
  it('records a thumb up at once and withdraws it when pressed again', async () => {
    const save = vi.fn(async () => true);
    render(<Harness save={save} />);
    fireEvent.click(up());
    await waitFor(() => expect(up().getAttribute('aria-pressed')).toBe('true'));
    expect(save).toHaveBeenLastCalledWith({ rating: 'up', reason: null, comment: null });
    expect(screen.queryByRole('group', { name: '¿Qué estuvo mal?' })).toBeNull();
    fireEvent.click(up());
    await waitFor(() => expect(up().getAttribute('aria-pressed')).toBe('false'));
    expect(save).toHaveBeenLastCalledWith(null);
  });

  it('records a thumb down and offers «¿Qué estuvo mal?» with the four chips, a comment and Enviar', async () => {
    const save = vi.fn(async () => true);
    render(<Harness save={save} />);
    fireEvent.click(down());
    const pop = await screen.findByRole('group', { name: '¿Qué estuvo mal?' });
    expect(save).toHaveBeenLastCalledWith({ rating: 'down', reason: null, comment: null });
    for (const chip of ['No entendió la pregunta', 'Datos incorrectos', 'Muy lento', 'Otro']) {
      expect(screen.getByRole('button', { name: chip })).toBeTruthy();
    }
    // The first chip takes the focus so the keyboard goes straight to the choice.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'No entendió la pregunta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Datos incorrectos' }));
    expect(screen.getByRole('button', { name: 'Datos incorrectos' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText('Comentario (opcional)'), { target: { value: '  Tenía 38 aprobadas ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: '¿Qué estuvo mal?' })).toBeNull());
    expect(save).toHaveBeenLastCalledWith({ rating: 'down', reason: 'wrong_data', comment: 'Tenía 38 aprobadas' });
    expect(pop.isConnected).toBe(false);
    expect(down().getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(down());
  });

  it('chooses one chip at a time and lets it be unchosen; a blank comment is no comment', async () => {
    const save = vi.fn(async () => true);
    render(<Harness save={save} />);
    fireEvent.click(down());
    await screen.findByRole('group', { name: '¿Qué estuvo mal?' });
    fireEvent.click(screen.getByRole('button', { name: 'Muy lento' }));
    fireEvent.click(screen.getByRole('button', { name: 'Otro' }));
    expect(screen.getByRole('button', { name: 'Muy lento' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Otro' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Otro' }));
    fireEvent.change(screen.getByLabelText('Comentario (opcional)'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ rating: 'down', reason: null, comment: null }));
  });

  it('caps the comment at 500 characters and shows the count', async () => {
    render(<Harness save={async () => true} />);
    fireEvent.click(down());
    await screen.findByRole('group', { name: '¿Qué estuvo mal?' });
    const box = screen.getByLabelText('Comentario (opcional)') as HTMLTextAreaElement;
    expect(box.maxLength).toBe(500);
    fireEvent.change(box, { target: { value: 'a'.repeat(120) } });
    expect(screen.getByText('120/500')).toBeTruthy();
  });

  it('keeps the 👎 when «Ahora no» or Escape closes the popover, and closes it with the focus on 👎', async () => {
    const save = vi.fn(async () => true);
    render(<Harness save={save} />);
    fireEvent.click(down());
    await screen.findByRole('group', { name: '¿Qué estuvo mal?' });
    fireEvent.click(screen.getByRole('button', { name: 'Ahora no' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: '¿Qué estuvo mal?' })).toBeNull());
    expect(down().getAttribute('aria-pressed')).toBe('true');
    expect(save).toHaveBeenCalledTimes(1);
    // The active thumb withdraws on the next press; a new 👎 reopens the popover.
    fireEvent.click(down());
    await waitFor(() => expect(down().getAttribute('aria-pressed')).toBe('false'));
    fireEvent.click(down());
    const pop = await screen.findByRole('group', { name: '¿Qué estuvo mal?' });
    fireEvent.keyDown(pop, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('group', { name: '¿Qué estuvo mal?' })).toBeNull());
    expect(document.activeElement).toBe(down());
  });

  it('says so, and keeps the old mark, when the server refuses the save', async () => {
    const save = vi.fn(async () => false);
    render(<Harness save={save} initial={{ rating: 'up', reason: null, comment: null }} />);
    fireEvent.click(down());
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo guardar tu valoración.');
    expect(up().getAttribute('aria-pressed')).toBe('true');
    expect(down().getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('group', { name: '¿Qué estuvo mal?' })).toBeNull();
  });
});
