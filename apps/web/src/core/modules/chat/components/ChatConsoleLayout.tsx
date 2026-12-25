'use client';

/**
 * ChatConsoleLayout — always-on compact console frame.
 *
 *   [ view bar | list ] [divider] [ thread ] [ details drawer ]
 *
 * - laptop 1280-1439 / tablet: view bar defaults to a rail; the drawer
 *   overlays the thread with a scrim. Tablet has a fixed list, no divider.
 * - desktop >= 1440: the drawer pushes the thread and folds the view bar when
 *   the thread would drop under THREAD_MIN.
 * - phone: one pane at a time (list XOR thread, both stay mounted so scroll
 *   and selection survive), drawer is a full-screen sheet.
 *
 * Preferences (view bar fold, list width) persist per user in localStorage
 * through useLocalStorage.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { usePathname } from 'next/navigation';
import { useBreakpoint } from '@/core/hooks/useBreakpoint';
import { useLocalStorage } from '@/core/hooks/useLocalStorage';
import { useMounted } from '../lib/useMounted';
import {
  ChatConsoleChromeContext,
  type ChatConsoleChrome,
  type DrawerMode,
  type DrawerTab,
} from './ChatConsoleChrome';
import { useChatConsoleMode } from './ChatConsoleMode';
import ChatListDivider from './ChatListDivider';
import {
  DIVIDER_W,
  DRAWER_GAP,
  DRAWER_W,
  LIST_DEFAULT,
  THREAD_MIN,
  VIEW_BAR_OPEN,
  VIEW_BAR_RAIL,
  clampListWidth,
  hasOpenThread,
  listWidthMax,
  tabletListWidth,
} from './chatConsoleModel';
import './chatConsole.css';

export interface ChatConsoleLayoutProps {
  sidebar: ReactNode;
  children: ReactNode;
  /** Stable per-user key for the persisted preferences. */
  userKey?: string;
}

const FRAME_MIN_H = 400;
/** A phone with its keyboard open: the box must stay on screen, the thread shrinks. */
const PHONE_MIN_H = 200;
/** Long enough for a tap that moves the focus to land before the bottom bar comes back. */
const BAR_BACK_MS = 150;
const TYPING = 'data-chat-typing';

const isTextField = (el: unknown) =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'file'].includes(el.type));

const prefKey = (userKey: string, name: string) =>
  `vantegrate.chat.console.${userKey}.${name}`;

