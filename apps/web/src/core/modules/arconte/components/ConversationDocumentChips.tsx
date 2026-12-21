'use client';

/**
 * The attachments of an email conversation: one chip per Arconte document the mail created, each
 * linking to `/arconte/documentos/{id}`. Read through the same endpoint and gates as the cards of
 * the Arconte console; when the caller cannot read them the chips are simply absent.
 */

import Link from 'next/link';
import { FileText } from 'lucide-react';
import type { ArconteDocument } from '../lib/contract';
import { chipText } from '../lib/console';
import { documentHref } from './DocumentsTable';
import { FOCUS } from './ui';

export default function ConversationDocumentChips({ documents }: { documents: ArconteDocument[] }) {
  if (documents.length === 0) return null;
  return (
    <ul aria-label="Documentos adjuntos" className="flex max-w-[72%] flex-wrap gap-1.5 self-start">
      {documents.map((doc) => (
        <li key={doc.id}>
          <Link
            href={documentHref(doc.id)}
            title={doc.fileName ?? doc.code}
            className={`inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface-alt px-2.5 py-1 text-xs font-semibold text-primary hover:underline ${FOCUS}`}
          >
            <FileText className="size-3" aria-hidden />
            {chipText(doc)}
          </Link>
        </li>
      ))}
    </ul>
  );
}
