'use client';

/**
 * Shared chrome state of the compact chat console. Provided by
 * ChatConsoleLayout; consumed by the view bar, the thread header/composer and
 * the details drawer. The default value lets those components render on their
 * own (tests, the legacy `/chat/inbox` route).
 */

import { createContext, useContext } from 'react';
import type { Breakpoint } from '@/core/hooks/useBreakpoint';
import { useMounted } from '../lib/useMounted';
import { LIST_DEFAULT } from './chatConsoleModel';

export type DrawerTab = 'detalles' | 'resumen' | 'registro' | 'multimedia';

export type DrawerMode = 'push' | 'overlay' | 'sheet';

export interface ChatConsoleChrome {
  breakpoint: Breakpoint;
  /** View bar shown as an icon rail (preference, laptop/tablet default, or auto-fold). */
  rail: boolean;
  toggleRail: () => void;
  /** Effective list width in px (clamped, tablet-fixed). */
  listWidth: number;
  drawerOpen: boolean;
  drawerTab: DrawerTab;
  drawerMode: DrawerMode;
  /** `opener` receives focus again when the drawer closes. */
  openDrawer: (tab: DrawerTab, opener?: HTMLElement | null) => void;
  closeDrawer: () => void;
  setDrawerTab: (tab: DrawerTab) => void;
}

export const DEFAULT_CHROME: ChatConsoleChrome = {
  breakpoint: 'desktop',
  rail: false,
  toggleRail: () => {},
  listWidth: LIST_DEFAULT,
  drawerOpen: false,
  drawerTab: 'detalles',
  drawerMode: 'push',
  openDrawer: () => {},
  closeDrawer: () => {},
  setDrawerTab: () => {},
};

export const ChatConsoleChromeContext =
  createContext<ChatConsoleChrome>(DEFAULT_CHROME);

export function useChatConsoleChrome(): ChatConsoleChrome {
  const chrome = useContext(ChatConsoleChromeContext);
  const mounted = useMounted();
  if (mounted) return chrome;
  const { breakpoint, rail, listWidth, drawerOpen, drawerMode } = DEFAULT_CHROME;
  return { ...chrome, breakpoint, rail, listWidth, drawerOpen, drawerMode };
}
