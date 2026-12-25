// @vitest-environment jsdom
// S4: on a slow connection the entry of the menu that was clicked says at once that it is loading.

import React, { createContext, useContext } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// The router is what knows which link is navigating: here, the one named by `nav.slow`.
const nav = vi.hoisted(() => ({ slow: '' }));
vi.mock('next/link', () => {
  const Href = createContext('');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
      <Href.Provider value={href}>
        <a href={href} {...rest}>
          {children}
        </a>
      </Href.Provider>
    ),
    useLinkStatus: () => ({ pending: useContext(Href) === nav.slow }),
  };
});
vi.mock('next/navigation', () => ({ usePathname: () => '/setup/administracion/users' }));

import { SetupSidebar } from '../SetupSidebar';
import { setupNavFor } from '../../nav';
import { setupSectionsFor } from '../../sections';

const sections = setupNavFor(setupSectionsFor(['arconte'], ['setup:manage']));
const loading = () => screen.queryAllByRole('status', { name: 'Cargando' });

afterEach(cleanup);

describe('Setup menu while a page is on its way', () => {
  it('marks only the clicked entry, a page or a summary, and nothing otherwise', () => {
    nav.slow = '';
    const { container, rerender } = render(<SetupSidebar sections={sections} />);
    expect(loading()).toEqual([]);

    // A page of the open area and the summary row of the company.
    const page = container.querySelector('ul:not([hidden]) a')?.getAttribute('href') as string;
    for (const href of [page, '/setup']) {
      nav.slow = href;
      rerender(<SetupSidebar key={href} sections={sections} />);
      expect(loading()).toHaveLength(1);
      expect(loading()[0].closest('a')?.getAttribute('href')).toBe(href);
    }
  });
});
