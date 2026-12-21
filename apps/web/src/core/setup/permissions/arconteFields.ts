/**
 * Arconte document fields for the field grid of Setup → Conjuntos de permisos.
 *
 * The live object catalog (`object_definitions`) knows nothing of Arconte's documents, so this
 * static catalog adds them. Keys persist as `arconte_documents.<apiName>:read|edit`; `apiName`s
 * are exactly `FIELD_KEYS` of backend `vantegrate-core-types/src/arconte_documents.rs`.
 * Labels are the ones of the review screen (`modules/arconte/lib/review.ts`).
 */

import type { FieldCatalogEntry, ObjectCatalogEntry, SetupObjectCatalog } from './objectCatalog';

export const ARCONTE_RESOURCE = 'arconte_documents';
export const ARCONTE_OBJECT_LABEL = 'Documentos de Arconte';

/** In the reading order of the review screen. */
export const ARCONTE_FIELDS: ReadonlyArray<{ apiName: string; label: string }> = [
  { apiName: 'supplierName', label: 'Proveedor' },
  { apiName: 'supplierTaxId', label: 'CUIT del proveedor' },
  { apiName: 'supplierForeign', label: 'Proveedor del exterior' },
  { apiName: 'documentType', label: 'Tipo de documento' },
  { apiName: 'letter', label: 'Letra' },
  { apiName: 'pointOfSale', label: 'Punto de venta' },
  { apiName: 'documentNumber', label: 'Número' },
  { apiName: 'issueDate', label: 'Fecha de emisión' },
  { apiName: 'dueDate', label: 'Vencimiento' },
  { apiName: 'paymentTerms', label: 'Condición de pago' },
  { apiName: 'buyerName', label: 'Cliente' },
  { apiName: 'buyerTaxId', label: 'CUIT del cliente' },
  { apiName: 'currency', label: 'Moneda' },
  { apiName: 'netAmount', label: 'Neto gravado' },
  { apiName: 'nonTaxedAmount', label: 'No gravado / exento' },
  { apiName: 'vatAmount', label: 'IVA' },
  { apiName: 'perceptionsAmount', label: 'Otros impuestos y percepciones' },
  { apiName: 'totalAmount', label: 'Total leído' },
  { apiName: 'cae', label: 'CAE' },
  { apiName: 'caeDueDate', label: 'Vencimiento del CAE' },
  { apiName: 'lines', label: 'Renglones' },
];

export const ARCONTE_FIELD_KEYS: ReadonlyArray<string> = ARCONTE_FIELDS.map((f) => f.apiName);

const ARCONTE_OBJECT: ObjectCatalogEntry = {
  resource: ARCONTE_RESOURCE,
  label: ARCONTE_OBJECT_LABEL,
  apiName: null,
  isSystem: true,
};

/** Adds Arconte's documents and fields to a catalog; a catalog that already has them is unchanged. */
export function withArconteCatalog(catalog: SetupObjectCatalog): SetupObjectCatalog {
  if (catalog.objects.some((o) => o.resource === ARCONTE_RESOURCE)) return catalog;
  const fields: FieldCatalogEntry[] = ARCONTE_FIELDS.map((f) => ({
    resource: ARCONTE_RESOURCE,
    objectLabel: ARCONTE_OBJECT_LABEL,
    fieldApiName: f.apiName,
    fieldLabel: f.label,
  }));
  const objects = [...catalog.objects, ARCONTE_OBJECT].sort((a, b) => a.label.localeCompare(b.label, 'es'));
  return { objects, fields: [...catalog.fields, ...fields] };
}
