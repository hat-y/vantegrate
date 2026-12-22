'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Search, Command } from 'lucide-react';
import Modal from '@/core/components/ui/Modal';
import { matchSetupQuickFind } from '@/core/setup/quickFind';
import { usePublishedSetupNav } from '@/core/setup/components/SetupQuickFindContext';
import { SetupSearchInput } from '@/core/setup/components/SetupSearchInput';
import { SetupSearchResults } from '@/core/setup/components/SetupSearchResults';

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * The header search (Cmd/Ctrl+K). Inside Setup it finds settings first, and «/» opens it too.
 *
 * Record search is not wired yet. Outside Setup the modal stays available as an honest
 * placeholder so the accelerator does not advertise fake results.
 */
export default function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const router = useRouter();
  const nav = usePublishedSetupNav();
  const inSetup = nav !== null;
  const wanted = query.trim();
  const hits = useMemo(
    () => (nav && wanted ? matchSetupQuickFind(nav, wanted).hits : []),
    [nav, wanted],
  );
  const close = () => {
    setOpen(false);
    setQuery('');
  };

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      const { key, metaKey, ctrlKey, altKey } = event;
      if (key === 'k' && (metaKey || ctrlKey)) {
        event.preventDefault();
        setOpen((isOpen) => !isOpen);
        return;
      }
      if (!inSetup || key !== '/' || metaKey || ctrlKey || altKey || typing(event.target)) return;
      event.preventDefault();
      setOpen(true);
    };
    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, [inSetup]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={inSetup ? 'Buscar en Configuración' : 'Abrir búsqueda'}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`flex items-center gap-2 px-3 py-1.5 text-sm text-text-muted bg-surface-alt hover:bg-surface border border-border-subtle hover:border-border-strong rounded-lg shadow-sm transition-all group ${inSetup ? 'w-80' : 'w-64'}`}
      >
        <Search className="w-4 h-4 text-text-muted group-hover:text-primary transition-colors" />
        <span className="flex-1 text-left">{inSetup ? 'Buscar en Configuración' : 'Buscar…'}</span>
        <kbd className="hidden sm:inline-flex items-center gap-1 font-body text-xs font-semibold bg-background border border-border-subtle px-1.5 rounded text-text-muted">
          <Command className="w-3 h-3" aria-hidden="true" />
          <span>K</span>
        </kbd>
      </button>

      <Modal
        description={
          inSetup
            ? 'Encontrá un ajuste por su nombre o por lo que hace.'
            : 'Buscá registros por nombre, identificación o estado.'
        }
        open={open}
        onClose={close}
        title={inSetup ? 'Buscar en Configuración' : 'Búsqueda'}
        size="lg"
      >
        <div className="flex flex-col">
          {inSetup ? (
            <div className="space-y-3 p-4" data-tone="neutral">
              <SetupSearchInput
                label="Buscar en Configuración"
                hideLabel
                value={query}
                onChange={setQuery}
                placeholder="Buscar en Configuración"
                resultStatus={wanted ? (hits.length === 1 ? '1 resultado' : `${hits.length} resultados`) : ''}
                onSubmitSearch={() => {
                  if (!hits[0]) return;
                  close();
                  router.push(hits[0].href);
                }}
              />
              {wanted ? (
                <SetupSearchResults
                  query={wanted}
                  hits={hits}
                  onClear={() => setQuery('')}
                  onNavigate={close}
                />
              ) : null}
            </div>
          ) : (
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
          )}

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
