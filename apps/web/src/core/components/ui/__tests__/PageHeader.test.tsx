// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import PageHeader from '../PageHeader';

afterEach(cleanup);

describe('PageHeader', () => {
  it('names the page once, with its description and actions', () => {
    render(<PageHeader title="Clientes" description="Tu cartera." actions={<button>Nuevo</button>} />);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Clientes']);
    expect(screen.getByText('Tu cartera.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nuevo' })).toBeTruthy();
  });
});