export default function ChatConsoleLayout({
  sidebar,
  children,
  userKey = 'anon',
}: ChatConsoleLayoutProps) {
  const breakpoint = useBreakpoint();
  const { mode } = useChatConsoleMode();
  const phone = breakpoint === 'phone';
  const mounted = useMounted();
  const tablet = breakpoint === 'tablet';
  const threadOpen = hasOpenThread(usePathname());

  const [foldedPref, setFoldedPref] = useLocalStorage<boolean | null>(
    prefKey(userKey, 'viewBarFolded'),
    null,
  );
  const [listPref, setListPref] = useLocalStorage<number>(
    prefKey(userKey, 'listWidth'),
    LIST_DEFAULT,
  );
  const [drawer, setDrawer] = useState<{ open: boolean; tab: DrawerTab }>({
    open: false,
    tab: 'detalles',
  });
  const [barPinned, setBarPinned] = useState(false);
  const [frameWidth, setFrameWidth] = useState(0);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setFrameWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Full height: the frame takes whatever is left of the viewport below the app
  // header and the Sellium tab bar (measured, so the chrome can change height), and
  // above the bottom bar of the phone, which would cover the box to answer.
  // The visual viewport is what the keyboard leaves; iOS says it only there. While typing on a
  // phone the bottom bar is hidden too (chatConsole.css).
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const root = document.documentElement;
    const visual = window.visualViewport;
    const fit = () => {
      const top = el.getBoundingClientRect().top;
      const viewport = visual ? visual.offsetTop + visual.height : window.innerHeight;
      const nav = document.querySelector('[data-testid="mobile-bottom-nav"]')?.getBoundingClientRect();
      const bottom = nav?.height ? Math.min(viewport, nav.top) : viewport;
      el.style.height = `${Math.max(phone ? PHONE_MIN_H : FRAME_MIN_H, Math.round(bottom - top))}px`;
    };
    let back: number | undefined;
    const typing = (on: boolean) => {
      root.toggleAttribute(TYPING, on);
      fit();
    };
    const onFocusIn = (e: FocusEvent) => {
      if (!phone || !isTextField(e.target)) return;
      window.clearTimeout(back);
      typing(true);
    };
    const onFocusOut = () => {
      if (!root.hasAttribute(TYPING)) return;
      back = window.setTimeout(() => {
        const active = document.activeElement;
        if (!isTextField(active) || !el.contains(active)) typing(false);
      }, BAR_BACK_MS);
    };
    fit();
    window.addEventListener('resize', fit);
    visual?.addEventListener('resize', fit);
    visual?.addEventListener('scroll', fit);
    el.addEventListener('focusin', onFocusIn);
    el.addEventListener('focusout', onFocusOut);
    return () => {
      window.clearTimeout(back);
      root.removeAttribute(TYPING);
      window.removeEventListener('resize', fit);
      visual?.removeEventListener('resize', fit);
      visual?.removeEventListener('scroll', fit);
      el.removeEventListener('focusin', onFocusIn);
      el.removeEventListener('focusout', onFocusOut);
    };
  }, [phone]);

  const drawerMode: DrawerMode = phone
    ? 'sheet'
    : breakpoint === 'desktop'
      ? 'push'
      : 'overlay';
  const drawerPush = drawer.open && drawerMode === 'push' ? DRAWER_W + DRAWER_GAP : 0;

  const savedFold = foldedPref ?? (breakpoint === 'laptop' || tablet);
  const wantedList = clampListWidth(listPref, 4000);
  // Desktop only: fold the view bar to its visible rail when the thread would be
  // squeezed under its minimum (e.g. details drawer or docked VantiOS), unless
  // the user explicitly re-opened the bar meanwhile.
  const squeezed =
    frameWidth > 0 &&
    frameWidth - VIEW_BAR_OPEN - wantedList - DIVIDER_W - drawerPush < THREAD_MIN;
  const autoFolded = !savedFold && !barPinned && squeezed;
  const rail = !phone && (savedFold || autoFolded);
  const viewBarWidth = rail ? VIEW_BAR_RAIL : VIEW_BAR_OPEN;

  const max = listWidthMax({
    frameWidth: frameWidth || 1440,
    viewBarWidth,
    drawerPushWidth: drawerPush,
  });
  const listWidth = tablet
    ? tabletListWidth(frameWidth || 1024)
    : clampListWidth(listPref, max);

  const chrome = useMemo<ChatConsoleChrome>(
    () => ({
      breakpoint,
      rail,
      toggleRail: () => {
        if (autoFolded) setBarPinned(true);
        else setFoldedPref(!savedFold);
      },
      listWidth,
      drawerOpen: drawer.open,
      drawerTab: drawer.tab,
      drawerMode,
      openDrawer: (tab, opener) => {
        if (!drawer.open) {
          const active = document.activeElement;
          openerRef.current =
            opener ?? (active instanceof HTMLElement && active !== document.body ? active : null);
        }
        setDrawer({ open: true, tab });
      },
      closeDrawer: () => {
        const opener = openerRef.current;
        openerRef.current = null;
        flushSync(() => {
          setDrawer((d) => ({ ...d, open: false }));
          setBarPinned(false);
        });
        if (opener?.isConnected) opener.focus();
      },
      setDrawerTab: (tab) => setDrawer((d) => ({ ...d, tab })),
    }),
    [breakpoint, rail, autoFolded, savedFold, listWidth, drawer, drawerMode, setFoldedPref],
  );

  const overlayScrim = drawer.open && drawerMode === 'overlay';
  const listHidden = phone && threadOpen;
  const threadHidden = phone && !threadOpen;
  const cell = phone ? '[grid-area:1/1]' : '';

  return (
    <ChatConsoleChromeContext.Provider value={chrome}>
      <div
        ref={frameRef}
        data-testid="chat-console-frame"
        data-layout="full-bleed"
        // Arconte keeps the OS accent of its own app; Sellium remaps it to its emerald.
        data-accent={mode === 'sellium' ? 'sellium' : undefined}
        data-breakpoint={breakpoint}
        style={{ '--chat-list-width': `${listWidth}px` } as CSSProperties}
        // Full-bleed: AppShell centers <main> (max-w-7xl + padding); this frame
        // spans the viewport width and cancels the vertical padding instead.
        className={`relative -my-8 ml-[calc(50%-50vw)] h-[calc(100dvh-8rem)] w-screen overflow-hidden ${
          phone ? 'grid grid-cols-1 grid-rows-[minmax(0,1fr)]' : 'flex'
        } ${mounted ? '' : 'invisible'}`}
      >
        <div
          data-testid="chat-list-pane"
          inert={listHidden}
          className={`flex min-h-0 min-w-0 ${cell} ${
            phone ? 'w-full' : 'shrink-0'
          } ${listHidden ? 'invisible' : ''}`}
        >
          {sidebar}
        </div>
        {!phone && !tablet ? (
          <ChatListDivider
            value={listWidth}
            max={max}
            onPreview={(width) =>
              frameRef.current?.style.setProperty('--chat-list-width', `${width}px`)
            }
            onCommit={(next) => setListPref(clampListWidth(next, max))}
          />
        ) : tablet ? (
          <div aria-hidden className="w-2 shrink-0" />
        ) : null}
        <div
          data-testid="chat-thread-pane"
          inert={threadHidden}
          className={`flex min-h-0 min-w-0 flex-1 gap-2 ${cell} ${
            threadHidden ? 'invisible' : ''
          }`}
        >
          {children}
        </div>
        {overlayScrim ? (
          <div
            data-testid="chat-drawer-scrim"
            aria-hidden
            onClick={chrome.closeDrawer}
            className="absolute inset-0 z-40 bg-deep-navy/50"
          />
        ) : null}
      </div>
    </ChatConsoleChromeContext.Provider>
  );
}
