'use client';

import React, { forwardRef, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, CircleHelp, Settings } from 'lucide-react';
import { useMenuKeyboard } from '@/core/hooks/useMenuKeyboard';

export interface SuiteBarIconsProps {
  className?: string;
}

/**
 * Right-side suite bar icons.
 *
 *   • Configuration (gear) — Salesforce-style Setup affordance in the
 *     header. Click opens a popover with "Configuración" → /setup.
 *     Ayuda stays unavailable until a real destination ships.
 *
 * Accessibility: the trigger is a button with `aria-haspopup="menu"`
 * and `aria-expanded` reflecting the open state. Click-outside and
 * Escape both close the popover. Items use `role="menuitem"` so
 * screen readers announce the menu shape correctly.
 *
 * Light-mode only to match the rest of the Sellium design system
 * (see core/design-system/sellium.css).
 */
export const SuiteBarIcons = forwardRef<HTMLDivElement, SuiteBarIconsProps>(
  function SuiteBarIcons(props, ref) {
    const { className } = props;
    const [open, setOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const { triggerRef, menuRef: attachItems, onTriggerKeyDown, onMenuKeyDown } = useMenuKeyboard(open, setOpen);

    useEffect(() => {
      if (!open) return;

      const onPointer = (e: MouseEvent): void => {
        if (
          containerRef.current &&
          !containerRef.current.contains(e.target as Node)
        ) {
          setOpen(false);
        }
      };
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') {
          setOpen(false);
        }
      };

      document.addEventListener('mousedown', onPointer);
      document.addEventListener('keydown', onKey);
      return () => {
        document.removeEventListener('mousedown', onPointer);
        document.removeEventListener('keydown', onKey);
      };
    }, [open]);

    return (
      <div
        ref={ref}
        className={['flex items-center gap-3', className ?? ''].join(' ')}
      >
        <div ref={containerRef} className="relative">
          <button
            ref={triggerRef}
            onKeyDown={onTriggerKeyDown}
            type="button"
            data-testid="suite-bar-setup"
            aria-label="Configuración"
            aria-haspopup="menu"
            aria-expanded={open}
            title="Configuración"
            onClick={() => setOpen((value) => !value)}
            className={[
              'flex h-9 w-9 items-center justify-center rounded-lg',
              'text-text-main hover:bg-surface-alt hover:text-primary',
              'transition-colors focus:outline-none focus:ring-2 focus:ring-primary',
              open ? 'bg-surface-alt text-primary' : '',
            ].join(' ')}
          >
            <Settings className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
          </button>

          {open ? (
            <div
              role="menu"
              ref={attachItems}
              onKeyDown={onMenuKeyDown}
              aria-label="Menú de configuración"
              className="absolute right-0 top-full z-50 mt-2 w-60 rounded-lg border border-border-subtle bg-surface py-1 shadow-card"
            >
              <Link
                href="/setup"
                role="menuitem"
                onClick={() => setOpen(false)}
                className="flex items-center gap-3 px-3 py-2 text-sm text-text-main transition-colors hover:bg-surface-alt"
              >
                <Settings
                  className="h-4 w-4 text-text-muted"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span className="flex-1">Configuración</span>
                <ChevronRight
                  className="h-3.5 w-3.5 text-text-muted"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </Link>

              <div
                role="menuitem"
                aria-disabled="true"
                title="La ayuda aún no está disponible"
                className="flex cursor-not-allowed items-center gap-3 px-3 py-2 text-sm text-text-muted"
              >
                <CircleHelp className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                <span className="flex-1">Ayuda</span>
                <span className="text-xs">Próximamente</span>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    );
  },
);
