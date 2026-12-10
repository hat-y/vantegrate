import type { ReactNode } from 'react';

export interface AppIconProps {
  /** Icon identifier resolved by the registered-icons map. */
  name: string | null;
  /** Width/height in pixels (default: 36). */
  size?: number;
  className?: string;
  /** Accessible label for the SVG (default: the icon's display name). */
  'aria-label'?: string;
}

/** Registry of icon-name → renderer functions. */
export type AppIconMap = Readonly<Record<string, (props: AppIconProps) => ReactNode>>;

let iconRegistry: AppIconMap = {};

/**
 * Register one or more icon renderers into the global icon registry.
 * Merges with any prior-registered icons (last-write-wins on key
 * collisions). Call once at boot, before any `<AppIcon>` renders.
 */
export function setIconRegistry(map: AppIconMap): void {
  iconRegistry = { ...iconRegistry, ...map };
}

/** Read the current icon registry (useful for tests/debugging). */
export function getIconRegistry(): Readonly<AppIconMap> {
  return iconRegistry;
}

// ---------------------------------------------------------------------------
// Fallback icon
// ---------------------------------------------------------------------------

function FallbackIcon({
  size = 24,
  className,
  name,
  'aria-label': ariaLabel,
}: AppIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      role="img"
      aria-label={ariaLabel ?? name ?? 'Ícono desconocido'}
      className={className}
    >
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Public component
// ---------------------------------------------------------------------------

/**
 * Render the icon registered under `name`.
 *
 * - `null` / `undefined` / `""` → renders nothing (caller's label
 *   fallback — usually first-letter uppercase — kicks in).
 * - Known icon name → renders the component registered via
 *   `setIconRegistry()`.
 * - Unknown icon name → renders a neutral outline placeholder so
 *   the UI doesn't silently collapse.
 */
export function AppIcon(props: AppIconProps): ReactNode {
  const { name, size = 36, className, 'aria-label': ariaLabel } = props;

  if (name == null || name === '') {
    return null;
  }

  const IconComponent = iconRegistry[name];
  if (!IconComponent) {
    return (
      <FallbackIcon
        name={name}
        size={size}
        className={className}
        aria-label={ariaLabel}
      />
    );
  }

  return <>{IconComponent({ name, size, className, 'aria-label': ariaLabel })}</>;
}
