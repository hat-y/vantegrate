'use client';

/**
 * Loads the VantiOS chat apart from the app shell. The button is here from the first paint, in the
 * same place and size as the chat's own; the chat is fetched when first opened (and ahead of time on
 * hover, focus or idle) and, once mounted, stays: conversation and drafts live in it.
 */

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react';
import { VantiosMark } from '@/core/modules/vantios/parts';
import { isVantiosShortcut, vantiosShortcutLabel } from '@/core/modules/vantios/sse';
import type { VantiosChatProps } from '@/core/modules/vantios/VantiosChat';
import '@/core/modules/vantios/vantios.css';

export type LoadVantios = () => Promise<{ VantiosChat: ComponentType<VantiosChatProps> }>;

const loadChat: LoadVantios = () => import('@/core/modules/vantios/VantiosChat');

const subscribeNever = () => () => {};
const MOBILE_QUERY = '(max-width: 639px)';
const readMobile = () => Boolean(window.matchMedia?.(MOBILE_QUERY).matches);
function subscribeMobile(onChange: () => void): () => void {
  const list = window.matchMedia?.(MOBILE_QUERY);
  list?.addEventListener('change', onChange);
  return () => list?.removeEventListener('change', onChange);
}

export interface VantiosChatLoaderProps {
  username: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  load?: LoadVantios;
}

export function VantiosChatLoader({
  username,
  open,
  onOpenChange,
  load = loadChat,
}: VantiosChatLoaderProps) {
  const [chat, setChat] = useState<{ Chat: ComponentType<VantiosChatProps> } | null>(null);
  const [failed, setFailed] = useState(false);
  // The chat mounts closed and is opened on the next frame, so it opens as it always does.
  const [settled, setSettled] = useState(false);
  const request = useRef<ReturnType<LoadVantios> | null>(null);
  const mobile = useSyncExternalStore(subscribeMobile, readMobile, () => false);
  const shortcutLabel = useSyncExternalStore(subscribeNever, () => vantiosShortcutLabel(), () => '⌘J');

  const fetchChat = useCallback(() => {
    request.current ??= load().catch((error: unknown) => {
      request.current = null;
      throw error;
    });
    return request.current;
  }, [load]);
  // A failure ahead of time says nothing: opening tries again.
  const prefetch = useCallback(() => void fetchChat().catch(() => {}), [fetchChat]);

  useEffect(() => {
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch);
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(prefetch, 2000);
    return () => window.clearTimeout(id);
  }, [prefetch]);

  // A link to the saved reports opens the panel.
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current) return;
    linked.current = true;
    if (new URLSearchParams(window.location.search).get('vantiosView') === 'saved') {
      onOpenChange(true);
    }
  }, [onOpenChange]);

  useEffect(() => {
    if (!open || chat || failed) return;
    let cancelled = false;
    fetchChat().then(
      (mod) => !cancelled && setChat({ Chat: mod.VantiosChat }),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [open, chat, failed, fetchChat]);

  useEffect(() => {
    if (!chat) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [chat]);

  // Until the chat is here, its shortcuts are answered here.
  useEffect(() => {
    if (chat) return;
    const onKey = (event: KeyboardEvent) => {
      if (isVantiosShortcut(event)) {
        event.preventDefault();
        setFailed(false);
        onOpenChange(!open);
      } else if (event.key === 'Escape' && open && !event.defaultPrevented) {
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chat, open, onOpenChange]);

  if (chat) {
    return (
      <chat.Chat
        username={username}
        open={settled && open}
        onOpenChange={onOpenChange}
        embeddedInBottomNav
      />
    );
  }

  return (
    <>
      {/* On a phone the button is the one of the bottom bar. */}
      {mobile ? null : (
        <div className="vantios-fab-wrap">
          <button
            type="button"
            className="vantios-fab"
            aria-label="Abrir VantiOS"
            aria-keyshortcuts="Meta+J Control+J"
            aria-expanded={open}
            aria-busy={open && !failed}
            onMouseEnter={prefetch}
            onFocus={prefetch}
            onClick={() => {
              setFailed(false);
              onOpenChange(true);
            }}
          >
            <VantiosMark size={52} />
          </button>
          <span className="vantios-fab-tip" aria-hidden="true">
            Preguntale a VantiOS<kbd className="vantios-kbd">{shortcutLabel}</kbd>
          </span>
        </div>
      )}
      {open ? (
        <div className="fixed bottom-24 right-4 z-50 flex items-center gap-3 rounded-lg border border-border-subtle bg-surface px-4 py-3 text-sm text-text-main shadow-card md:right-28 md:bottom-7">
          {failed ? (
            <>
              <span role="alert">No se pudo abrir VantiOS.</span>
              <button
                type="button"
                className="min-h-11 font-semibold text-primary underline sm:min-h-6"
                onClick={() => setFailed(false)}
              >
                Reintentar
              </button>
              <button
                type="button"
                className="min-h-11 text-text-muted underline sm:min-h-6"
                onClick={() => {
                  setFailed(false);
                  onOpenChange(false);
                }}
              >
                Cerrar
              </button>
            </>
          ) : (
            <span role="status">Abriendo VantiOS…</span>
          )}
        </div>
      ) : null}
    </>
  );
}
