'use client';

import React from 'react';
import Image from 'next/image';
import { AppIcon } from '@/core/components/AppIcon';
import { Globe } from 'lucide-react';
import type { ViewContext } from './chatTypes';

/**
 * The ANIMATED mark, only for the chat (panel header and messages); anywhere else use `VantiosLogo`.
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
          d="M20.2 15.2A20.6 20.6 0 1 1 17.4 46.6"
          strokeWidth="3.2"
          strokeLinecap="butt"
        />
        <circle className="vantios-mark-arc-dot" cx="19.6" cy="14.7" r="2.6" />
        <circle className="vantios-mark-arc-dot" cx="16.8" cy="47.2" r="2.6" />
      </g>
      <path
        className="vantios-mark-v"
        d="M18.8 18.5H23.7L32 39L40.3 18.5H45.2L34.6 46.5H29.4L18.8 18.5Z"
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
