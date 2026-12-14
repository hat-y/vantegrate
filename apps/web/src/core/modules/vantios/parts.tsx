'use client';

import React from 'react';
import Image from 'next/image';
import { AppIcon } from '@/core/components/AppIcon';
import { Globe } from 'lucide-react';
import type { ViewContext } from './chatTypes';

/**
 * The VantiOS mark as inline SVG (geometry of the brand-kit chat button). Colours come from the
 * --color-vantios-* tokens via vantios.css; only the arc rotates (CSS `transform`, see
 * `--vantios-mark-spin`).
 */
export function VantiosMark({
  size,
  className = '',
  'aria-hidden': ariaHidden = true,
}: {
  size: number;
  className?: string;
  'aria-hidden'?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden={ariaHidden}
      focusable="false"
      className={`vantios-mark ${className}`.trim()}
      data-testid="vantios-mark"
    >
      <circle className="vantios-mark-disc" cx="32" cy="32" r="30" strokeWidth="1.5" />
      <g className="vantios-mark-arc">
        <path
          className="vantios-mark-arc-stroke"
          d="M14.5 20.5A21.5 21.5 0 1 1 20.5 50.5"
          strokeWidth="3.2"
          strokeLinecap="round"
        />
        <circle className="vantios-mark-arc-dot" cx="14.5" cy="20.5" r="2.6" />
      </g>
      <path
        className="vantios-mark-v"
        d="M19.2 19.2H24.6L32 39.4L39.4 19.2H44.8L34.6 46.8H29.4L19.2 19.2Z"
      />
    </svg>
  );
}

function initialsOf(name: string): string {
  const c = name.trim().charAt(0);
  return c ? c.toUpperCase() : 'U';
}

/** Same avatar as the top bar: the photo when there is one, otherwise the initial. */
export function UserAvatar({ username, avatarUrl }: { username: string; avatarUrl?: string }) {
  return (
    <span data-testid="vantios-user-avatar" className="vantios-avatar" aria-hidden="true">
      {avatarUrl ? (
        <Image src={avatarUrl} alt="" width={28} height={28} unoptimized />
      ) : (
        initialsOf(username)
      )}
    </span>
  );
}

export function viewLabel(view: ViewContext | null): string {
  return view ? `${view.appLabel} · ${view.tabLabel}` : 'VantegrateOS';
}

/** App icon of the current view, or a globe when the chat is not tied to a view. */
export function ViewIcon({ view, size = 14 }: { view: ViewContext | null; size?: number }) {
  if (view?.icon) return <AppIcon name={view.icon} size={size} aria-label="" />;
  return <Globe size={size} aria-hidden="true" />;
}
