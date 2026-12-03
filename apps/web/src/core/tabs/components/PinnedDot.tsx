'use client';

import React from 'react';

export interface PinnedDotProps {
  label?: string;
  className?: string;
}

export function PinnedDot({ label = 'Fijada', className }: PinnedDotProps) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-block h-1.5 w-1.5 rounded-full bg-primary-strong ${className ?? ''}`}
    />
  );
}
