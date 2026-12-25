'use client';

/** A stored picture, whole, in a box of its own size: nothing moves while it loads or if it cannot. */

import { useState } from 'react';
import { pictureUrl } from '../client';

export default function Picture({
  id,
  alt,
  side,
  className,
  eager,
}: {
  id: string;
  alt: string;
  side: number;
  className: string;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === id) {
    return (
      <span
        role="img"
        aria-label={alt}
        className={`flex items-center justify-center overflow-hidden bg-surface-alt text-center text-xs text-text-muted ${className}`}
      >
        {side > 64 ? 'No se pudo cargar' : '—'}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- behind the session: the image optimizer cannot fetch it
    <img
      src={pictureUrl(id)}
      alt={alt}
      width={side}
      height={side}
      loading={eager ? undefined : 'lazy'}
      decoding="async"
      onError={() => setFailed(id)}
      className={`bg-surface-alt object-contain ${className}`}
    />
  );
}
