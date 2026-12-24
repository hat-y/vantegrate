import type { ReactNode } from 'react';
import type { RecordIconName } from '@/core/lib/registry/recordLayouts';

/** Two-tone record icons, the family of Setup: navy strokes, one gold part, no tile. */
const GOLD = 'stroke-vantios-arc';

const PATHS: Record<RecordIconName, ReactNode> = {
  order: (
    <>
      <path d="M5.5 8h13l1.2 12.5H4.3z" />
      <path className={GOLD} d="M8.5 11.5V7a3.5 3.5 0 0 1 7 0v4.5" />
    </>
  ),
  product: (
    <>
      <path d="M3.5 7.8 12 3.3l8.5 4.5v8.4L12 20.7l-8.5-4.5zM3.5 7.8 12 12.3l8.5-4.5M12 12.3v8.4" />
      <path className={GOLD} d="m7.7 5.6 8.5 4.5v3.6" />
    </>
  ),
  customer: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path className={GOLD} d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  document: (
    <>
      <path d="M14 3H6v18h12.5V7.5zM14 3v4.5h4.5" />
      <path className={GOLD} d="M9.5 12.5H15M9.5 16.5H13" />
    </>
  ),
  record: (
    <>
      <rect x="4" y="3.5" width="16" height="17" rx="2" />
      <path className={GOLD} d="M8 9h8M8 13h5" />
    </>
  ),
};

export default function RecordIcon({ name }: { name: RecordIconName }) {
  return (
    <svg
      className="size-10 shrink-0 text-primary sm:size-12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-testid="record-icon"
      data-icon={name}
    >
      {PATHS[name]}
    </svg>
  );
}
