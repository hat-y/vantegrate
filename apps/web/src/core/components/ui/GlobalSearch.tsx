'use client';

import { useState, useEffect, useCallback } from 'react';
import { Search, Command } from 'lucide-react';
import Modal from '@/core/components/ui/Modal';
import { useSearchKey } from './useSearchKey';

/**
 * Global search trigger (Cmd/Ctrl+K).
 *
 * Record search is not wired yet. The modal stays available as an honest
 * placeholder so the accelerator does not advertise fake results.
 */
export default function GlobalSearch() {
  const [open, setOpen] = useState(false);
  useSearchKey(useCallback(() => setOpen(true), []));

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((isOpen) => !isOpen);
      }
    };
    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Abrir búsqueda"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex items-center gap-2 px-3 py-1.5 w-64 text-sm text-text-muted bg-surface-alt hover:bg-surface border border-border-subtle hover:border-border-strong rounded-lg shadow-sm transition-all group"
      >
        <Search className="w-4 h-4 text-text-muted group-hover:text-primary transition-colors" />
        <span className="flex-1 text-left">Buscar…</span>
        <kbd className="hidden sm:inline-flex items-center gap-1 font-body text-xs font-semibold bg-background border border-border-subtle px-1.5 rounded text-text-muted">
          <Command className="w-3 h-3" aria-hidden="true" />
          <span>K</span>
        </kbd>
      </button>

      <Modal description="Buscá registros por nombre, identificación o estado." open={open} onClose={() => setOpen(false)} title="Búsqueda" size="lg">
        <div className="flex flex-col">
          <div className="p-8 text-center" data-testid="global-search-unavailable">
            <Search className="w-8 h-8 text-text-muted mx-auto mb-3" aria-hidden="true" />
            <p className="text-text-main font-semibold text-sm">
              La búsqueda de registros aún no está disponible
            </p>
            <p className="text-text-muted text-xs mt-2 max-w-sm mx-auto">
              Usá <span className="font-semibold text-text-main">Aplicaciones</span> para abrir
              clientes, pedidos o productos mientras llega la búsqueda global.
            </p>
          </div>

          <div className="flex-shrink-0 border-t border-border-subtle p-3 bg-surface-alt rounded-b-2xl text-[11px] text-text-muted flex items-center justify-end">
            <span>Presioná</span>
            <kbd className="px-1.5 py-0.5 rounded border border-border-subtle bg-surface mx-1">
              Esc
            </kbd>
            <span>para cerrar</span>
          </div>
        </div>
      </Modal>
    </>
  );
}
