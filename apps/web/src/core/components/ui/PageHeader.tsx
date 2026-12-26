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
  /** On a phone too: `when-fits` in the line of the title if there is room, `always` beside it. */
  actionsBeside?: 'when-fits' | 'always';
}

const LAYOUT = {
  below: 'flex-col sm:flex-row sm:flex-wrap sm:items-start sm:justify-between',
  'when-fits': 'flex-row flex-wrap items-center justify-between sm:items-start',
  always: 'flex-row items-start justify-between',
};

export default function PageHeader({ title, description, badge, actions, actionsBeside }: PageHeaderProps) {
  return (
    <header className={`flex gap-3 ${LAYOUT[actionsBeside ?? 'below']}`}>
      <div className={actionsBeside === 'always' ? 'min-w-0 flex-1' : 'min-w-0'}>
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
