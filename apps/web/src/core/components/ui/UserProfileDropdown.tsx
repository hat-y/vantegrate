'use client';

import React, { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useLogout } from '@/core/auth/useLogout';
import { LogOut, Settings, User } from 'lucide-react';
import { useMenuKeyboard } from '@/core/hooks/useMenuKeyboard';

interface UserProfileDropdownProps {
  username: string;
  /** Hierarchy profile key; no longer shown (the menu shows the permission set). */
  profile?: string;
  /** The main permission set from `/me` (user-profile S1, L6); `null` shows «Sin conjunto de permisos». */
  permissionSetLabel?: string | null;
  /** `setup:manage` from /me (S23): gates the Configuración entry, not the profile label. */
  canManageSetup: boolean;
}

export function UserProfileDropdown({
  username,
  permissionSetLabel,
  canManageSetup,
}: UserProfileDropdownProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const logout = useLogout();
  const { triggerRef, menuRef: attachItems, onTriggerKeyDown, onMenuKeyDown } = useMenuKeyboard(open, setOpen);
  const profileLabel = permissionSetLabel?.trim() || 'Sin conjunto de permisos';

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const initials = username ? username.charAt(0).toUpperCase() : 'U';

  return (
    <div ref={containerRef} className="relative z-50">
      <button
        ref={triggerRef}
        onKeyDown={onTriggerKeyDown}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Cuenta de ${username}, ${profileLabel}`}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-3 hover:bg-surface-alt p-1.5 rounded-lg transition-colors text-left focus:outline-none focus:ring-2 focus:ring-primary"
      >
        <div className="hidden xl:flex flex-col text-right">
          <span className="text-sm font-bold text-text-main leading-none mb-1">
            {username}
          </span>
          <span className="text-[11px] font-medium text-text-muted leading-none tracking-wide">
            {profileLabel}
          </span>
        </div>
        <div className="w-9 h-9 rounded-full bg-primary-soft text-primary font-bold flex items-center justify-center overflow-hidden shadow-sm border border-primary-soft">
          {initials}
        </div>
      </button>

      {open && (
        <div
          role="menu"
          ref={attachItems}
          onKeyDown={onMenuKeyDown}
          aria-label="Menú de cuenta"
          className="absolute right-0 top-full mt-1 w-56 bg-surface border border-border-subtle rounded-xl shadow-card py-2 z-50 animate-in fade-in zoom-in-95 duration-100"
        >
          <div className="px-4 py-2 border-b border-border-subtle mb-2 md:hidden">
            <p className="text-sm font-bold text-text-main">{username}</p>
            <p className="text-xs text-text-muted">{profileLabel}</p>
          </div>

          <Link
            href="/account"
            role="menuitem"
            className="w-full text-left px-4 py-2 text-sm text-text-main hover:bg-surface-alt hover:text-primary transition-colors flex items-center gap-3"
            onClick={() => setOpen(false)}
          >
            <User className="w-4 h-4 text-text-muted" />
            Mi perfil
          </Link>

          {canManageSetup ? (
            <Link
              href="/setup"
              role="menuitem"
              className="w-full text-left px-4 py-2 text-sm text-text-main hover:bg-surface-alt hover:text-primary transition-colors flex items-center gap-3"
              onClick={() => setOpen(false)}
            >
              <Settings className="w-4 h-4 text-text-muted" />
              Configuración
            </Link>
          ) : null}

          <div className="h-px bg-border-subtle my-2" />

          <button
            type="button"
            role="menuitem"
            className="w-full text-left px-4 py-2 text-sm text-status-danger hover:bg-status-danger-soft transition-colors flex items-center gap-3 font-medium"
            onClick={() => {
              setOpen(false);
              void logout();
            }}
          >
            <LogOut className="w-4 h-4" />
            Cerrar sesión
          </button>
        </div>
      )}
    </div>
  );
}
