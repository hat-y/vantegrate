// arch-guard-exempt-file: pre-existing JSX prop `apiName={apiName}` forwards the apiName to DeleteEntityButton; PR5a does not own this debt.
'use client';

// ---------------------------------------------------------------------------
// EntityActionsMenu — overflow menu for registry row + detail header.
//
// Menu portals to document.body with fixed positioning so overflow-x-auto
// on the table never clips Editar / Eliminar.
//
// DeleteEntityButton must stay mounted outside the portal: its ConfirmDialog
// also portals to body, and the menu's outside-click handler would otherwise
// unmount the button mid-confirm (Eliminar appears to do nothing).
// ---------------------------------------------------------------------------

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';
import { useMenuKeyboard } from '@/core/hooks/useMenuKeyboard';
import DeleteEntityButton from './DeleteEntityButton';
import { usePermissions } from './PermissionProvider';

export interface EntityActionsMenuProps {
  apiName: string;
  recordId: string;
  /** Opens the edit modal. Omit to hide Editar (delete-only menus). */
  onEdit?: () => void;
  noun?: string;
  /** Entries of the computer only, before the others (a phone offers them in the page). */
  extra?: ReadonlyArray<{ label: string; onSelect: () => void }>;
  /** Set on the page of the record: see DeleteEntityButton. */
  listHref?: string;
}

export default function EntityActionsMenu({
  apiName,
  recordId,
  onEdit,
  noun,
  listHref,
  extra = [],
}: EntityActionsMenuProps) {
  const { canEdit, canDelete } = usePermissions();
  const showEdit = Boolean(onEdit) && canEdit;
  const showDelete = canDelete;
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const { triggerRef, menuRef: attachItems, onTriggerKeyDown, onMenuKeyDown, returnFocus } = useMenuKeyboard(open, setOpen);
  const attachMenu = useCallback(
    (node: HTMLDivElement | null) => {
      menuRef.current = node;
      attachItems(node);
    },
    [attachItems],
  );

  useLayoutEffect(() => {
    if (!open || !rootRef.current) {
      setCoords(null);
      return;
    }
    const place = () => {
      const rect = rootRef.current!.getBoundingClientRect();
      const menuWidth = 176; // min-w-[11rem]
      const left = Math.min(
        Math.max(8, rect.right - menuWidth),
        window.innerWidth - menuWidth - 8,
      );
      setCoords({ top: rect.bottom + 4, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      // ConfirmDialog portals to body; treat it as inside the flow so we
      // do not close the menu solely because the dialog was clicked.
      if (
        target instanceof Element &&
        target.closest('[data-testid="confirm-dialog"]')
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    // OBJ-POLISH-UX-003: listen on `pointerdown` (mouse + touch + pen).
    // The old `mousedown` listener never fired on touch devices, so the
    // menu stayed open after a tap-outside on iOS / Android.
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const requestDelete = () => {
    returnFocus();
    setOpen(false);
    // Defer until after the portal unmounts so the stable trigger (outside
    // the menu) owns the confirm + soft-delete lifecycle.
    queueMicrotask(() => deleteTriggerRef.current?.click());
  };

  const menu =
    open && coords
      ? createPortal(
          <div
            ref={attachMenu}
            onKeyDown={onMenuKeyDown}
            id={menuId}
            role="menu"
            style={{ top: coords.top, left: coords.left }}
            className="fixed z-50 min-w-[11rem] rounded-md border border-border-subtle bg-surface py-1 shadow-md"
            data-testid="entity-actions-dropdown"
          >
            {extra.map((entry) => (
              <button
                key={entry.label}
                type="button"
                role="menuitem"
                className="block w-full min-h-9 px-3 py-2 text-left text-sm text-text-main hover:bg-surface-alt transition-colors focus-visible:outline-none focus-visible:bg-surface-alt max-sm:hidden"
                onClick={() => {
                  returnFocus();
                  setOpen(false);
                  entry.onSelect();
                }}
              >
                {entry.label}
              </button>
            ))}
            {showEdit ? (
              <button
                type="button"
                role="menuitem"
                className="block w-full min-h-11 sm:min-h-9 px-3 py-2 text-left text-sm text-text-main hover:bg-surface-alt transition-colors focus-visible:outline-none focus-visible:bg-surface-alt"
                data-testid="entity-actions-edit"
                onClick={() => {
                  returnFocus();
                  setOpen(false);
                  onEdit?.();
                }}
              >
                Editar
              </button>
            ) : null}
            {showDelete ? (
              <button
                type="button"
                role="menuitem"
                className="block w-full min-h-11 sm:min-h-9 px-3 py-2 text-left text-sm text-status-danger hover:bg-status-danger-soft/60 transition-colors focus-visible:outline-none focus-visible:bg-status-danger-soft/60"
                data-testid="entity-actions-delete"
                onClick={requestDelete}
              >
                Eliminar
              </button>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  if (!showEdit && !showDelete && extra.length === 0) return null;

  return (
    <div
      ref={rootRef}
      // With only the entries of the computer there is nothing to open on a phone.
      className={`relative inline-flex ${showEdit || showDelete ? '' : 'max-sm:hidden'}`}
      data-testid="entity-actions-menu"
    >
      <button
        ref={triggerRef}
        onKeyDown={onTriggerKeyDown}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="Acciones"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex size-11 sm:size-9 items-center justify-center rounded text-text-muted hover:bg-surface-alt hover:text-text-main transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        data-testid="entity-actions-trigger"
      >
        <MoreVertical className="h-4 w-4" aria-hidden="true" />
      </button>
      {menu}
      {showDelete ? (
        <div className="hidden" aria-hidden="true">
          <DeleteEntityButton
            ref={deleteTriggerRef}
            apiName={apiName}
            recordId={recordId}
            variant="button"
            noun={noun}
            listHref={listHref}
          />
        </div>
      ) : null}
    </div>
  );
}
