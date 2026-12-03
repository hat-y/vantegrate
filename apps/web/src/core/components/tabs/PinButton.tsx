'use client';

import React from 'react';
import { Pin } from 'lucide-react';

export interface PinButtonProps {
  pinned: boolean;
  onPin: () => void;
  onUnpin: () => void;
  className?: string;
}

export function PinButton({
  pinned,
  onPin,
  onUnpin,
  className,
}: PinButtonProps): React.ReactElement {
  const handleClick = (e: React.MouseEvent<HTMLButtonElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    (pinned ? onUnpin : onPin)();
  };

  const label = pinned ? 'Desfijar pestaña' : 'Fijar pestaña';

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={label}
      aria-pressed={pinned}
      title={label}
      data-testid="pin-button"
      data-pinned={pinned || undefined}
      className={[
        'inline-flex items-center justify-center rounded-md p-1 transition-colors',
        pinned
          ? 'text-primary-strong opacity-100 hover:bg-primary-soft focus-visible:bg-primary-soft focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none'
          : 'text-text-muted opacity-0 group-hover:opacity-100 focus-within:opacity-100 hover:opacity-100 hover:bg-surface-alt focus-visible:opacity-100 focus-visible:bg-surface-alt focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none',
        className ?? '',
      ].join(' ')}
    >
      <Pin
        className="h-4 w-4"
        strokeWidth={pinned ? 2.5 : 2}
        aria-hidden="true"
      />
    </button>
  );
}
