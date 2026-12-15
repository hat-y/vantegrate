// @vitest-environment jsdom
// S16: the shared text rules of every Setup table.
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CellText, plainDescription } from '../ui';

afterEach(cleanup);

describe('plainDescription', () => {
  it('keeps plain Spanish text, trimmed', () => {
    expect(plainDescription('  Trabajo diario de ventas ')).toBe('Trabajo diario de ventas');
  });

  it('drops empty text', () => {
    expect(plainDescription('')).toBeNull();
    expect(plainDescription(null)).toBeNull();
    expect(plainDescription(undefined)).toBeNull();
  });

  it('drops text that shows permission keys (S13)', () => {
    expect(plainDescription('setup:manage más todas las acciones sobre todo')).toBeNull();
    expect(plainDescription('Da tool.chat-console-read:execute a quien atiende')).toBeNull();
    expect(plainDescription('Puede abrir app.sellium para vender')).toBeNull();
  });

  it('keeps times and plain colons', () => {
    expect(plainDescription('Atiende de 09:00 a 18:00')).toBe('Atiende de 09:00 a 18:00');
    expect(plainDescription('Ojo: solo lectura')).toBe('Ojo: solo lectura');
  });
});

describe('CellText', () => {
  const long = 'Administrador del sistema con un nombre larguísimo que no entra en la columna';

  it('truncates to one line and keeps the full text available', () => {
    render(<CellText text={long} />);
    const el = screen.getByText(long);
    expect(el.getAttribute('title')).toBe(long);
    expect(el.className).toContain('truncate');
    expect(el.textContent).toBe(long);
  });

  it('clamps to two lines, wrapping at word boundaries', () => {
    render(<CellText text={long} lines={2} />);
    const el = screen.getByText(long);
    expect(el.className).toContain('line-clamp-2');
    expect(el.className).toContain('break-words');
    expect(el.className).not.toContain('break-all');
    expect(el.getAttribute('title')).toBe(long);
  });
});
