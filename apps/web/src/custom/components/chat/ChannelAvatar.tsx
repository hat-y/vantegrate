'use client';

// ---------------------------------------------------------------------------
// ChannelAvatar — channel app icon as the contact profile photo.
// ---------------------------------------------------------------------------

import { getChannelLabel } from '@/custom/lib/format';
import { getChannelIconSrc } from './ChannelGlyph';

export interface ChannelAvatarProps {
  channel: string | null | undefined;
  initials: string;
  /** Visual weight when the row/thread is selected (initials fallback only). */
  active?: boolean;
  /** Optional HITL / online status pip (thread header). */
  statusClassName?: string;
  className?: string;
  size?: 'md' | 'lg';
}

export default function ChannelAvatar({
  channel,
  initials,
  active = false,
  statusClassName,
  className = '',
  size = 'md',
}: ChannelAvatarProps) {
  const box = size === 'lg' ? 'w-11 h-11' : 'w-11 h-11';
  const iconSrc = getChannelIconSrc(channel);
  const label = getChannelLabel(channel) || 'Canal';

  return (
    <div className={`relative shrink-0 ${className}`}>
      {iconSrc ? (
        // eslint-disable-next-line @next/next/no-img-element -- static brand SVG from /public
        <img
          src={iconSrc}
          alt={label}
          title={label}
          width={44}
          height={44}
          draggable={false}
          className={`${box} rounded-full object-cover shadow-sm ring-1 ring-black/5 shrink-0`}
        />
      ) : (
        <div
          className={`${box} rounded-full flex items-center justify-center font-bold text-lg shrink-0 ${
            active
              ? 'bg-primary text-white'
              : 'bg-primary-soft text-primary'
          }`}
          aria-hidden
        >
          {initials}
        </div>
      )}
      {statusClassName ? (
        <div
          className={`absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 border-[3px] border-white rounded-full ${statusClassName}`}
          aria-hidden
        />
      ) : null}
    </div>
  );
}
