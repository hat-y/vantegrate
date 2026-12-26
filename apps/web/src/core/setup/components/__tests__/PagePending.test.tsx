// @vitest-environment jsdom
// S4: on a slow connection a link of a Setup page says at once that its page is on the way.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PagePending } from '../PagePending';

const LINKS = [
  ['/setup/administracion/empresa', 'Empresa'],
  ['/setup?ver=todo', 'Misma página'],
  ['/sellium/products', 'Productos'],
];
const page = (pathname: string) => (
  <PagePending pathname={pathname}>
    {LINKS.map(([href, label]) => (
      <a key={href} href={href}>
        {label}
      </a>
    ))}
  </PagePending>
);
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const loading = () => screen.queryByRole('status', { name: 'Cargando' });

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom does not navigate; the router is what would.
  document.addEventListener('click', stay);
});
afterEach(() => {
  document.removeEventListener('click', stay);
  cleanup();
  vi.useRealTimers();
});
const stay = (e: Event) => e.preventDefault();

describe('a page of Setup on its way', () => {
  it('says so after a moment and stops when the page arrives', () => {
    const { rerender } = render(page('/setup'));
    fireEvent.click(screen.getByText('Empresa'));
    wait(100);
    expect(loading()).toBeNull();
    wait(100);
    expect(loading()).toBeTruthy();
    rerender(page('/setup/administracion/empresa'));
    expect(loading()).toBeNull();
    rerender(page('/setup'));
    wait(500);
    expect(loading()).toBeNull();
  });

  it('says nothing for the same page, another section or a new tab', () => {
    render(page('/setup'));
    fireEvent.click(screen.getByText('Misma página'));
    fireEvent.click(screen.getByText('Productos'));
    fireEvent.click(screen.getByText('Empresa'), { metaKey: true });
    wait(500);
    expect(loading()).toBeNull();
  });

  it('is withdrawn by the next click, when the person decided to stay', () => {
    render(page('/setup'));
    fireEvent.click(screen.getByText('Empresa'));
    wait(500);
    fireEvent.pointerDown(document.body);
    expect(loading()).toBeNull();
  });
});
