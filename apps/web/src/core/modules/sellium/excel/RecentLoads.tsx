'use client';

/** The person's finished loads of an object (sellium-loads S1-S2), each one to open again. */

import { useCallback, useEffect, useState } from 'react';
import type { ImportListItemDto } from '@vantegrate/api-types';
import { userMessage } from '@/core/lib/errors/userError';
import { formatInstant } from '@/core/setup/components/emailMailboxes/shared';
import { imports } from './client';
import { BUTTON, CARD, Notice } from './parts';
import { agree, counted, WORDS, type ImportObject } from './words';

export default function RecentLoads({ object, onOpen }: { object: ImportObject; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ImportListItemDto[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const words = WORDS[object];

  const read = useCallback(async () => {
    try {
      setItems((await imports.list(object)).items);
      setFailed(null);
    } catch (error) {
      setFailed(userMessage(error, 'Probá de nuevo.'));
    }
  }, [object]);

  useEffect(() => {
    // Every state it sets comes after the server answered.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
  }, [read]);

  if (failed) {
    return (
      <Notice title="No pudimos leer tus cargas anteriores" detail={failed}>
        <button type="button" className={BUTTON} onClick={() => void read()}>
          Reintentar
        </button>
      </Notice>
    );
  }
  if (items.length === 0) return null;

  return (
    <section aria-labelledby="recent-loads" className={`${CARD} space-y-2`}>
      <h2 id="recent-loads" className="font-display text-xl font-semibold text-text-main">
        Cargas anteriores
      </h2>
      <p className="max-w-[56ch] text-sm text-text-muted">{`Tus cargas de ${words.many} de los últimos 30 días.`}</p>
      <ul className="divide-y divide-border-subtle">
        {items.map((item) => {
          const when = formatInstant(item.savedAt);
          return (
            <li key={item.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                <p className="text-base font-semibold text-text-main">{item.fileName}</p>
                <p className="text-sm text-text-muted tabular-nums">
                  {`${when} · ${counted(item.created, agree(words, 'nuevo', 'nueva'), agree(words, 'nuevos', 'nuevas'))}, ${counted(item.updated, agree(words, 'actualizado', 'actualizada'), agree(words, 'actualizados', 'actualizadas'))}`}
                </p>
                {item.status === 'undone' ? <p className="text-sm font-semibold text-status-warning">Deshecha</p> : null}
              </div>
              <button
                type="button"
                className={`${BUTTON} min-w-11 shrink-0`}
                aria-label={`Ver ${item.fileName}, ${when}`}
                onClick={() => onOpen(item.id)}
              >
                Ver
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
