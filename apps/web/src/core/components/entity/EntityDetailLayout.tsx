// arch-guard-exempt-file: pre-existing per-object URL fragment `/sellium/products/${id}` for the line-items related list; PR5a does not own this debt.
'use client';

import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import type {
  OutboundLookupLink,
  RelatedListPayload,
} from '@/core/lib/registry/relatedLists.types';
import type { ObjectLabelInfo } from '@/core/lib/registry/entityLabels';
import { displayFieldLabel } from '@/core/lib/registry/entityLabels';
import { isRelationshipField, resolveLookupTarget } from '@/core/lib/registry/lookupTarget';
import { resolveEntitySlug } from '@/core/lib/registry/discoverRelatedLists';
import { recordDisplayLabel } from '@/core/lib/registry/recordDisplayLabel';
import { RESERVED_RECORD_KEYS } from '@/core/types/customObjects';
import EntityDetailTabs from '@/core/components/entity/EntityDetailTabs';
import EntityDetailHeader from './EntityDetailHeader';
import EntityDetailContent from './EntityDetailContent';
import EntityDetailSidebar from './EntityDetailSidebar';
import EntityListRowActions from './EntityListRowActions';

export interface EntityDetailLayoutProps {
  objectKey: string;
  slug: string;
  recordId: string;
  record: RecordEnvelope | null;
  fields: FieldDefinition[];
  recordData: Record<string, unknown>;
  onFieldSaved: (apiName: string, nextValue: unknown) => void;
  canEdit: boolean;
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>;
  lookupLabels?: Record<string, Record<string, string>>;
  onEditClick?: () => void;
  /** Salesforce-style related lists (core). Empty array when none discovered. */
  relatedLists?: RelatedListPayload[];
  objectLabels?: ObjectLabelInfo;
}

function buildOutboundLinks(
  fields: FieldDefinition[],
  recordData: Record<string, unknown>,
  lookupOptions?: Record<string, Array<{ value: string; label: string }>>,
  lookupLabels?: Record<string, Record<string, string>>,
  relatedLists: RelatedListPayload[] = [],
): OutboundLookupLink[] {
  const out: OutboundLookupLink[] = [];
  const items = Array.isArray(recordData.items) ? recordData.items : [];
  const hasLineItems = items.length > 0;

  const reserved = new Set<string>(RESERVED_RECORD_KEYS);
  for (const field of fields) {
    if (reserved.has(field.apiName)) continue;
    if (!isRelationshipField(field)) continue;
    // Pedido products are listed under Relacionados → Productos (order_items).
    if (hasLineItems && field.apiName === 'productId') continue;
    const target = resolveLookupTarget(field);
    if (!target) continue;
    const raw = recordData[field.apiName];
    if (raw == null || raw === '') {
      out.push({
        fieldApiName: field.apiName,
        fieldLabel: displayFieldLabel(field),
        href: null,
        recordLabel: 'Sin asignar',
      });
      continue;
    }
    const id = String(raw);
    const slug = resolveEntitySlug({ apiName: target });
    const fromOptions = lookupOptions?.[field.apiName]?.find(
      (o) => o.value === id,
    )?.label;
    out.push({
      fieldApiName: field.apiName,
      fieldLabel: displayFieldLabel(field),
      href: `/sellium/${slug}/${id}`,
      recordLabel:
        fromOptions?.trim() ||
        lookupLabels?.[field.apiName]?.[id] ||
        'Ver registro',
    });
  }

  if (hasLineItems) {
    const namesByProduct = new Map(
      relatedLists
        .filter((list) => list.definition.kind === 'order-items')
        .flatMap((list) => list.items)
        .map((line) => [line.data?.productId, line.data?.Name]),
    );
    for (const entry of items) {
      if (!entry || typeof entry !== 'object') continue;
      const row = entry as Record<string, unknown>;
      const productId =
        typeof row.productId === 'string' ? row.productId.trim() : '';
      if (!productId) continue;
      const fromOptions = lookupOptions?.productId?.find(
        (o) => o.value === productId,
      )?.label;
      out.push({
        fieldApiName: `items:${productId}`,
        fieldLabel: 'Producto',
        href: `/sellium/products/${productId}`,
        recordLabel:
          fromOptions?.trim() ||
          lookupLabels?.productId?.[productId] ||
          String(namesByProduct.get(productId) ?? 'Ver producto'),
      });
    }
  }

  return out;
}

export default function EntityDetailLayout({
  objectKey,
  slug,
  recordId,
  record,
  fields,
  recordData,
  onFieldSaved,
  canEdit,
  lookupOptions,
  lookupLabels,
  onEditClick,
  relatedLists = [],
  objectLabels,
}: EntityDetailLayoutProps) {
  const outboundLinks = buildOutboundLinks(
    fields,
    recordData,
    lookupOptions,
    lookupLabels,
    relatedLists,
  );

  return (
    <div className="space-y-5" data-testid="entity-detail-layout">
      <EntityDetailHeader
        objectKey={objectKey}
        slug={slug}
        record={record}
        fields={fields}
        onEditClick={onEditClick}
        recordData={recordData}
        onFieldSaved={onFieldSaved}
        canEdit={canEdit}
        objectLabels={objectLabels}
        lookupOptions={lookupOptions}
        lookupLabels={lookupLabels}
      />
      <EntityDetailTabs
        parentRecordId={recordId}
        parentLabel={record ? recordDisplayLabel(record) : undefined}
        relatedLists={relatedLists}
        outboundLinks={outboundLinks}
        renderRelatedRowActions={(payload, relatedRecord) => (
          <EntityListRowActions
            objectKey={payload.definition.childObjectApiName}
            slug={payload.definition.slug}
            fields={payload.fields}
            record={relatedRecord}
            lookupOptions={payload.lookupOptions}
          />
        )}
        details={
          <EntityDetailContent
            record={record}
            fields={fields}
            recordId={recordId}
            objectKey={objectKey}
            recordData={recordData}
            onFieldSaved={onFieldSaved}
            canEdit={canEdit}
            lookupOptions={lookupOptions}
            lookupLabels={lookupLabels}
          />
        }
        sidebar={<EntityDetailSidebar record={record} />}
      />
    </div>
  );
}
