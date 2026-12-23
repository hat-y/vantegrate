// ---------------------------------------------------------------------------
// relatedLists.types.ts — shared types/constants for related lists (safe for
// client + server). Keep I/O out of this module so client components can import
// without pulling next/headers via backServerFetch.
// ---------------------------------------------------------------------------

import type { OrderCurrencyTotalDto } from '@vantegrate/api-types';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import type {
  FieldDefinition,
  FieldKind,
  RecordEnvelope,
} from '@/core/types/customObjects';
import type { RelatedListDefinition } from './discoverRelatedLists';

export const RELATED_LIST_PAGE_SIZE = 10;

/** Outbound lookup on the parent record (points to another object). */
export interface OutboundLookupLink {
  fieldApiName: string;
  fieldLabel: string;
  /** Null when the lookup is empty — still listed so Relacionados shows the bond. */
  href: string | null;
  recordLabel: string;
}

export interface RelatedListColumn {
  apiName: string;
  label: string;
  kind: FieldKind;
  /** Of a standard field, as the schema says it. */
  section?: FieldDefinition['section'];
  /** Picklist/status options when present on the field config. */
  options?: Array<{ value: string; label: string }>;
}

export interface RelatedListPayload {
  definition: RelatedListDefinition;
  columns: RelatedListColumn[];
  /** Full active schema for edit modal / row actions (Salesforce parity). */
  fields: FieldDefinition[];
  items: RecordEnvelope[];
  total: number | null;
  /**
   * Display names for lookup cells: fieldApiName → recordId → label.
   * Resolved server-side so related grids never show raw UUIDs.
   */
  lookupLabels?: Record<string, Record<string, string>>;
  /** When set, the list failed to load (distinct from an empty result). */
  loadError?: string;
  /**
   * Combobox catalogues for the child create/edit modal, keyed by field
   * apiName. Same shape EntityList passes to CreateEntityButton.
   *
   * `stock` is OPTIONAL: only emitted for Product CO records whose `data`
   * payload carries the current `product_stock.stock` snapshot. Consumers
   * that don't care (e.g. OrderLineItemsEditor) can ignore it; consumers
   * that need it (e.g. OrderItemCreateButton) use it to validate qty before
   * POSTing. Missing/undefined means "stock unknown" — callers must skip
   * the qty check instead of failing.
   */
  /** Per field and id, why there is no name (no permission / load failure). */
  lookupIssues?: Record<string, Record<string, string>>;
  lookupOptions?: Record<string, LookupOption[]>;
  /** Order lines: one total per currency of the lines, as the server adds them. */
  totals?: OrderCurrencyTotalDto[];
}
