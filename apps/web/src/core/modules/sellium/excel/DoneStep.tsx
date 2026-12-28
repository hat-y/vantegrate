'use client';

/** How a saved or an undone load ended. */

import Link from 'next/link';
import type { ImportDto } from '@vantegrate/api-types';
import { imports } from './client';
import { useDownload } from './useDownload';
import { BUTTON, CARD, Heading, Notice, PRIMARY } from './parts';
import { agree, count, counted, WORDS, type ImportObject } from './words';

export default function DoneStep({
  load,
  object,
  failure,
  onRetry,
  onUndo,
  onRestart,
  onInProgress,
}: {
  onInProgress: () => void;
  load: ImportDto;
  object: ImportObject;
  failure?: string;
  /** The same undo can be sent again. */
  onRetry?: () => void;
  onUndo: () => void;
  onRestart: () => void;
}) {
  const words = WORDS[object];
  const download = useDownload(onInProgress);
  const { result, undo } = load;
  const listHref = `/sellium/${words.slug}`;
  const left = result?.leftOut ?? 0;

  return (
    <div className="space-y-4">
      {failure ? (
        <Notice title={failure}>
          {onRetry ? (
            <button type="button" className={PRIMARY} onClick={onRetry}>
              Probar de nuevo
            </button>
          ) : null}
        </Notice>
      ) : null}
      {download.error ? <Notice title={download.error} /> : null}
      <div className={`${CARD} space-y-3`}>
        {load.status === 'undone' ? (
          <>
            <Heading>Deshicimos la carga</Heading>
            {undo ? (
              <>
                <p className="text-sm text-text-main">
                  {`A la papelera fueron ${counted(undo.deleted, 'registro que había creado', 'registros que había creado')}; a como estaban ${undo.restored === 1 ? 'volvió' : 'volvieron'} ${count(undo.restored)}.`}
                </p>
                {undo.leftAlone.length > 0 ? (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-status-warning">
                      {`Dejamos como están ${count(undo.leftAlone.length)}:`}
                    </p>
                    <ul className="max-h-none space-y-1 text-sm text-text-muted">
                      {undo.leftAlone.map((l) => (
                        <li key={`${l.row}-${l.name}`}>{`Fila ${l.row}, ${l.name}: ${l.reason}`}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            ) : null}
          </>
        ) : result ? (
          <>
            <Heading>{`Listo: se trajeron ${count(result.created + result.updated)} ${words.many}`}</Heading>
            <p className="text-sm text-text-main">
              {[
                `${count(result.created)} ${agree(words, 'nuevos', 'nuevas')} y ${count(result.updated)} ${agree(words, 'actualizados', 'actualizadas')}.`,
                result.unchanged > 0 ? `${count(result.unchanged)} ya estaban igual.` : '',
                result.skipped > 0 ? `${count(result.skipped)} que ya existían quedaron como estaban.` : '',
                result.categoriesCreated > 0
                  ? `${result.categoriesCreated === 1 ? 'Se creó' : 'Se crearon'} ${counted(result.categoriesCreated, 'categoría', 'categorías')}.`
                  : '',
                left > 0 ? `${left === 1 ? 'Quedó' : 'Quedaron'} afuera ${counted(left, 'fila', 'filas')}.` : '',
              ]
                .filter(Boolean)
                .join(' ')}
            </p>
          </>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Link href={listHref} className={PRIMARY}>
            {`Ver ${agree(words, 'los', 'las')} ${words.many}`}
          </Link>
          {left > 0 ? (
            <button
              type="button"
              className={BUTTON}
              disabled={download.busy}
              onClick={() => void download.run(imports.problemsUrl(load.id, 'xlsx'))}
            >
              {download.busy ? 'Preparando el archivo…' : left === 1
                  ? 'Bajar la fila'
                  : `Bajar las ${count(left)} filas`}
            </button>
          ) : null}
          {load.status === 'saved' ? (
            <button type="button" className={BUTTON} onClick={onUndo}>
              Deshacer la carga
            </button>
          ) : (
            <button type="button" className={BUTTON} onClick={onRestart}>
              Traer otro archivo
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
