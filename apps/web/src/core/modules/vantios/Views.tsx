'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Globe, Pencil, Search, Trash2 } from 'lucide-react';
import type { ThreadSummary } from './chatTypes';
import type { VantiosThreadListDto } from '@vantegrate/api-types';
import type { VantiosPrefs } from './prefs';
import { searchShortcutLabel, vantiosShortcutLabel } from './sse';
import { AppIcon } from '@/core/components/AppIcon';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';

const subscribeNever = () => () => {};
const readVantiosShortcut = () => vantiosShortcutLabel();
const readSearchShortcut = () => searchShortcutLabel();

interface HistoryProps {
  currentThreadId: string | null;
  appIcons: Record<string, string | null>;
  /** The conversation being answered right now cannot be deleted under the run. */
  busy: boolean;
  /** Resolves `false` when the conversation could not be read. */
  onOpen: (threadId: string) => Promise<boolean>;
  /** A conversation was deleted (the open one resets the panel to a new conversation). */
  onDeleted: (threadId: string) => void;
}

const MAX_TITLE = 120;

function pageOf(body: unknown): { items: ThreadSummary[]; nextCursor: string | null } {
  const list = body as Partial<VantiosThreadListDto> | ThreadSummary[];
  if (Array.isArray(list)) return { items: list, nextCursor: null };
  return { items: list.items ?? [], nextCursor: list.nextCursor ?? null };
}

/**
 * Conversation history: `GET /api/ai/threads`, newest first, a page at a time ("Ver más" asks for
 * the next one with the cursor). If the list cannot be read it shows the thread of this session.
 */
