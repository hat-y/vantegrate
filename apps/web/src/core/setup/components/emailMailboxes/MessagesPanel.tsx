'use client';

import React, { useMemo, useState } from 'react';
import { Inbox } from 'lucide-react';
import type { EmailMessageDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { CellText, setupBtn } from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import { discardedLine, formatInstant, resultLine, resultStatus } from './shared';

/** «Últimos correos»: table on wide containers, cards on a phone. */
export function MessagesPanel({
  messages,
  loading,
  failed,
  onRetry,
}: {
  messages: EmailMessageDto[] | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const reveal = (id: string) => setShown((prev) => new Set(prev).add(id));

  const codeControl = (m: EmailMessageDto) =>
    m.confirmationCode ? (
      shown.has(m.id) ? (
        <span className="rounded-md border border-border-strong bg-surface-alt px-2 py-0.5 font-mono text-sm font-semibold tabular-nums text-text-main">
          {m.confirmationCode}
        </span>
      ) : (
        <button
          type="button"
          className={`${setupBtn} min-h-11 px-2.5 py-1 text-xs sm:min-h-8`}
          onClick={() => reveal(m.id)}
        >
          Ver código
        </button>
      )
    ) : null;

  const columns = useMemo<DataTableColumn<EmailMessageDto>[]>(
    () => [
      {
        key: 'from',
        header: 'De',
        minWidth: 180,
        cell: (m) => <CellText text={m.from} className="text-text-main" />,
      },
      {
        key: 'subject',
        header: 'Asunto',
        minWidth: 200,
        cell: (m) => (
          <CellText text={m.subject || '(sin asunto)'} className="font-semibold text-text-main" />
        ),
      },
      {
        key: 'result',
        header: 'Resultado',
        minWidth: 260,
        cell: (m) => {
          const discarded = discardedLine(m);
          return (
            <div className="space-y-1">
              <StatusBadge status={resultStatus(m)}>{resultLine(m)}</StatusBadge>
              {discarded ? <p className="text-xs text-status-warning">{discarded}</p> : null}
            </div>
          );
        },
      },
      {
        key: 'receivedAt',
        header: 'Fecha',
        width: 150,
        cell: (m) => (
          <time dateTime={m.receivedAt} className="whitespace-nowrap text-xs text-text-muted">
            {formatInstant(m.receivedAt)}
          </time>
        ),
      },
      {
        key: 'code',
        header: 'Código',
        align: 'right',
        width: 130,
        cell: (m) => codeControl(m),
      },
    ],
    // codeControl closes over `shown`
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown],
  );

  if (loading) return <p className="text-sm text-text-muted">Cargando correos…</p>;
  if (failed) {
    return (
      <LoadFailure message="No se pudieron cargar los correos recibidos." onRetry={onRetry} />
    );
  }
  if (!messages || messages.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong bg-background px-4 py-8 text-center text-text-muted">
        <Inbox className="mb-1 size-6" aria-hidden="true" />
        <p className="text-sm font-semibold text-text-main">Todavía no llegó ningún correo</p>
        <p className="max-w-[52ch] text-sm">
          Reenviá un correo con una factura a la dirección de la casilla. Si tu proveedor de correo
          pide confirmar el reenvío, el código aparece acá.
        </p>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
      <DataTable
        rows={messages}
        columns={columns}
        rowKey={(m) => m.id}
        ariaLabel="Últimos correos recibidos"
        renderMobileCard={(m) => {
          const discarded = discardedLine(m);
          return (
            <article className="space-y-2 p-1">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 break-words text-sm font-semibold text-text-main">
                  {m.subject || '(sin asunto)'}
                </p>
                <time dateTime={m.receivedAt} className="shrink-0 text-xs text-text-muted">
                  {formatInstant(m.receivedAt)}
                </time>
              </div>
              <p className="truncate text-xs text-text-muted" title={m.from}>
                {m.from}
              </p>
              <StatusBadge status={resultStatus(m)}>{resultLine(m)}</StatusBadge>
              {discarded ? <p className="text-xs text-status-warning">{discarded}</p> : null}
              {codeControl(m)}
            </article>
          );
        }}
      />
    </div>
  );
}
