import type { ReactNode } from 'react';
import type { RecordHeaderKey } from '@/core/components/entity/RecordHeader';
import { DOCUMENT_LAYOUT } from '@/core/lib/registry/recordLayouts';
import type { ArconteFieldAccess } from '../lib/fieldAccess';
import { DOCUMENT_TYPE_LABEL, confidenceOf, type ArconteDocument } from '../lib/contract';
import { formatDocumentTotal, isoToDmy } from '../lib/format';
import NoAccess from './NoAccess';

const EMPTY = '—';

type KeyName = (typeof DOCUMENT_LAYOUT.keys)[number];

/** «Factura A 0004-00001288», with the parts the person can read. */
function voucherOf(doc: ArconteDocument): string {
  const number = [doc.pointOfSale, doc.documentNumber].filter(Boolean).join('-');
  const type = DOCUMENT_TYPE_LABEL[doc.documentType ?? ''] ?? doc.documentType;
  return [type, doc.letter, number].filter(Boolean).join(' ');
}

/** The key fields of a document; one the person cannot read says «Sin acceso». */
export function documentKeys(doc: ArconteDocument, access: ArconteFieldAccess): RecordHeaderKey[] {
  const shown = (allowed: boolean, value: string): ReactNode =>
    allowed ? value || EMPTY : <NoAccess />;
  const confidence = confidenceOf(doc);
  const keys: Record<KeyName, Omit<RecordHeaderKey, 'id'>> = {
    supplier: {
      label: 'Proveedor',
      value: shown(access.canRead('supplierName'), doc.supplierName ?? ''),
    },
    voucher: {
      label: 'Comprobante',
      value: shown(access.canRead('documentNumber'), voucherOf(doc)),
    },
    total: {
      label: 'Total',
      value: shown(
        access.canRead('totalAmount'),
        doc.totalAmount ? formatDocumentTotal(doc, !access.canRead('currency')) : '',
      ),
    },
    issueDate: {
      label: 'Emisión',
      value: shown(access.canRead('issueDate'), isoToDmy(doc.issueDate)),
    },
    // The server computes it over every field, and sends it empty to who cannot read them all.
    confidence: {
      label: 'Confianza',
      value: shown(access.readAll || confidence !== null, confidence === null ? '' : `${confidence}%`),
    },
  };
  return DOCUMENT_LAYOUT.keys.map((id) => ({ id, ...keys[id] }));
}