export function HistoryView({ currentThreadId, appIcons, busy, onOpen, onDeleted }: HistoryProps) {
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [toDelete, setToDelete] = useState<ThreadSummary | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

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
        setListFailed(false);
      } catch {
        if (cancelled) return;
        setThreads(null);
        setListFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const open = async (id: string) => {
    setProblem(null);
    if (!(await onOpen(id)) && !busy) setProblem('No se pudo abrir la conversación. Probá de nuevo.');
  };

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

  const saveName = async () => {
    if (!editing || saving) return;
    const title = editing.text.trim();
    const current = threads?.find((t) => t.id === editing.id);
    if (!title || title === current?.title) {
      setEditing(null);
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/ai/threads/${encodeURIComponent(editing.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (!res.ok) throw new Error('rename failed');
      const saved = (await res.json()) as { title?: string | null };
      setThreads((prev) =>
        (prev ?? []).map((t) => (t.id === editing.id ? { ...t, title: saved.title ?? title } : t)),
      );
      setEditing(null);
    } catch {
      setProblem('No se pudo cambiar el nombre. Probá de nuevo.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    const target = toDelete;
    if (!target) return;
    setToDelete(null);
    setProblem(null);
    try {
      const res = await fetch(`/api/ai/threads/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      // 404: it is already gone (deleted from another tab); the list should say so too.
      if (!res.ok && res.status !== 404) throw new Error('delete failed');
      setThreads((prev) => (prev ?? []).filter((t) => t.id !== target.id));
      onDeleted(target.id);
    } catch {
      setProblem('No se pudo borrar la conversación. Probá de nuevo.');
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
      {listFailed ? (
        <div className="vantios-hmore" role="alert">
          <p className="vantios-hnote">No se pudo cargar el historial.</p>
          <button type="button" className="vantios-btn" onClick={() => setAttempt((n) => n + 1)}>
            Reintentar
          </button>
        </div>
      ) : null}
      {items.length === 0 ? (
        listFailed ? null : (
          <p className="vantios-hnote">Todavía no hay conversaciones.</p>
        )
      ) : (
        <ul className="vantios-hlist">
          {items.map((t) => (
            <li key={t.id} className="vantios-hrow">
              {editing?.id === t.id ? (
                <input
                  className="vantios-hrename"
                  aria-label="Nombre de la conversación"
                  value={editing.text}
                  maxLength={MAX_TITLE}
                  disabled={saving}
                  autoFocus
                  onChange={(event) => setEditing({ id: t.id, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void saveName();
                    } else if (event.key === 'Escape') {
                      // Cancels the edit only: the panel's own Esc must not also leave the view.
                      event.preventDefault();
                      setEditing(null);
                      setProblem(null);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="vantios-hitem"
                  aria-current={t.id === currentThreadId ? 'true' : undefined}
                  onClick={() => void open(t.id)}
                >
                  {t.appSlug && appIcons[t.appSlug] ? (
                    <AppIcon name={appIcons[t.appSlug]} size={18} aria-label="" />
                  ) : (
                    <Globe size={18} aria-hidden="true" />
                  )}
                  <span>
                    <b id={`vantios-h-${t.id}`}>{t.title ?? 'Conversación'}</b>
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
              )}
              {threads && editing?.id !== t.id ? (
                <span className="vantios-hacts">
                  <button
                    type="button"
                    className="vantios-ib"
                    aria-label="Renombrar conversación"
                    aria-describedby={`vantios-h-${t.id}`}
                    title="Renombrar"
                    onClick={() => {
                      setProblem(null);
                      setEditing({ id: t.id, text: t.title ?? '' });
                    }}
                  >
                    <Pencil size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="vantios-ib"
                    aria-label="Borrar conversación"
                    aria-describedby={`vantios-h-${t.id}`}
                    title={busy && t.id === currentThreadId ? 'Esperá a que termine la respuesta' : 'Borrar'}
                    disabled={busy && t.id === currentThreadId}
                    onClick={() => setToDelete(t)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {problem ? (
        <p className="vantios-hnote" role="alert">
          {problem}
        </p>
      ) : null}
      <ConfirmDialog
        open={toDelete !== null}
        onClose={() => setToDelete(null)}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void confirmDelete()}
        title="Borrar conversación"
        description="La conversación se borra y no se puede recuperar."
        message={`¿Borrar «${toDelete?.title ?? 'Conversación'}»? No se puede deshacer.`}
        confirmLabel="Borrar"
        destructive
      />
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
  active,
  busy,
  onHistoryDeleted,
}: {
  prefs: VantiosPrefs;
  onChange: (patch: Partial<VantiosPrefs>) => void;
  /** The view is on screen: only then does it ask the server whether history may be deleted. */
  active: boolean;
  busy: boolean;
  /** The whole history was deleted: the open conversation is gone too. */
  onHistoryDeleted: () => void;
}) {
  const [canDelete, setCanDelete] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const shortcutLabel = useSyncExternalStore(subscribeNever, readVantiosShortcut, () => '⌘J');
  const searchLabel = useSyncExternalStore(subscribeNever, readSearchShortcut, () => '⌘K');

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/ai/threads?limit=1');
        if (!res.ok) return;
        const page = (await res.json()) as Partial<VantiosThreadListDto>;
        if (!cancelled && typeof page.canDeleteHistory === 'boolean') setCanDelete(page.canDeleteHistory);
      } catch {
        // Unknown: the button stays and the server decides.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active]);

  const deleteHistory = async () => {
    setConfirming(false);
    setProblem(null);
    try {
      const res = await fetch('/api/ai/threads', { method: 'DELETE' });
      if (res.status === 403) {
        setCanDelete(false);
        const body = (await res.json().catch(() => ({}))) as { detail?: string };
        setProblem(userMessage(body.detail, 'Tu organización no permite borrar el historial.'));
        return;
      }
      if (!res.ok) throw new Error('delete failed');
      onHistoryDeleted();
    } catch {
      setProblem('No se pudo borrar el historial. Probá de nuevo.');
    }
  };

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
          <span>No choca con el buscador ({searchLabel}).</span>
        </div>
        <kbd className="vantios-kbd">{shortcutLabel}</kbd>
      </div>
      <div className="vantios-pref">
        <div>
          <b>Borrar mi historial</b>
          <span>
            {canDelete === false
              ? 'Tu organización no permite borrar el historial.'
              : 'Borra todas tus conversaciones con VantiOS. No se puede deshacer.'}
          </span>
          {problem ? (
            <span role="alert" className="vantios-hnote">
              {problem}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="vantios-btn"
          disabled={canDelete === false || busy}
          onClick={() => setConfirming(true)}
        >
          Borrar
        </button>
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void deleteHistory()}
        title="Borrar mi historial"
        description="Se borran todas tus conversaciones con VantiOS y no se pueden recuperar."
        message="¿Borrar todo tu historial de conversaciones? No se puede deshacer."
        confirmLabel="Borrar historial"
        destructive
      />
    </div>
  );
}
