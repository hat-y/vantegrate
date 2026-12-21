// S1: the catalog of Arconte document fields behind Setup → Conjuntos de permisos.
import { describe, expect, it } from 'vitest';
import { FIELDS } from '@/core/modules/arconte/lib/review';
import { ARCONTE_FIELD_KEYS, ARCONTE_RESOURCE, withArconteCatalog } from '../arconteFields';
import { fieldGrantKey } from '../fieldCatalog';
import { fieldMatrixToGrants, grantsToFieldMatrix } from '../grantsMatrix';

// backend/crates/vantegrate-core-types/src/arconte_documents.rs FIELD_KEYS
const BACKEND = [
  'documentType', 'letter', 'supplierName', 'supplierForeign', 'supplierTaxId', 'buyerName', 'buyerTaxId',
  'pointOfSale', 'documentNumber', 'issueDate', 'dueDate', 'paymentTerms', 'currency', 'netAmount',
  'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount', 'cae', 'caeDueDate', 'lines',
];

describe('Arconte field catalog', () => {
  it('has the 21 backend keys, once each, and the review screen labels', () => {
    const cat = withArconteCatalog({ objects: [], fields: [] });
    const own = cat.fields.filter((f) => f.resource === ARCONTE_RESOURCE);
    expect([...own.map((f) => f.fieldApiName)].sort()).toEqual([...BACKEND].sort());
    expect([...ARCONTE_FIELD_KEYS].sort()).toEqual([...BACKEND].sort());
    for (const f of own) {
      if (f.fieldApiName === 'lines') expect(f.fieldLabel).toBe('Renglones');
      else expect(f.fieldLabel).toBe(FIELDS[f.fieldApiName].label);
    }
    expect(cat.objects.find((o) => o.resource === ARCONTE_RESOURCE)?.label).toBe('Documentos de Arconte');
  });

  it('is added once and leaves the other objects alone', () => {
    const live = {
      objects: [{ resource: 'customers', label: 'Cliente', apiName: 'Customer', isSystem: true }],
      fields: [{ resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'name', fieldLabel: 'Nombre' }],
    };
    const once = withArconteCatalog(live);
    expect(withArconteCatalog(once)).toEqual(once);
    expect(once.objects[0]).toEqual(live.objects[0]);
    expect(once.fields[0]).toEqual(live.fields[0]);
  });

  it('round-trips through the field matrix as arconte_documents.<apiName>:read|edit', () => {
    const cat = withArconteCatalog({ objects: [], fields: [] });
    const rows = grantsToFieldMatrix(
      [fieldGrantKey('arconte_documents', 'totalAmount', 'edit'), 'arconte_documents.lines:read'],
      cat.fields,
    );
    expect(rows.find((r) => r.fieldApiName === 'totalAmount')).toMatchObject({ canRead: false, canEdit: true });
    expect(fieldMatrixToGrants(rows)).toEqual(['arconte_documents.lines:read', 'arconte_documents.totalAmount:edit']);
  });
});
