'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Globe, Search } from 'lucide-react';
import type { ThreadSummary } from './chatTypes';
import type { VantiosThreadListDto } from '@vantegrate/api-types';
import type { VantiosPrefs } from './prefs';
import { AppIcon } from '@/core/components/AppIcon';

interface HistoryProps {
  currentThreadId: string | null;
  appIcons: Record<string, string | null>;
  onOpen: (threadId: string) => void;
}

function pageOf(body: unknown): { items: ThreadSummary[]; nextCursor: string | null } {
  const list = body as Partial<VantiosThreadListDto> | ThreadSummary[];
  if (Array.isArray(list)) return { items: list, nextCursor: null };
  return { items: list.items ?? [], nextCursor: list.nextCursor ?? null };
}

/**
 * Conversation history: `GET /api/ai/threads`, newest first, a page at a time ("Ver más" asks for
 * the next one with the cursor). If the list cannot be read it shows the thread of this session.
 */
export function HistoryView({ currentThreadId, appIcons, onOpen }: HistoryProps) {
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/ai/threads');
        if (!res.ok) throw new Error('unavailable');
        const page = pageOf(await res.json());
        if (cancelled) return;
        setThreads(page.items);
        setCursor(page.nextCursor);
      } catch {
        if (!cancelled) setThreads(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const res = await fetch(`/api/ai/threads?cursor=${encodeURIComponent(cursor)}`);
      if (!res.ok) throw new Error('unavailable');
      const page = pageOf(await res.json());
      setThreads((prev) => {
        const seen = new Set((prev ?? []).map((t) => t.id));
        return [...(prev ?? []), ...page.items.filter((t) => !seen.has(t.id))];
      });
      setCursor(page.nextCursor);
    } catch {
      setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const items = useMemo<ThreadSummary[]>(() => {
    const list =
      threads ??
      (currentThreadId
        ? [{ id: currentThreadId, title: 'Esta sesión', updatedAt: '', appSlug: undefined }]
        : []);
    const q = query.trim().toLowerCase();
    return q ? list.filter((t) => (t.title ?? 'Conversación').toLowerCase().includes(q)) : list;
  }, [threads, currentThreadId, query]);

  return (
    <div>
      <label className="vantios-hsearch">
        <Search size={16} aria-hidden="true" />
        <span className="vantios-sr">Buscar en el historial</span>
        <input
          type="search"
          placeholder="Buscar conversaciones"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {items.length === 0 ? (
        <p className="vantios-hnote">Todavía no hay conversaciones.</p>
      ) : (
        <ul className="vantios-hlist">
          {items.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className="vantios-hitem"
                aria-current={t.id === currentThreadId ? 'true' : undefined}
                onClick={() => onOpen(t.id)}
              >
                {t.appSlug && appIcons[t.appSlug] ? (
                  <AppIcon name={appIcons[t.appSlug]} size={18} aria-label="" />
                ) : (
                  <Globe size={18} aria-hidden="true" />
                )}
                <span>
                  <b>{t.title ?? 'Conversación'}</b>
                  {t.updatedAt ? (
                    <span>
                      {new Date(t.updatedAt).toLocaleString('es-AR', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {cursor ? (
        <div className="vantios-hmore">
          {moreFailed ? (
            <p className="vantios-hnote" role="alert">
              No se pudieron cargar más conversaciones.
            </p>
          ) : null}
          <button type="button" className="vantios-btn" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? 'Cargando…' : 'Ver más'}
          </button>
        </div>
      ) : null}
      <p className="vantios-hnote">
        {threads
          ? 'Las conversaciones se guardan el tiempo que define tu administrador.'
          : 'Por ahora ves la conversación de esta sesión.'}
      </p>
    </div>
  );
}

const PREF_ROWS: {
  key: 'showSteps' | 'openWithContext' | 'enterSends';
  title: string;
  hint: string;
}[] = [
  {
    key: 'showSteps',
    title: 'Mostrar los pasos de las herramientas',
    hint: 'Ves qué consulta VantiOS mientras responde.',
  },
  {
    key: 'openWithContext',
    title: 'Abrir con el contexto de la pantalla',
    hint: 'La pregunta arranca sobre la app y la vista que estás mirando.',
  },
  {
    key: 'enterSends',
    title: 'Enviar con Enter',
    hint: 'Con Shift + Enter agregás un renglón.',
  },
];

export function PrefsView({
  prefs,
  onChange,
}: {
  prefs: VantiosPrefs;
  onChange: (patch: Partial<VantiosPrefs>) => void;
}) {
  return (
    <div>
      {PREF_ROWS.map((row) => (
        <div key={row.key} className="vantios-pref">
          <div>
            <b>{row.title}</b>
            <span>{row.hint}</span>
          </div>
          <button
            type="button"
            role="switch"
            className="vantios-sw"
            aria-checked={prefs[row.key]}
            aria-label={row.title}
            onClick={() => onChange({ [row.key]: !prefs[row.key] })}
          />
        </div>
      ))}
      <div className="vantios-pref">
        <div>
          <b>Atajo para abrir</b>
          <span>No choca con el buscador (⌘K).</span>
        </div>
        <kbd className="vantios-kbd">⌘J</kbd>
      </div>
    </div>
  );
}
