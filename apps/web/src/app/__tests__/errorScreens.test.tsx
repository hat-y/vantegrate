// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AppError from '../(app)/error';
import SetupError from '../(app)/setup/error';
import LoginError from '../login/error';
import RootError from '../error';
import GlobalError from '../global-error';
import NotFound from '../not-found';
import AppNotFound from '../(app)/not-found';

const failure = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5433'), {
  digest: '1234567890',
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe.each([
  ['app pages', AppError],
  ['setup', SetupError],
  ['login', LoginError],
  ['root', RootError],
  ['root layout', GlobalError],
])('crash screen of %s', (_name, Boundary) => {
  it('is Spanish, hides the failure and «Reintentar» refetches', () => {
    const retry = vi.fn();
    const reset = vi.fn();
    const props = { error: failure, reset, unstable_retry: retry };
    render(<Boundary {...props} />);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Algo salió mal');
    expect(text).toContain('No pudimos mostrar esta pantalla.');
    expect(text).not.toMatch(/ECONNREFUSED|5433|1234567890|reload|server error/i);
    expect(screen.getByRole('link', { name: 'Ir al inicio' }).getAttribute('href')).toBe('/inicio');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
  });
});

describe.each([
  ['any address', NotFound],
  ['the app shell', AppNotFound],
])('not-found screen of %s', (_name, Screen) => {
  it('is Spanish with a way home', () => {
    render(<Screen />);
    expect(document.body.textContent).toContain('No encontramos esta página');
    expect(screen.getByRole('link', { name: 'Ir al inicio' }).getAttribute('href')).toBe('/inicio');
  });
});
