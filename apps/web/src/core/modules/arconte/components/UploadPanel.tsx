'use client';

import { useState } from 'react';
import { FileText, Image as ImageIcon, Minus, X, CircleCheck, CircleX } from 'lucide-react';
import type { UploadItem } from '../lib/useUploads';
import { formatSize } from '../lib/format';
import { Btn, Pulse } from './ui';

function typeLabel(name: string): string {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  const known: Record<string, string> = {
    pdf: 'PDF',
    png: 'Imagen PNG',
    jpg: 'Imagen JPG',
    jpeg: 'Imagen JPG',
    webp: 'Imagen WEBP',
  };
  return known[ext] ?? `Archivo ${ext.toUpperCase()}`;
}

function ItemMessage({ item }: { item: UploadItem }) {
  switch (item.state) {
    case 'uploading':
      return <>Subiendo… {item.progress}%</>;
    case 'reading':
      return (
        <>
          <Pulse />
          Aceptado · Leyendo con IA…
        </>
      );
    case 'done':
      return (
        <>
          <CircleCheck className="size-3.5" aria-hidden="true" />
          Listo · pasó a {item.reached}
        </>
      );
    case 'failed':
      return (
        <>
          <CircleX className="size-3.5" aria-hidden="true" />
          No se pudo leer: {item.reason}
        </>
      );
    case 'rejected':
      return (
        <>
          <CircleX className="size-3.5" aria-hidden="true" />
          Rechazado: {item.reason}
        </>
      );
  }
}

const TONE: Record<UploadItem['state'], string> = {
  uploading: 'text-text-muted',
  reading: 'text-status-info font-medium',
  done: 'text-status-success font-medium',
  failed: 'text-status-danger font-medium',
  rejected: 'text-status-danger font-medium',
};

const BAR: Record<UploadItem['state'], string> = {
  uploading: 'bg-primary',
  reading: 'bg-primary',
  done: 'bg-status-success',
  failed: 'bg-status-danger',
  rejected: 'bg-status-danger',
};

export default function UploadPanel({
  items,
  onClose,
}: {
  items: UploadItem[];
  onClose: () => void;
}) {
  const [minimized, setMinimized] = useState(false);
  if (items.length === 0) return null;
  const busy = items.filter((i) => i.state === 'uploading' || i.state === 'reading').length;
  const done = items.filter((i) => i.state === 'done').length;
  const rejected = items.filter((i) => i.state === 'rejected' || i.state === 'failed').length;
  const summary = busy ? `${busy} en curso` : `${done} listos${rejected ? ` · ${rejected} rechazados` : ''}`;

  return (
    <section
      aria-labelledby="arconte-upload-title"
      data-testid="arconte-upload-panel"
      className="fixed bottom-4 right-4 z-[65] flex max-h-[min(60vh,420px)] w-[400px] max-w-[calc(100vw-2rem)] flex-col rounded-xl border border-border-subtle bg-surface shadow-modal"
    >
      <div
        className={[
          'flex items-center gap-1 bg-surface-workspace/40 py-2 pl-4 pr-2',
          minimized ? 'rounded-xl' : 'rounded-t-xl border-b border-border-subtle',
        ].join(' ')}
      >
        <h2 id="arconte-upload-title" className="flex-1 font-display text-sm font-bold">
          Subida de documentos
        </h2>
        <span role="status" aria-live="polite" className="mr-1 text-xs text-text-muted">
          {summary}
        </span>
        <Btn
          variant="ghost"
          size="icon"
          className="!size-7"
          aria-label={minimized ? 'Expandir panel de subida' : 'Minimizar panel de subida'}
          aria-expanded={!minimized}
          onClick={() => setMinimized((m) => !m)}
        >
          <Minus className="size-4" aria-hidden="true" />
        </Btn>
        <Btn variant="ghost" size="icon" className="!size-7" aria-label="Cerrar panel de subida" onClick={onClose}>
          <X className="size-4" aria-hidden="true" />
        </Btn>
      </div>
      {minimized ? null : (
        <ul className="overflow-auto">
          {items.map((item) => {
            const bad = item.state === 'rejected' || item.state === 'failed';
            const Icon = /\.pdf$/i.test(item.name) ? FileText : ImageIcon;
            return (
              <li
                key={item.id}
                data-state={item.state}
                className="grid grid-cols-[32px_minmax(0,1fr)] gap-2.5 border-b border-border-subtle px-4 py-2.5 last:border-b-0"
              >
                <span
                  aria-hidden="true"
                  className={[
                    'grid size-8 place-items-center rounded-lg',
                    bad ? 'bg-status-danger-soft text-status-danger' : 'bg-primary-soft text-primary',
                  ].join(' ')}
                >
                  <Icon className="size-[18px]" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={item.name}>
                      {item.name}
                    </span>
                    <span className="whitespace-nowrap text-xs tabular-nums text-text-muted">
                      {formatSize(item.size)} · {typeLabel(item.name)}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={`Progreso de ${item.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={item.progress}
                    className="my-1.5 h-1 overflow-hidden rounded-full bg-border-subtle"
                  >
                    <div
                      className={['h-full transition-[width] duration-100', BAR[item.state]].join(' ')}
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>
                  <div className={['flex items-center gap-1.5 text-xs', TONE[item.state]].join(' ')}>
                    <ItemMessage item={item} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
