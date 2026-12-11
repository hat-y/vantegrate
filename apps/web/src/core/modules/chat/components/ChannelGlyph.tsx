'use client';

// ---------------------------------------------------------------------------
// ChannelGlyph — real app-icon badges for chat channels.
//
// Assets live in /public/channels/*.svg (official Simple Icons brand paths
// on each app's characteristic plate). ChannelAvatar uses these as the
// circular profile photo; this component is the compact badge form.
// ---------------------------------------------------------------------------

import { Mail } from 'lucide-react';
import { getChannelLabel } from '@/core/lib/format';

export type ChannelGlyphSize = 'sm' | 'md';

function normalizeChannel(channel: string | null | undefined): string {
  return (channel ?? '').trim().toLowerCase();
}

export function resolveChannelKind(
  channel: string | null | undefined,
): 'whatsapp' | 'instagram' | 'tiktok' | 'web' | 'email' | 'other' {
  const c = normalizeChannel(channel);
  if (c === 'whatsapp' || c === 'wa') return 'whatsapp';
  if (c === 'email' || c === 'mail' || c === 'correo') return 'email';
  if (c === 'instagram' || c === 'ig') return 'instagram';
  if (c === 'tiktok' || c === 'tt') return 'tiktok';
  if (c === 'web' || c === 'webchat' || c === 'website' || c === 'widget') {
    return 'web';
  }
  return 'other';
}

export const CHANNEL_ICON_SRC: Record<
  Exclude<ReturnType<typeof resolveChannelKind>, 'other' | 'email'>,
  string
> = {
  whatsapp: '/channels/whatsapp.svg',
  instagram: '/channels/instagram.svg',
  tiktok: '/channels/tiktok.svg',
  web: '/channels/web.svg',
};

/** Public path for a known channel icon, or null when unknown. */
export function getChannelIconSrc(
  channel: string | null | undefined,
): string | null {
  const kind = resolveChannelKind(channel);
  if (kind === 'other' || kind === 'email') return null;
  return CHANNEL_ICON_SRC[kind];
}

export interface ChannelGlyphProps {
  channel: string | null | undefined;
  size?: ChannelGlyphSize;
  className?: string;
}

/** Standalone channel app-icon badge. */
export default function ChannelGlyph({
  channel,
  size = 'sm',
  className = '',
}: ChannelGlyphProps) {
  const kind = resolveChannelKind(channel);
  const label = getChannelLabel(channel) || 'Canal';
  const dim = size === 'md' ? 'w-6 h-6' : 'w-5 h-5';
  if (kind === 'email') {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={`grid place-items-center rounded-[5px] bg-primary-soft text-primary ${dim} ${className}`}
      >
        <Mail className={size === 'md' ? 'size-3.5' : 'size-3'} aria-hidden />
      </span>
    );
  }
  const src =
    kind === 'other' ? CHANNEL_ICON_SRC.web : CHANNEL_ICON_SRC[kind];

  return (
    // eslint-disable-next-line @next/next/no-img-element -- static brand SVG from /public
    <img
      src={src}
      alt={label}
      title={label}
      width={size === 'md' ? 24 : 20}
      height={size === 'md' ? 24 : 20}
      draggable={false}
      className={`rounded-[5px] shadow-sm object-cover ${dim} ${className}`}
    />
  );
}
