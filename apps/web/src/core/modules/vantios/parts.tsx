'use client';

import React from 'react';
import Image from 'next/image';
import { AppIcon } from '@/core/components/AppIcon';
import { Globe } from 'lucide-react';
import type { ViewContext } from './chatTypes';

/** The VantiOS mark: VdeLogo, already cropped to its disc, in a round clip. */
export function VantiosMark({ size, className = '' }: { size: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`vantios-mark ${className}`}
      style={{ width: size, height: size }}
    >
      <Image
        src="/vantios/vdelogo.webp"
        alt=""
        width={size * 2}
        height={size * 2}
        unoptimized
        draggable={false}
      />
    </span>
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
