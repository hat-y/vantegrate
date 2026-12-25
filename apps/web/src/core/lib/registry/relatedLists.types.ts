// ---------------------------------------------------------------------------
// relatedLists.types.ts — shared types/constants for related lists (safe for
// client + server). Keep I/O out of this module so client components can import
// without pulling next/headers via backServerFetch.
// ---------------------------------------------------------------------------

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
  /** The columns of the child's own list, without the one that points at the parent. */
  columns: RelatedListColumn[];
  /** Full active schema, for filters and for the create and edit forms. */
  fields: FieldDefinition[];
  /** The first page, newest first. */
  items: RecordEnvelope[];
  total: number | null;
  /** The person sees every record of the child: only then can an empty list say there are none. */
  seesAll?: boolean;
  /** When set, the list failed to load (distinct from an empty result). */
  loadError?: string;
  /** Where «Ver todos» goes; null when the child has no list the person can open. */
  listHref?: string | null;
  /** Names of the references of the rows and choices of the forms, per field. */
  lookupOptions?: Record<string, LookupOption[]>;
}

/** What a person asks a related list, beyond the first page of it. */
export interface RelatedListQuery {
  page: number;
  /** Of a search: its pages go by cursor, as in the main list. */
  cursor?: string;
  q?: string;
  filter?: Record<string, unknown>;
  /** A sort key; `-` descending. Newest first without it. */
  sort?: string;
}

export interface RelatedPage {
  items: RecordEnvelope[];
  total: number | null;
  nextCursor: string | null;
}

export type RelatedPageResult =
  | ({ kind: 'ok'; lookupOptions: Record<string, LookupOption[]> } & RelatedPage)
  | {
      kind: 'error';
      error: string;
      /** What was asked is what is wrong: asking again cannot work. */
      refused?: 'filter' | 'sort' | 'access';
    };
