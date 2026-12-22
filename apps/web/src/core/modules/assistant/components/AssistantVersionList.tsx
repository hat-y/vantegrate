'use client';

// AssistantVersionList — selector for `AssistantRuntimeConfig`
// rows. Pure presentational: receives the sorted items, current selection,
// and an onSelect callback. No data fetching or mutations. When `disabled`
// is true (lifecycle in flight) every entry becomes unselectable so a
// stale selection cannot race the in-flight mutation.

import type { AssistantRuntimeConfig } from '@/core/types/assistantRuntime';
import { STATUS_LABELS } from '@/core/types/assistantRuntime';

export interface AssistantVersionListProps {
  items: readonly AssistantRuntimeConfig[];
  selectedId: string | null;
  onSelect: (config: AssistantRuntimeConfig) => void;
  /** When true, every row is rendered as disabled to freeze selection. */
  disabled?: boolean;
}

export default function AssistantVersionList({
  items,
  selectedId,
  onSelect,
  disabled = false,
}: AssistantVersionListProps): React.ReactElement {
  return (
    <aside
      aria-label="Versiones"
      aria-busy={disabled || undefined}
      data-setup-box=""
      className="space-y-3 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
    >
      <h2 className="font-display text-base font-semibold text-primary">
        Versiones ({items.length})
      </h2>
      <ul className="flex flex-wrap gap-2">
        {items.map((item) => {
          const isSelected = item.id === selectedId;
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => onSelect(item)}
                disabled={disabled}
                aria-disabled={disabled || undefined}
                data-selected-config-id={isSelected ? item.id : undefined}
                aria-current={isSelected ? 'true' : undefined}
                className={`min-h-11 rounded-lg border px-3 py-1 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9 transition-colors ${
                  isSelected
                    ? 'bg-primary-soft border-primary text-text-main'
                    : 'bg-surface-alt border-transparent text-text-main hover:border-border-subtle'
                } disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:border-transparent`}
              >
                <span className="font-mono text-xs text-text-muted">v{item.version}</span>
                <span className="mx-2 text-text-muted">·</span>
                <span className="text-xs font-semibold">{STATUS_LABELS[item.status]}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
