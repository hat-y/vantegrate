'use client';

/**
 * ChatThreadMenu — the ⋮ menu of the thread header. A popover on laptop and
 * desktop, a bottom sheet on phone. Arrow keys move, Escape closes and returns
 * focus to the trigger, an item closes the menu first and then acts.
 */

import { useEffect, useRef, useState } from 'react';
import { Ban, EllipsisVertical, ExternalLink, FileText, FolderInput, Image as ImageIcon, Info, ListTree } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import Modal from '@/core/components/ui/Modal';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import { ChatApiError, blockContact, getCustomerLink, unblockContact } from '@/core/modules/chat/lib/chatApi';
import { invalidateConsole, useFoldersQuery } from '@/core/modules/chat/lib/chatConsoleQueries';
import { useChatConsoleChrome, type DrawerTab } from './ChatConsoleChrome';

const ITEMS: { tab: DrawerTab; label: string; Icon: typeof Info; phoneOnly?: boolean }[] = [
  { tab: 'detalles', label: 'Detalles', Icon: Info, phoneOnly: true },
  { tab: 'resumen', label: 'Resumen', Icon: FileText },
  { tab: 'registro', label: 'Registro', Icon: ListTree },
  { tab: 'multimedia', label: 'Multimedia', Icon: ImageIcon },
];

export default function ChatThreadMenu({
  conversationId,
  heading,
  blocked,
}: {
  conversationId: string;
  heading?: string;
  blocked: boolean;
}) {
  const { breakpoint, openDrawer } = useChatConsoleChrome();
  const phone = breakpoint === 'phone';
  const [open, setOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [fichaError, setFichaError] = useState<string | null>(null);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const queryClient = useQueryClient();
  const perms = useEffectivePermissions();
  const canSend = canUseChatTool(perms, CHAT_TOOL.send);
  const canOpenCustomer = canUseChatTool(perms, 'customers:read');
  const folders = useFoldersQuery(open && foldersOpen && canSend);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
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
    setMoveError(null);
    try {
      if (blocked) await unblockContact(conversationId);
      else await blockContact(conversationId);
      await queryClient.invalidateQueries({ queryKey: ['chat-console', 'block', conversationId] });
      await queryClient.invalidateQueries({ queryKey: ['chat-console', 'blocked'] });
      setConfirmBlock(false);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'No se pudo actualizar el bloqueo.');
    } finally {
      setBlocking(false);
    }
  }

  function close(refocus: boolean) {
    setOpen(false);
    setFoldersOpen(false);
    setMoveError(null);
    if (refocus) triggerRef.current?.focus();
  }

  async function moveTo(folderId: string | null) {
    setMoveError(null);
    try {
      const res = await fetch(`/api/chat/folder/${conversationId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        throw new Error(body.message ?? body.error ?? `Error ${res.status}`);
      }
      void invalidateConsole(queryClient);
      close(true);
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'No se pudo mover la conversación.');
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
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
        className={`inline-flex ${size} items-center justify-center rounded-lg border border-border-strong bg-surface hover:bg-surface-alt`}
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
              <p className="px-2 py-2 text-xs font-medium tracking-wide text-text-muted">{heading}</p>
            ) : null}
            {canSend ? (
              <button
                type="button"
                role="menuitem"
                aria-expanded={foldersOpen}
                onClick={() => setFoldersOpen((value) => !value)}
                className={`flex w-full items-center gap-2 rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt ${
                  phone ? 'h-11 px-2 text-base' : 'h-8 px-2 text-sm'
                }`}
              >
                <FolderInput className="h-4 w-4" aria-hidden />
                Mover a carpeta
              </button>
            ) : null}
            {foldersOpen ? (
              folders.isPending ? (
                <p className="px-2 py-2 text-xs text-text-muted">Cargando carpetas…</p>
              ) : folders.isError ? (
                <p role="alert" className="px-2 py-2 text-xs text-status-danger">
                  No se pudieron cargar las carpetas.
                </p>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void moveTo(null)}
                    className={`flex w-full items-center rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt ${
                      phone ? 'h-11 px-8 text-base' : 'h-8 px-8 text-sm'
                    }`}
                  >
                    Sin carpeta
                  </button>
                  {(folders.data?.folders ?? [])
                    .filter((folder) => !folder.archivedAt)
                    .map((folder) => (
                      <button
                        key={folder.id}
                        type="button"
                        role="menuitem"
                        onClick={() => void moveTo(folder.id)}
                        className={`flex w-full items-center rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt ${
                          phone ? 'h-11 px-8 text-base' : 'h-8 px-8 text-sm'
                        }`}
                      >
                        {folder.label}
                      </button>
                    ))}
                </>
              )
            ) : null}
            {moveError ? (
              <p role="alert" className="px-2 py-1 text-xs text-status-danger">
                {moveError}
              </p>
            ) : null}
            {ITEMS.filter((it) => phone || !it.phoneOnly).map(({ tab, label, Icon }) => (
              <button
                key={tab}
                type="button"
                role="menuitem"
                onClick={() => {
                  close(true);
                  openDrawer(tab, triggerRef.current);
                }}
                className={`flex w-full items-center gap-2 rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt ${
                  phone ? 'h-11 px-2 text-base' : 'h-8 px-2 text-sm'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden />
                {label}
              </button>
            ))}
            {canOpenCustomer ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => void openFicha()}
                className={`flex w-full items-center gap-2 rounded text-left hover:bg-surface-alt focus-visible:bg-surface-alt ${
                  phone ? 'h-11 px-2 text-base' : 'h-8 px-2 text-sm'
                }`}
              >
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
                onClick={() => {
                  setOpen(false);
                  setConfirmBlock(true);
                }}
                className={`flex w-full items-center gap-2 rounded text-left text-status-danger hover:bg-surface-alt focus-visible:bg-surface-alt ${
                  phone ? 'h-11 px-2 text-base' : 'h-8 px-2 text-sm'
                }`}
              >
                <Ban className="h-4 w-4" aria-hidden />
                {blocked ? 'Desbloquear contacto' : 'Bloquear contacto'}
              </button>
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
            ? 'Va a volver a poder escribir y a recibir respuestas.'
            : 'No vas a recibir más mensajes de este contacto y nadie le va a responder. Podés desbloquearlo desde Contactos bloqueados.'
        }
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmBlock(false)}
              className="h-9 rounded-lg border border-border-strong px-3 text-sm hover:bg-surface-alt"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={blocking}
              onClick={() => void confirmToggleBlock()}
              className="h-9 rounded-lg border border-primary bg-primary px-3 text-sm font-semibold text-text-main hover:bg-primary-soft disabled:opacity-60"
            >
              {blocked ? 'Desbloquear' : 'Bloquear'}
            </button>
          </div>
        }
      >
        {moveError ? (
          <p role="alert" className="text-sm text-status-danger">
            {moveError}
          </p>
        ) : null}
      </Modal>
    </div>
  );
}
