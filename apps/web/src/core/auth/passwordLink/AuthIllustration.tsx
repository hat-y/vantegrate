import React from 'react';

/** Decorative illustration of the brand panel. Colours come from the design tokens only. */
export function AuthIllustration({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 520 520"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="300" cy="260" r="210" className="stroke-surface/10" strokeWidth="2" />
      <circle cx="300" cy="260" r="150" className="stroke-surface/20" strokeWidth="2" />
      <path
        d="M470 150A210 210 0 1 1 210 70"
        className="stroke-vantios-arc"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <rect x="150" y="200" width="210" height="64" rx="16" className="fill-surface/95" />
      <rect x="170" y="222" width="120" height="8" rx="4" className="fill-vantios-ink/85" />
      <rect x="170" y="238" width="80" height="8" rx="4" className="fill-border-subtle" />
      <rect x="240" y="290" width="200" height="64" rx="16" className="fill-sellium" />
      <rect x="260" y="312" width="110" height="8" rx="4" className="fill-surface" />
      <rect x="260" y="328" width="140" height="8" rx="4" className="fill-sellium-soft" />
      <circle cx="440" cy="190" r="18" className="fill-vantios-arc" />
    </svg>
  );
}
