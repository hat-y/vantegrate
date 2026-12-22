'use client';

/**
 * "Documento original": the stored file served through the BFF (PDF in an `<iframe>`, images
 * inline), with zoom, and the "Información del sistema" footer. Highlighting the region a field
 * was read from is not offered: the reading returns no coordinates.
 */

import { useState } from 'react';
import { Eye, Mail, MessageCircle, Minus, Plus, Upload } from 'lucide-react';
import { arconteDocuments } from '../lib/client';
import { SOURCE_LABEL, type ArconteDocument, type DocumentSource } from '../lib/contract';
import { formatDateTime, formatSize } from '../lib/format';
import { useArconteFieldAccess } from '../lib/fieldAccess';
import { Btn, Card } from './ui';

const MIN = 0.5;
const MAX = 3;
const STEP = 0.25;

// A mail's reference is internal (mailbox, message id and attachment): people see only «Correo».
const SOURCE_ICON = { upload: Upload, whatsapp: MessageCircle, email: Mail } as const;

export default function OriginalPreview({ doc }: { doc: ArconteDocument }) {
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  // The original shows every field: only whoever reads all of them gets the viewer or the link.
  const { access, loading, unavailable } = useArconteFieldAccess();
  const canOpen = access.readAll;
  const src = arconteDocuments.fileUrl(doc.id);
  const isPdf = (doc.contentType ?? '').includes('pdf') || /\.pdf$/i.test(doc.fileName ?? '');
  const percent = Math.round(zoom * 100);
  const source = doc.source as DocumentSource;
  const SourceIcon = SOURCE_ICON[source] ?? Upload;
  const set = (z: number) => setZoom(Math.min(MAX, Math.max(MIN, Math.round(z * 100) / 100)));

  return (
    <Card aria-labelledby="arconte-original-title" className="flex h-full flex-col">
      <div className="flex min-h-[50px] flex-wrap items-center gap-2 border-b border-border-subtle py-3 pl-5 pr-4">
        <h2 id="arconte-original-title" className="grow whitespace-nowrap font-display text-sm font-bold leading-5 tracking-tight">
          Documento original
        </h2>
        {canOpen ? (
          <div className="flex items-center gap-2">
        <Btn variant="ghost" size="icon" aria-label="Alejar vista previa" title="Alejar" disabled={zoom <= MIN} onClick={() => set(zoom - STEP)}>
          <Minus className="size-4" aria-hidden="true" />
        </Btn>
        <Btn
          variant="ghost"
          className="min-w-[52px] tabular-nums"
          aria-label={`Zoom ${percent} %. Ajustar a la página`}
          title="Ajustar a la página"
          onClick={() => set(1)}
        >
          {percent}%
        </Btn>
        <Btn variant="ghost" size="icon" aria-label="Acercar vista previa" title="Acercar" disabled={zoom >= MAX} onClick={() => set(zoom + STEP)}>
          <Plus className="size-4" aria-hidden="true" />
        </Btn>
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-md sm:min-h-9 border border-border-subtle bg-surface px-3 text-xs font-semibold text-text-main hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <Eye className="size-4" aria-hidden="true" />
          Abrir archivo
        </a>
          </div>
        ) : null}
      </div>
      {canOpen ? (
      <div
        tabIndex={0}
        aria-label="Vista previa del documento original, con desplazamiento"
        className="min-h-0 flex-1 overflow-auto bg-surface-alt"
      >
        {failed ? (
          <p role="alert" className="p-6 text-sm text-text-muted">
            No se pudo mostrar el archivo original. Probá con «Abrir archivo».
          </p>
        ) : isPdf ? (
          <iframe
            title={`Documento original ${doc.code}`}
            src={src}
            style={{ width: `${percent}%`, height: `${percent}%`, minHeight: '100%' }}
            className="block border-0 bg-surface"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- same-origin BFF file, size unknown
          <img
            src={src}
            alt={`Vista previa de ${doc.fileName ?? doc.code}`}
            style={{ width: `${percent}%` }}
            className="mx-auto block h-auto max-w-none bg-surface shadow-card"
            onError={() => setFailed(true)}
          />
        )}
      </div>
      ) : (
        <p role="status" className="min-h-0 flex-1 bg-surface-alt p-6 text-sm text-text-muted">
          {loading
            ? 'Cargando el archivo original…'
            : unavailable
              ? 'No se pudieron cargar tus permisos.'
              : 'Sin acceso al archivo original'}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-border-subtle bg-surface px-4 py-[9px] text-xs leading-4 text-text-muted">
        <span className="inline-flex items-center gap-1.5">
          <SourceIcon className="size-4" aria-hidden="true" />
          Origen:{' '}
          <b className="font-semibold text-text-main">
            {SOURCE_LABEL[source] ?? doc.source}
            {doc.sourceReference && source !== 'email' ? ` · ${doc.sourceReference}` : ''}
          </b>
        </span>
        {source === 'email' && doc.emailFrom ? (
          <span className="min-w-0 max-w-full truncate" title={doc.emailFrom}>
            De: <b className="font-semibold text-text-main">{doc.emailFrom}</b>
          </span>
        ) : null}
        {source === 'email' && doc.emailSubject ? (
          <span className="min-w-0 max-w-full truncate" title={doc.emailSubject}>
            Asunto: <b className="font-semibold text-text-main">{doc.emailSubject}</b>
          </span>
        ) : null}
        <span>
          Recibido: <b className="font-semibold text-text-main">{formatDateTime(doc.createdAt)}</b>
        </span>
        {doc.fileSize ? (
          <span>
            Tamaño: <b className="font-semibold text-text-main">{formatSize(doc.fileSize)}</b>
          </span>
        ) : null}
      </div>
    </Card>
  );
}
