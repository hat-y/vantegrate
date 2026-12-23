'use client';

import React, { useRef, useState } from 'react';
import type { VantiosFieldDiffDto, VantiosProfileVersionSummaryDto } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { vantiosAdmin } from './adminClient';
import { DiffView } from './DiffView';
import { diffContents } from './lineDiff';
import { StatusPill } from './tabs';
import { btn } from './ui';

const BA_ZONE = 'America/Argentina/Buenos_Aires';

/** `3 dic` in Buenos Aires time, whatever the browser's zone. */
export function shortDate(iso: string | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', timeZone: BA_ZONE });
}

/** `3 dic, 12:00` in Buenos Aires time. */
export function dateTime(iso: string | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('es-AR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: BA_ZONE,
  });
}

/** «Versiones» (artboard 02): a button that opens the history; each version can be diffed and restored. */
export function VersionsMenu({
  versions,
  loading,
  failed,
  onRetry,
  onRestore,
  restoring,
}: {
  versions: VantiosProfileVersionSummaryDto[] | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onRestore: (version: number) => Promise<void>;
  restoring: number | null;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [open, setOpen] = useState<Record<number, VantiosFieldDiffDto[] | 'loading' | 'error'>>({});
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Not every browser focuses a clicked button, so the focus is returned by hand.
  const close = () => {
    setMenuOpen(false);
    buttonRef.current?.focus();
  };

  const toggle = async (index: number) => {
    if (!versions) return;
    const v = versions[index];
    if (open[v.version]) {
      setOpen((prev) => {
        const next = { ...prev };
        delete next[v.version];
        return next;
      });
      return;
    }
    setOpen((prev) => ({ ...prev, [v.version]: 'loading' }));
    try {
      if (v.status === 'draft') {
        const diff = await vantiosAdmin.getDraftDiff();
        setOpen((prev) => ({ ...prev, [v.version]: diff.fields }));
        return;
      }
      const older = versions.slice(index + 1).find((x) => x.status !== 'draft');
      const [current, previous] = await Promise.all([
        vantiosAdmin.getVersion(v.version),
        older ? vantiosAdmin.getVersion(older.version) : Promise.resolve(null),
      ]);
      setOpen((prev) => ({ ...prev, [v.version]: diffContents(previous?.content ?? null, current.content) }));
    } catch {
      setOpen((prev) => ({ ...prev, [v.version]: 'error' }));
    }
  };

  return (
    <>
      <button ref={buttonRef} type="button" className={btn} aria-haspopup="dialog" onClick={() => setMenuOpen(true)}>
        Versiones
      </button>
      <Modal
        open={menuOpen}
        onClose={close}
        title="Historial de versiones"
        description={
          <span className="block max-w-[56ch]">
            Cada publicación queda guardada. Volver a una versión la copia al borrador (reemplaza lo que hay ahora) y no
            publica nada.
          </span>
        }
        size="md"
        mobileSheet
      >
          {loading ? (
            <p className="text-sm text-text-muted">Cargando versiones…</p>
          ) : failed ? (
            <LoadFailure message="No se pudo cargar el historial de versiones." onRetry={onRetry} />
          ) : !versions || versions.length === 0 ? (
            <p className="text-sm text-text-muted">Todavía no hay versiones.</p>
          ) : (
            <ul className="space-y-3">
              {versions.map((v, index) => {
                const state = open[v.version];
                const diffId = `diff-v${v.version}`;
                return (
                  <li key={v.version} className="space-y-2 rounded-lg border border-border-subtle p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-sm text-text-main">v{v.version}</b>
                      <StatusPill tone={v.status === 'draft' ? 'warn' : v.status === 'published' ? 'ok' : 'neutral'}>
                        {v.status === 'draft' ? 'Borrador' : v.status === 'published' ? 'Publicada' : 'Anterior'}
                      </StatusPill>
                      <span className="text-xs text-text-muted">
                        {shortDate(v.publishedAt ?? v.createdAt)}
                        {v.createdByName ? `, por ${v.createdByName}` : ''}
                      </span>
                    </div>
                    {v.note ? <p className="text-sm text-text-main">{v.note}</p> : null}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={btn}
                        aria-expanded={Boolean(state)}
                        aria-controls={diffId}
                        aria-label={`${state ? 'Ocultar cambios' : 'Ver cambios'} de la v${v.version}`}
                        onClick={() => void toggle(index)}
                      >
                        {state ? 'Ocultar cambios' : 'Ver cambios'}
                      </button>
                      {v.status !== 'draft' ? (
                        <button
                          type="button"
                          className={btn}
                          disabled={restoring !== null}
                          aria-label={`Volver a esta versión v${v.version}`}
                          onClick={() => {
                            void onRestore(v.version).then(close);
                          }}
                        >
                          Volver a esta versión
                        </button>
                      ) : null}
                    </div>
                    {state === 'loading' ? (
                      <p className="text-xs text-text-muted">Cargando cambios…</p>
                    ) : state === 'error' ? (
                      <p role="alert" className="text-xs text-status-danger">
                        No se pudieron cargar los cambios.
                      </p>
                    ) : state ? (
                      <DiffView id={diffId} fields={state} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
      </Modal>
    </>
  );
}
