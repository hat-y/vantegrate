'use client';

import React, { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useLogout } from '@/core/auth/useLogout';
import { KeyRound, LogOut, Settings, User } from 'lucide-react';

interface UserProfileDropdownProps {
  username: string;
  profile: string;
  /** The readable role from `/me` (user-profile S1); it wins over the `profile` fallback. */
  roleLabel?: string | null;
  /** `setup:manage` from /me (S23): gates the Configuración entry, not the profile label. */
  canManageSetup: boolean;
}

const PROFILE_LABELS: Record<string, string> = {
  admin: 'Administrador',
  user: 'Usuario',
};

function formatProfileLabel(profile: string): string {
  const key = profile.trim().toLowerCase();
  return PROFILE_LABELS[key] ?? profile;
}

export function UserProfileDropdown({
  username,
  profile,
  roleLabel,
  canManageSetup,
}: UserProfileDropdownProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const logout = useLogout();
  const profileLabel = roleLabel?.trim() || formatProfileLabel(profile);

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
          aria-label="Menú de cuenta"
          className="absolute right-0 top-full mt-1 w-56 bg-surface border border-border-subtle rounded-xl shadow-card py-2 z-50 animate-in fade-in zoom-in-95 duration-100"
        >
          <div className="px-4 py-2 border-b border-border-subtle mb-2 md:hidden">
            <p className="text-sm font-bold text-text-main">{username}</p>
            <p className="text-xs text-text-muted">{profileLabel}</p>
          </div>

          <div
            role="menuitem"
            aria-disabled="true"
            title="El perfil aún no está disponible"
            className="w-full text-left px-4 py-2 text-sm text-text-muted flex items-center gap-3 cursor-not-allowed"
          >
            <User className="w-4 h-4" />
            <span className="flex-1">Mi perfil</span>
            <span className="text-xs">Próximamente</span>
          </div>

          <Link
            href="/account/password"
            role="menuitem"
            className="w-full text-left px-4 py-2 text-sm text-text-main hover:bg-surface-alt hover:text-primary transition-colors flex items-center gap-3"
            onClick={() => setOpen(false)}
          >
            <KeyRound className="w-4 h-4 text-text-muted" />
            Cambiar contraseña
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
