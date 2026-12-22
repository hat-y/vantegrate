'use client';

import React from 'react';
import { setupBtn, setupBtnPrimary } from './controls';

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

/**
 * The one sticky bar of a page: «Tenés cambios sin guardar», Descartar and Guardar cambios. Renders
 * nothing while `dirty` is false; `dirtyTabs` names the tabs that hold changes in the note.
 */
export function SaveBar({
  dirty,
  saving = false,
  dirtyTabs = [],
  onDiscard,
  onSave,
}: {
  dirty: boolean;
  saving?: boolean;
  dirtyTabs?: string[];
  onDiscard: () => void;
  /** Without it the button submits the form that holds the bar. */
  onSave?: () => void;
}) {
  if (!dirty) return null;
  return (
    <div
      role="region"
      aria-label="Cambios sin guardar"
      // On a phone it clears the bottom navigation; from `md` up, the floating VantiOS button.
      className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center gap-3 rounded-xl border border-border-subtle bg-surface p-3 shadow-lg md:bottom-4 md:mr-24"
    >
      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-status-warning" />
      <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-2rem)]">
        <p className="text-sm font-semibold text-text-main">Tenés cambios sin guardar</p>
        {dirtyTabs.length > 0 ? (
          <p className="text-sm text-text-muted">En {joinNames(dirtyTabs)}.</p>
        ) : null}
      </div>
      <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={onDiscard} disabled={saving}>
        Descartar
      </button>
      <button
        type={onSave ? 'button' : 'submit'}
        className={`${setupBtnPrimary} max-sm:flex-1`}
        onClick={onSave}
        disabled={saving}
        aria-busy={saving}
      >
        {saving ? 'Guardando…' : 'Guardar cambios'}
      </button>
    </div>
  );
}
