// arch-guard-exempt-file: pre-existing JSX prop `apiName={objectKey}` forwards to InlineEditableFieldRow; PR5a does not own this debt.
'use client';

// ---------------------------------------------------------------------------
// EntityDetailHeader — the standard record header of an object's record: the
// layout of the object picks the icon and the key fields.
// ---------------------------------------------------------------------------

import { userMessage } from '@/core/lib/errors/userError';
import { rethrowNavigation } from './actionErrors';
import { useCallback, useRef, useSyncExternalStore, useTransition } from 'react';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { recordDisplayLabel } from '@/core/lib/registry/recordDisplayLabel';
import { pluralLabelEs, singularLabelEs } from '@/core/lib/registry/entityLabels';
import { recordLayoutFor } from '@/core/lib/registry/recordLayouts';
import RecordHeader, { recordActionClass } from './RecordHeader';
import { recordKeys } from './recordKeys';
import { listAsLeft } from './listReturn';
import Picture from '@/core/modules/pictures/components/Picture';
import StatusBadge from '@/core/components/ui/StatusBadge';
import StatusPath, { isToggleState } from '@/core/components/ui/StatusPath';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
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
import { fieldAccessFromContext, useFieldAccess, useOptionalPermissions } from './PermissionProvider';
import { ORDER_KEY, PRODUCT_KEY, recordPageExtension } from '@/core/lib/registry/entityExtensionKeys';
import EntityExtension from './EntityExtension';
import { mayAdjustStock } from '@/core/modules/stock/components/AdjustStock'; // arch-guard-exempt: module path
import { isNextOrderStep, orderSteps } from '@/core/lib/registry/sqlOrderHelpers';
import { ConnectedOrderStatusActions } from '@/core/modules/orders/components/OrderStatusActions';
import { isWrittenByAction } from '@/core/lib/registry/recordLockedFields';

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
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  lookupLabels?: Record<string, Record<string, string>>;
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
  lookupOptions,
  lookupLabels,
}: EntityDetailHeaderProps) {
  const recordLabel = record ? recordDisplayLabel(record) : 'Registro';
  const data = recordData ?? record?.data ?? {};
  const { toast } = useToast();
  // The list as the person left it. The server and hydration say the plain one; after that the
  // address is read again, also when the breadcrumb is about to be used.
  const plainList = `/sellium/${slug}`;
  const readAgain = useRef(() => {});
  const subscribe = useCallback((notify: () => void) => {
    readAgain.current = notify;
    return () => {};
  }, []);
  const listHref = useSyncExternalStore(subscribe, () => listAsLeft(plainList), () => plainList);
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
  const perms = useOptionalPermissions();
  const canInline = Boolean(record && onFieldSaved);
  // Pedidos change status through actions (OrderStatusActions), never through the status path.
  const isActionStatus = objectKey === ORDER_KEY;
  const canEditStatus = canEdit && canInline && statusFls.canEdit && !isActionStatus;

  const selectStatus = (next: string) => {
    if (!record || !statusField || !onFieldSaved) return;
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof inlinePatchRecordAction>>;
      try {
        result = await inlinePatchRecordAction({
          apiName: objectKey,
          recordId: record.id,
          fieldApiName: statusField.apiName,
          value: next,
          fieldKind: statusField.kind,
        });
      } catch (err) {
        rethrowNavigation(err);
        result = {
          kind: 'error',
          code: 'UNKNOWN',
          message: userMessage(err, 'No se pudo actualizar el estado. Revisá tu conexión.'),
        };
      }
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

  // Active or not is a label beside the name, changed from «⋮»; a phone keeps it under the data.
  const toggle = Boolean(statusValue) && !isActionStatus && isToggleState(statusOptions);
  const { showConfirm, dialog } = useConfirm();
  const askStatus = async (value: string, label: string) => {
    const yes = await showConfirm({
      title: 'Cambiar el estado',
      description: `${recordLabel} pasa a ${label}.`,
      message: `Seleccionado: ${label}`,
      confirmLabel: 'Marcar como estado actual',
      cancelLabel: 'Cancelar',
    });
    if (yes) selectStatus(value);
  };
  const changes =
    toggle && canEditStatus
      ? statusOptions
          .filter((o) => o.value !== statusValue)
          .map((o) => ({ label: `Cambiar a ${o.label}`, onSelect: () => void askStatus(o.value, o.label) }))
      : [];

  const extension = recordPageExtension(objectKey);
  const layout = recordLayoutFor(objectKey);
  const typeName = singularLabelEs(objectKey, objectLabels);
  const keys = record
    ? recordKeys({
        layout,
        fields,
        canRead: (apiName) => fieldAccessFromContext(perms, apiName).canRead,
        record,
        data,
        lookupOptions,
        lookupLabels,
      })
    : [];
  const hasNextStep =
    isActionStatus && orderSteps(data.steps).some(isNextOrderStep);
  const adjusts = extension === PRODUCT_KEY && mayAdjustStock(perms);
  const editVariant = hasNextStep || adjusts ? 'secondary' : 'primary';

  return (
    <>
      <EntityDetailHotkeys />
      {dialog}
      <RecordHeader
        testId="entity-detail-header"
        list={{
          href: listHref,
          label: pluralLabelEs(objectKey, objectLabels),
          onUse: () => readAgain.current(),
        }}
        icon={layout.icon}
        picture={
          record?.pictures?.[0] ? (
            <Picture
              id={record.pictures[0]}
              alt={`Foto principal de ${recordLabel}`}
              side={56}
              className="size-14 shrink-0 rounded-lg"
              eager
            />
          ) : undefined
        }
        typeLabel={typeName.charAt(0).toUpperCase() + typeName.slice(1)}
        name={recordLabel}
        badge={
          toggle ? (
            <span className="hidden @min-[640px]:inline-flex" data-testid="record-state">
              <StatusBadge status={statusVariant(String(statusValue))}>{statusLabel}</StatusBadge>
            </span>
          ) : null
        }
        pathClassName={toggle ? '@min-[640px]:hidden' : ''}
        details={
          statusField && statusValue && statusOptions.length === 0 ? (
            <StatusBadge status={statusVariant(String(statusValue))}>{statusLabel}</StatusBadge>
          ) : null
        }
        actions={
          record ? (
            <>
              {onEditClick && canEdit ? (
                <button
                  type="button"
                  onClick={onEditClick}
                  className={recordActionClass(editVariant)}
                  data-variant={editVariant}
                  data-testid="entity-detail-edit"
                  title="Atajo: E"
                >
                  Editar
                </button>
              ) : null}
              {isActionStatus ? (
                <ConnectedOrderStatusActions
                  orderId={record.id}
                  status={statusValue}
                  data={data}
                  reasonField={fields.find(isWrittenByAction)}
                />
              ) : null}
              {extension ? (
                <EntityExtension
                  objectKey={extension}
                  context="header"
                  recordId={record.id}
                  recordData={data}
                />
              ) : null}
            </>
          ) : null
        }
        menu={
          record ? (
            <EntityActionsMenu
              apiName={objectKey}
              recordId={record.id}
              onEdit={onEditClick}
              noun={typeName}
              listHref={`/sellium/${slug}`}
              extra={changes}
            />
          ) : null
        }
        keys={keys}
        path={
          statusField && statusValue && statusOptions.length > 0 ? (
            <StatusPath
              options={statusOptions}
              value={String(statusValue)}
              disabled={!canEditStatus}
              onSelect={canEditStatus ? selectStatus : undefined}
            />
          ) : null
        }
      />
    </>
  );
}
