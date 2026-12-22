// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import LookupField from '../LookupField';
import { resetLookupOptionsCache } from '../lookupOptions';

afterEach(() => {
  cleanup();
  resetLookupOptionsCache();
  vi.unstubAllGlobals();
});

describe('LookupField', () => {
  it('a failed option load shows its error with Reintentar', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    render(
      <LookupField
        field={{ apiName: 'productId', label: 'Producto', config: { targetObjectKey: 'Product' } } as never}
        value=""
        onChange={() => {}}
      />,
      { wrapper: QueryTestWrapper },
    );
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cargar las opciones.');
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });
});
