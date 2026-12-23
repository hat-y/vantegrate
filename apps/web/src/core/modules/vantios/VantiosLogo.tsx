import React from 'react';

/**
 * The static mark of VantiOS, the drawing of the favicon (`app/icon.svg`): the V inside the open
 * ring. Everywhere outside the chat; the chat itself uses the animated `VantiosMark`. The view box
 * is cropped to the ring so it reads at any size.
 */
export function VantiosLogo({ size, className = '' }: { size: number; className?: string }) {
  return (
    <svg
      viewBox="8 8 48 48"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={`vantios-logo block shrink-0 ${className}`.trim()}
      data-testid="vantios-logo"
    >
      <path
        d="M20.2 15.2A20.6 20.6 0 1 1 17.4 46.6"
        stroke="var(--color-vantios-arc)"
        strokeWidth="3.2"
        strokeLinecap="butt"
      />
      <circle cx="19.6" cy="14.7" r="2.6" fill="var(--color-vantios-arc)" />
      <circle cx="16.8" cy="47.2" r="2.6" fill="var(--color-vantios-arc)" />
      <path d="M18.8 18.5H23.7L32 39L40.3 18.5H45.2L34.6 46.5H29.4L18.8 18.5Z" fill="var(--color-vantios-ink)" />
    </svg>
  );
}
