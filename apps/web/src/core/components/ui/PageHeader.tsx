import type { ReactNode } from 'react';

/** The one title style of the platform: apps, records and Setup. */
export const PAGE_TITLE = 'min-w-0 break-words font-display text-2xl font-bold tracking-tight text-text-main';

export interface PageHeaderProps {
  title: string;
  description?: string;
  /** State next to the title. */
  badge?: ReactNode;
  /** Under the title on a phone, beside it from `sm`. */
  actions?: ReactNode;
}

export default function PageHeader({ title, description, badge, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className={PAGE_TITLE}>{title}</h1>
          {badge}
        </div>
        {description ? <p className="mt-1 max-w-[65ch] text-sm text-text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
