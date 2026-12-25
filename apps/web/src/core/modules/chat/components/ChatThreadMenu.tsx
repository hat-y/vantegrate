'use client';

/**
 * ChatThreadMenu — the ⋮ menu of the thread header. A popover on laptop and
 * desktop, a bottom sheet on phone. Arrow keys move, Escape closes and returns
 * focus to the trigger, an item closes the menu first and then acts.
 *
 * Order of the Salesforce compact menu: Resumen, Descartar, Ver registro,
 * Multimedia, then the folders ("Archivar en") and Cerrar / Reabrir.
 */

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  Check,
  EllipsisVertical,
  ExternalLink,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Info,
  ListTree,
  Lock,
  LockOpen,
  XCircle,
} from 'lucide-react';
import Modal from '@/core/components/ui/Modal';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import { ChatApiError, blockContact, getCustomerLink, unblockContact } from '@/core/modules/chat/lib/chatApi';
import { blockErrorMessage } from '@/core/modules/chat/lib/chatMessages';
import { useFoldersQuery } from '@/core/modules/chat/lib/chatConsoleQueries';
import { useChatConsoleChrome, type DrawerTab } from './ChatConsoleChrome';
import { useChatConsoleMode } from './ChatConsoleMode';

const DRAWER_ITEMS: { tab: DrawerTab; label: string; Icon: typeof Info }[] = [
  { tab: 'resumen', label: 'Resumen', Icon: FileText },
  { tab: 'multimedia', label: 'Multimedia', Icon: ImageIcon },
  { tab: 'detalles', label: 'Detalles', Icon: Info },
  { tab: 'registro', label: 'Registro', Icon: ListTree },
];

/** An action of the header that a phone has no room for. */
export interface ChatThreadMenuItem {
  label: string;
  Icon: typeof Info;
  onSelect?: () => void;
  href?: string;
  newTab?: boolean;
}

export interface ChatThreadMenuProps {
  extras?: ChatThreadMenuItem[];
  /** What the header of a phone has no room to say. */
  info?: string[];
  conversationId: string;
  heading?: string;
  /** The contact is blocked; the item then offers to unblock. */
  blocked?: boolean;
  isClosed?: boolean;
  /** Cerrar / Reabrir; no item without it (no permission). */
  onToggleClosed?: () => void;
  /** Descartar; only offered when the conversation needs a person. */
  onDiscard?: () => void;
  /** Ver registro; only when the conversation is linked to a record. */
  recordHref?: string | null;
  /** Folder the conversation is in; "Archivar en" lists the folders. */
  folderId?: string | null;
  onFile?: (folderId: string | null) => void;
  busy?: boolean;
}

