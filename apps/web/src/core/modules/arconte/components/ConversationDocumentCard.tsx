'use client';

/**
 * The card a document leaves in the thread of the Arconte console: "Enviado a Arconte · código ·
 * estado", proveedor, total and "Abrir en Arconte" (`/arconte/documentos/{id}`). Mirrors
 * design/arconte-os/05-arconte-consola-whatsapp.
 */

import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import StatusBadge from '@/core/components/ui/StatusBadge';
import type { ArconteDocument } from '../lib/contract';
import { CONSOLE_STATUS_TONE, statusLabel } from '../lib/console';
import { formatMoney } from '../lib/format';
import { documentHref } from './DocumentsTable';
import { FOCUS } from './ui';

export default function ConversationDocumentCard({ doc }: { doc: ArconteDocument }) {
  const total = formatMoney(doc.totalAmount, doc.currency);
  return (
    <article
      aria-label={`Documento enviado a Arconte ${doc.code}`}
      data-testid="arconte-card"
      className="max-w-[72%] self-start rounded-xl border border-border-subtle bg-surface-alt p-3"
    >
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <b className="text-text-main">Enviado a Arconte</b>
        <span aria-hidden>·</span>
        <span className="font-mono text-xs text-text-main">{doc.code}</span>
        <span aria-hidden>·</span>
        <StatusBadge status={CONSOLE_STATUS_TONE[doc.status] ?? 'neutral'}>{statusLabel(doc.status)}</StatusBadge>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-text-muted">Proveedor</dt>
        <dd className="text-text-main">{doc.supplierName || '—'}</dd>
        <dt className="text-text-muted">Total</dt>
        <dd className="tabular-nums text-text-main">{total || '—'}</dd>
      </dl>
      {doc.status === 'error' && doc.errorMessage ? (
        <p className="mt-2 text-xs text-status-danger">{doc.errorMessage}</p>
      ) : null}
      <Link href={documentHref(doc.id)} className={`mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline ${FOCUS}`}>
        Abrir en Arconte <ExternalLink className="size-3" aria-hidden />
      </Link>
    </article>
  );
}
