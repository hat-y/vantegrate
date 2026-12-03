'use client';

// AssistantVersionList — left-rail selector for `AssistantRuntimeConfig`
// rows. Pure presentational: receives the sorted items, current selection,
// and an onSelect callback. No data fetching or mutations. When `disabled`
// is true (lifecycle in flight) every entry becomes unselectable so a
// stale selection cannot race the in-flight mutation.

import type { AssistantRuntimeConfig } from '@/custom/types/assistantRuntime';
import { STATUS_LABELS } from '@/custom/types/assistantRuntime';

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
      className="bg-surface border border-border-subtle rounded-xl p-3 space-y-2"
    >
      <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted px-1">
        Versiones ({items.length})
      </h2>
      <ul className="space-y-1">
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
                className={`w-full text-left rounded-lg px-3 py-2 text-sm border transition-colors ${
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
