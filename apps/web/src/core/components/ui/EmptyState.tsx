import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

function DefaultIcon() {
  return (
    <div
      aria-hidden
      className="w-16 h-16 rounded-full bg-primary-soft/50 text-primary border border-primary-soft flex items-center justify-center mb-2 shadow-inner"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="w-8 h-8 opacity-80"
      >
        <circle cx="12" cy="12" r="3" />
      </svg>
    </div>
  );
}

export default function EmptyState({
  title,
  description,
  icon,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={`bg-surface border border-border-subtle rounded-lg p-12 text-center flex flex-col items-center justify-center min-h-[300px] shadow-sm ${
        className ? ` ${className}` : ''
      }`}
      role="status"
    >
      {icon ?? <DefaultIcon />}
      <h3 className="text-xl font-bold text-text-main mt-4">{title}</h3>
      {description ? (
        <p className="text-sm text-text-muted mt-2 max-w-md mx-auto">{description}</p>
      ) : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
