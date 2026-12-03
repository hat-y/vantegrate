/**
 * StatusBadge — semantic state chip for Operate tables and headers.
 *
 * Matches the dashboard registry chip: compact uppercase, rounded-md,
 * soft fill + tinted border. Avoids rounded-full SaaS pills so entity
 * lists stay in the Vantegrate OS console family.
 */

import React from 'react';

export type StatusBadgeStatus =
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'neutral'
  /** Active / current-state chip aligned with StatusPath navy. */
  | 'primary';

export interface StatusBadgeProps {
  status: StatusBadgeStatus;
  children?: React.ReactNode;
  className?: string;
  'aria-label'?: string;
}

const STATUS_CLASSES: Record<StatusBadgeStatus, string> = {
  success:
    'bg-status-success-soft text-status-success border-status-success/25',
  warning:
    'bg-status-warning-soft text-status-warning border-status-warning/30',
  danger: 'bg-status-danger-soft text-status-danger border-status-danger/25',
  info: 'bg-status-info-soft text-status-info border-status-info/25',
  neutral: 'bg-surface-alt text-text-muted border-border-subtle',
  primary: 'bg-primary-soft text-primary border-primary/25',
};

export default function StatusBadge({
  status,
  children,
  className,
  'aria-label': ariaLabel,
}: StatusBadgeProps): React.ReactElement {
  const classes = [
    'inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold tracking-wide border',
    STATUS_CLASSES[status],
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={classes} aria-label={ariaLabel}>
      {children}
    </span>
  );
}
