// Shapes for the backend API. Mirrors Drizzle $inferSelect trimmed to the
// JSON contract the BFF returns.
//
// NOTE: Customer, Product, Order, OrderItem and their ListResponse types are
// now deprecated aliases of the generic record shape from customObjects.ts.
// New code should import RecordEnvelope<T> / RecordListEnvelope<T> directly.

import type { RecordEnvelope, RecordListEnvelope } from './customObjects';

// ---------------------------------------------------------------------------
// Leads (Bravik backoffice) — unchanged, not in scope for this change
// ---------------------------------------------------------------------------

export interface Lead {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  message: string | null;
  source: string;
  status: 'nuevo' | 'contactado' | 'calificado' | 'convertido' | 'descartado';
  customerId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeadListResponse {
  items: Lead[];
  total: number;
  page: number;
  pageSize: number;
}

// ---------------------------------------------------------------------------
// Customer — deprecated alias
// ---------------------------------------------------------------------------

/** @deprecated Use RecordEnvelope from '@/custom/types/customObjects'. */
export type Customer = RecordEnvelope<{
  Name: string;
  email: string | null;
  phone: string | null;
  identificacion: string | null;
  direccion: string | null;
  status: 'activo' | 'inactivo';
  notas: string | null;
}>;

/** @deprecated Use RecordListEnvelope from '@/custom/types/customObjects'. */
export type CustomerListResponse = RecordListEnvelope<Customer['data']>;

// ---------------------------------------------------------------------------
// Product — deprecated alias
// ---------------------------------------------------------------------------

/** @deprecated Use RecordEnvelope from '@/custom/types/customObjects'. */
export type Product = RecordEnvelope<{
  Name: string;
  sku: string;
  familyId: string;
  subcategory: string | null;
  shortDescription: string;
  longDescription: string;
  status: string;
  priceCents: number;
  currency: string;
  stock: number;
  imageKeys: string[];
}>;

/** @deprecated Use RecordListEnvelope from '@/custom/types/customObjects'. */
export type ProductListResponse = RecordListEnvelope<Product['data']>;

// ---------------------------------------------------------------------------
// Order & OrderItem — deprecated aliases
// ---------------------------------------------------------------------------

/** @deprecated Use RecordEnvelope from '@/custom/types/customObjects'. */
export type OrderItem = {
  id: string;
  orderId: string;
  productId: string;
  qty: number;
  unitPriceCents: number;
};

/** @deprecated Use RecordEnvelope from '@/custom/types/customObjects'. */
export type Order = RecordEnvelope<{
  Name: string;
  /** Human-readable reference (e.g. `ORD-2026-042`). Mirrors the backend. */
  orderNumber: string;
  customerId: string;
  productId: string | null;
  qty: number | null;
  status: 'borrador' | 'confirmado' | 'enviado' | 'entregado' | 'cancelado';
  notes: string | null;
}>;

/** @deprecated Use RecordListEnvelope from '@/custom/types/customObjects'. */
export type OrderListResponse = RecordListEnvelope<Order['data']>;
