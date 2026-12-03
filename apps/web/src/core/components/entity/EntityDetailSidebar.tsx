'use client';

import type { RecordEnvelope } from '@/custom/types/customObjects';

export interface EntityDetailSidebarProps {
  record: RecordEnvelope | null;
}

const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('es-AR');
};

function SidebarRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs font-semibold uppercase tracking-wide text-text-muted">
        {label}
      </dt>
      <dd
        className={
          mono
            ? 'font-mono text-xs break-all text-text-main'
            : 'text-sm text-text-main'
        }
      >
        {value}
      </dd>
    </div>
  );
}

export default function EntityDetailSidebar({
  record,
}: EntityDetailSidebarProps) {
  return (
    <aside data-testid="entity-detail-sidebar">
      <div className="border-b border-border-subtle px-5 py-3">
        <h2 className="font-display text-sm font-bold text-text-main tracking-tight">
          Información del sistema
        </h2>
      </div>
      <dl className="space-y-4 p-5 text-sm">
        {record?.createdAt ? (
          <SidebarRow label="Creado" value={formatDate(record.createdAt)} />
        ) : null}
        {record?.updatedAt ? (
          <SidebarRow
            label="Actualizado"
            value={formatDate(record.updatedAt)}
          />
        ) : null}
        {/* createdBy / lastModifiedBy / id are UUIDs today — hide until we resolve names. */}
      </dl>
    </aside>
  );
}