export default function ChatThreadMenu({
  extras = [],
  info = [],
  conversationId,
  heading,
  blocked = false,
  isClosed = false,
  onToggleClosed,
  onDiscard,
  recordHref = null,
  folderId = null,
  onFile,
  busy = false,
}: ChatThreadMenuProps) {
  const { breakpoint, openDrawer } = useChatConsoleChrome();
  const { mode } = useChatConsoleMode();
  const phone = breakpoint === 'phone';
  const [open, setOpen] = useState(false);
  const [fichaError, setFichaError] = useState<string | null>(null);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [blockError, setBlockError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const queryClient = useQueryClient();
  const perms = useEffectivePermissions();
  const canSend = canUseChatTool(perms, CHAT_TOOL.send);
  const canOpenCustomer = canUseChatTool(perms, 'customers:read');
  const folders = useFoldersQuery(mode, open && !!onFile);

  async function openFicha() {
    setFichaError(null);
    try {
      const link = await getCustomerLink(conversationId);
      window.open(`/sellium/customers/${link.id}`, '_blank', 'noopener');
      close(true);
    } catch (err) {
      setFichaError(
        err instanceof ChatApiError && err.status === 404
          ? 'Este contacto no tiene una ficha de cliente.'
          : 'No se pudo abrir la ficha.',
      );
    }
  }

  async function confirmToggleBlock() {
    setBlocking(true);
    setBlockError(null);
    try {
      if (blocked) await unblockContact(conversationId);
      else await blockContact(conversationId);
      await queryClient.invalidateQueries({ queryKey: ['chat-console', 'block', conversationId] });
      await queryClient.invalidateQueries({ queryKey: ['chat-console', 'blocked'] });
      setConfirmBlock(false);
      close(true);
    } catch (err) {
      setBlockError(blockErrorMessage(err));
    } finally {
      setBlocking(false);
    }
  }

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !triggerRef.current?.contains(t)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(i + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close(false);
    }
  }

  const ROW = `flex w-full items-center gap-2 rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt disabled:opacity-60 ${
    phone ? 'h-11 px-2 text-base' : 'h-8 px-2 text-sm'
  }`;
  const drawerItem = ({ tab, label, Icon }: (typeof DRAWER_ITEMS)[number]) => (
    <button
      key={tab}
      type="button"
      role="menuitem"
      onClick={() => {
        close(true);
        openDrawer(tab, triggerRef.current);
      }}
      className={ROW}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {label}
    </button>
  );

  const size = phone ? 'h-11 w-11' : 'h-8 w-8';
  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Más acciones"
        title="Más acciones"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex ${size} items-center justify-center rounded-lg bg-surface hover:bg-surface-alt ${
          phone ? '' : 'border border-border-strong'
        }`}
      >
        <EllipsisVertical className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <>
          {phone ? (
            <div aria-hidden className="fixed inset-0 z-40 bg-deep-navy/50" onClick={() => close(false)} />
          ) : null}
          <div
            ref={menuRef}
            role="menu"
            aria-label="Más acciones"
            onKeyDown={onKeyDown}
            className={`z-50 bg-surface p-1 shadow-modal ${
              phone
                ? 'fixed inset-x-0 bottom-0 max-h-[80dvh] overflow-auto rounded-t-xl p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]'
                : 'absolute right-0 top-full mt-1 min-w-[200px] rounded-lg border border-border-subtle'
            }`}
          >
            {phone && heading ? (
              <div className="px-2 py-2">
                <p className="break-words text-base font-semibold text-text-main">{heading}</p>
                <ul data-testid="thread-menu-info" className="text-sm text-text-muted">
                  {info.map((line) => (
                    <li key={line} className="break-words">
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {extras.map(({ label, Icon, onSelect, href, newTab }) =>
              href ? (
                <a
                  key={label}
                  role="menuitem"
                  href={href}
                  {...(newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                  onClick={() => close(false)}
                  className={ROW}
                >
                  <Icon className="h-4 w-4" aria-hidden />
                  {label}
                </a>
              ) : (
                <button
                  key={label}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close(true);
                    onSelect?.();
                  }}
                  className={ROW}
                >
                  <Icon className="h-4 w-4" aria-hidden />
                  {label}
                </button>
              ),
            )}
            {DRAWER_ITEMS.slice(0, 1).map(drawerItem)}
            {onDiscard ? (
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  close(true);
                  onDiscard();
                }}
                className={ROW}
              >
                <XCircle className="h-4 w-4" aria-hidden />
                Descartar
              </button>
            ) : null}
            {recordHref ? (
              <Link role="menuitem" href={recordHref} onClick={() => close(false)} className={ROW}>
                <ExternalLink className="h-4 w-4" aria-hidden />
                Ver registro
              </Link>
            ) : null}
            {canOpenCustomer ? (
              <button type="button" role="menuitem" onClick={() => void openFicha()} className={ROW}>
                <ExternalLink className="h-4 w-4" aria-hidden />
                Ver ficha del cliente
              </button>
            ) : null}
            {fichaError ? (
              <p role="alert" className="px-2 py-1 text-xs text-status-danger">
                {fichaError}
              </p>
            ) : null}
            {canSend ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => setConfirmBlock(true)}
                className={`${ROW} text-status-danger`}
              >
                <Ban className="h-4 w-4" aria-hidden />
                {blocked ? 'Desbloquear contacto' : 'Bloquear contacto'}
              </button>
            ) : null}
            {DRAWER_ITEMS.slice(1).map(drawerItem)}
            {onFile ? (
              <>
                <div role="separator" className="my-1 border-t border-border-subtle" />
                <p className="flex items-center gap-2 px-2 py-1 text-xs font-medium tracking-wide text-text-muted">
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden />
                  Archivar en
                </p>
                {folders.isPending ? (
                  <p role="status" className="px-2 py-1 text-xs text-text-muted">
                    Cargando carpetas…
                  </p>
                ) : folders.isError ? (
                  <p role="alert" className="px-2 py-1 text-xs text-status-danger">
                    No se pudieron cargar las carpetas.{' '}
                    <button type="button" className="font-semibold underline" onClick={() => void folders.refetch()}>
                      Reintentar
                    </button>
                  </p>
                ) : (
                  <>
                    {folderId ? (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={false}
                        disabled={busy}
                        onClick={() => {
                          close(true);
                          onFile(null);
                        }}
                        className={ROW}
                      >
                        <span className="h-4 w-4" aria-hidden />
                        Sin carpeta
                      </button>
                    ) : null}
                    {(folders.data?.folders ?? []).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={f.id === folderId}
                        disabled={busy}
                        onClick={() => {
                          close(true);
                          if (f.id !== folderId) onFile(f.id);
                        }}
                        className={ROW}
                      >
                        {f.id === folderId ? (
                          <Check className="h-4 w-4" aria-hidden />
                        ) : (
                          <span className="h-4 w-4" aria-hidden />
                        )}
                        {f.label}
                      </button>
                    ))}
                  </>
                )}
              </>
            ) : null}
            {onToggleClosed ? (
              <>
                <div role="separator" className="my-1 border-t border-border-subtle" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={() => {
                    close(true);
                    onToggleClosed();
                  }}
                  className={ROW}
                >
                  {isClosed ? <LockOpen className="h-4 w-4" aria-hidden /> : <Lock className="h-4 w-4" aria-hidden />}
                  {isClosed ? 'Reabrir' : 'Cerrar'}
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : null}
      <Modal
        open={confirmBlock}
        onClose={() => {
          if (!blocking) setConfirmBlock(false);
        }}
        title={blocked ? '¿Desbloquear a este contacto?' : '¿Bloquear a este contacto?'}
        description={
          blocked
            ? 'Va a poder escribir de nuevo y el bot va a poder responderle.'
            : 'No van a entrar mensajes nuevos ni respuestas hasta que lo desbloquees.'
        }
        size="sm"
      >
        {blockError ? (
          <p role="alert" className="mb-3 text-sm text-status-danger">
            {blockError}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmBlock(false)}
            disabled={blocking}
            className="h-9 rounded-lg border border-border-strong px-3 text-sm"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void confirmToggleBlock()}
            disabled={blocking}
            className="h-9 rounded-lg border border-primary bg-primary px-3 text-sm text-text-main hover:bg-primary-soft disabled:opacity-60"
          >
            {blocked ? 'Desbloquear' : 'Bloquear'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
