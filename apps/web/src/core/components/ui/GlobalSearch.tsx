'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Search, Command } from 'lucide-react';
import Modal from '@/core/components/ui/Modal';
import { matchSetupQuickFind } from '@/core/setup/quickFind';
import { usePublishedSetupNav } from '@/core/setup/components/SetupQuickFindContext';
import { SetupSearchInput } from '@/core/setup/components/SetupSearchInput';
import { SetupSearchResults } from '@/core/setup/components/SetupSearchResults';
import { useLauncherNavigation } from '@/core/navigation/useLauncherNavigation';
import { hrefFor } from '@/core/tabs/tabHref';

const plain = (text: string) =>
  text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** Every screen the person can reach, listed in the menu or not (S17). */
function ScreenSearch({ onNavigate }: { onNavigate: () => void }) {
  const { apps } = useLauncherNavigation();
  const [query, setQuery] = useState('');
  const wanted = plain(query);
  const hits = wanted
    ? apps.flatMap((app) =>
        app.tabs
          .filter((tab) => plain(tab.LABEL).includes(wanted))
          .map((tab) => ({ app, tab, href: hrefFor(app, tab) })),
      )
    : [];
  return (
    <div className="space-y-3 p-4">
      <input
        type="search"
        autoFocus
        aria-label="Buscar pantalla"
        placeholder="Buscar pantalla"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="min-h-10 w-full rounded-lg border border-border-subtle bg-surface px-3 text-sm text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      />
      {hits.length > 0 ? (
        <ul className="space-y-1">
          {hits.map(({ app, tab, href }) => (
            <li key={`${app.ID}-${tab.ID}`}>
              <Link
                href={href}
                onClick={onNavigate}
                className="flex min-h-10 items-center justify-between gap-3 rounded-lg px-3 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <span className="truncate">{tab.LABEL}</span>
                <span className="text-xs font-normal text-text-muted">{app.LABEL}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : wanted ? (
        <p role="status" className="text-sm text-text-muted">
          No encontramos pantallas con ese nombre.
        </p>
      ) : null}
    </div>
  );
}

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
            : 'Buscá una pantalla por su nombre.'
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
            <>
              <ScreenSearch onNavigate={close} />
              <p className="px-4 pb-4 text-xs text-text-muted" data-testid="global-search-unavailable">
                La búsqueda de registros aún no está disponible.
              </p>
            </>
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
