// arch-guard-exempt-file: pre-existing JSX prop `apiName={objectKey}` forwards to InlineEditableFieldRow; PR5a does not own this debt.
'use client';

// ---------------------------------------------------------------------------
// EntityDetailHeader — scan chrome only.
//
// Breadcrumb → title + actions → StatusPath. Business fields live in Detalles.
// ---------------------------------------------------------------------------

import { useTransition } from 'react';
import Link from 'next/link';
import type { FieldDefinition, RecordEnvelope } from '@/custom/types/customObjects';
import { recordDisplayLabel } from '@/custom/lib/recordDisplayLabel';
import { pluralLabelEs } from '@/core/lib/registry/entityLabels';
import StatusBadge from '@/core/components/ui/StatusBadge';
import StatusPath from '@/core/components/ui/StatusPath';
import { statusVariant } from '@/core/components/ui/statusVariant';
import {
  labelForPicklistValue,
  picklistOptionsFromField,
} from '@/core/lib/registry/picklistLabels';
import EntityActionsMenu from './EntityActionsMenu';
import EntityDetailHotkeys from './EntityDetailHotkeys';
import { inlinePatchRecordAction } from './InlineEdit.actions';
import type { ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
import { useToast } from '@/core/components/ui/Toast';
import { useFieldAccess } from './PermissionProvider';

export interface EntityDetailHeaderProps {
  objectKey: string;
  slug: string;
  record: RecordEnvelope | null;
  fields: FieldDefinition[];
  onEditClick?: () => void;
  recordData?: Record<string, unknown>;
  onFieldSaved?: (apiName: string, nextValue: unknown) => void;
  canEdit?: boolean;
  objectLabels?: ObjectLabelInfo;
}

export default function EntityDetailHeader({
  objectKey,
  slug,
  record,
  fields,
  onEditClick,
  recordData,
  onFieldSaved,
  canEdit = false,
  objectLabels,
}: EntityDetailHeaderProps) {
  const recordLabel = record ? recordDisplayLabel(record) : 'Registro';
  const data = recordData ?? record?.data ?? {};
  const { toast } = useToast();
  const [, startTransition] = useTransition();
  const statusField = fields.find(
    (f) => f.apiName === 'status' || f.apiName === 'Status',
  );
  const statusValue = statusField
    ? data[statusField.apiName]
    : data.status;
  const statusOptions = statusField
    ? picklistOptionsFromField(statusField)
    : [];
  const statusLabel = statusField
    ? labelForPicklistValue(statusField, statusValue)
    : String(statusValue ?? '');

  const statusFls = useFieldAccess(statusField?.apiName ?? 'status');
  const canInline = Boolean(record && onFieldSaved);
  const canEditStatus = canEdit && canInline && statusFls.canEdit;

  const selectStatus = (next: string) => {
    if (!record || !statusField || !onFieldSaved) return;
    // Pedido (SQL) rollback: route through the orders state machine so
    // the stock that was decremented at /confirm is restored atomically.
    const isOrderRollback =
      objectKey === 'Order' &&
      next === 'borrador' &&
      String(statusValue ?? '').toLowerCase() === 'confirmado';
    if (isOrderRollback) {
      startTransition(async () => {
        try {
          const res = await fetch(
            `/api/orders/${encodeURIComponent(record.id)}/rollback`,
            { method: 'POST' },
          );
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as {
              message?: string; error?: string;
            };
            throw new Error(
              body.message || body.error ||
                `No se pudo volver a borrador (HTTP ${res.status}).`,
            );
          }
          onFieldSaved(statusField.apiName, 'borrador');
          toast({
            type: 'success',
            title: 'Pedido vuelto a borrador',
            description: 'El stock fue restaurado.',
          });
        } catch (err) {
          toast({
            type: 'error',
            title: 'No se pudo volver a borrador',
            description: err instanceof Error ? err.message : 'Error desconocido.',
          });
        }
        return;
      });
    }

    startTransition(async () => {
      const result = await inlinePatchRecordAction({
        apiName: objectKey,
        recordId: record.id,
        fieldApiName: statusField.apiName,
        value: next,
        fieldKind: statusField.kind,
      });
      if (result.kind === 'ok') {
        onFieldSaved(statusField.apiName, result.nextValue);
        // FE-007: surface a success toast so the user gets confirmation
        // beyond the inline UI update.
        toast({
          type: 'success',
          title: 'Estado actualizado',
        });
      } else {
        toast({
          type: 'error',
          title: 'No se pudo actualizar el estado',
          description: result.message,
        });
      }
    });
  };

  return (
    <div className="space-y-3" data-testid="entity-detail-header">
      <EntityDetailHotkeys />
      <nav aria-label="Breadcrumb" className="text-sm text-text-muted">
        <Link
          href={`/sellium/${slug}`}
          className="hover:text-primary hover:underline font-medium"
        >
          {pluralLabelEs(objectKey, objectLabels)}
        </Link>
        <span aria-hidden="true"> / </span>
        <span aria-current="page" className="text-text-main">
          {recordLabel}
        </span>
      </nav>

      <header className="rounded-xl border border-border-subtle bg-surface overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-4 bg-surface-workspace/40">
          <div className="space-y-2 min-w-0">
            <h1 className="font-display text-2xl font-bold text-text-main tracking-tight truncate">
              {recordLabel}
            </h1>
            {statusField && statusValue && statusOptions.length === 0 ? (
              <StatusBadge status={statusVariant(String(statusValue))}>
                {statusLabel}
              </StatusBadge>
            ) : null}
          </div>
          {record ? (
            <div className="flex items-center gap-2 shrink-0">
              {onEditClick && canEdit ? (
                <button
                  type="button"
                  onClick={onEditClick}
                  className="inline-flex items-center min-h-9 px-3 rounded-md text-sm font-semibold text-white bg-primary hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
                  data-testid="entity-detail-edit"
                  title="Atajo: E"
                >
                  Editar
                </button>
              ) : null}
              <EntityActionsMenu
                apiName={objectKey}
                recordId={record.id}
                onEdit={onEditClick}
              />
            </div>
          ) : null}
        </div>

        {statusField && statusValue && statusOptions.length > 0 ? (
          <div className="px-5 pb-5">
            <StatusPath
              options={statusOptions}
              value={String(statusValue)}
              disabled={!canEditStatus}
              onSelect={
                canEditStatus ? selectStatus : undefined
              }
            />
          </div>
        ) : null}
      </header>
    </div>
  );
}
