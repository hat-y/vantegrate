'use client';

/** What each row would do, and the rows with problems corrected there. Nothing is saved yet. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ImportDto, ImportProblemDto, ImportReviewDto, ImportRowDto, ImportRowRequest } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { imports, isInProgress } from './client';
import { useDownload } from './useDownload';
import RowCorrection from './RowCorrection';
import { BUTTON, CARD, Heading, Notice, PRIMARY, Working } from './parts';
import { agree, count, counted, targetLabel, WORDS, type ImportObject } from './words';

export interface ConfirmFigures {
  expectedNew: number;
  expectedUpdate: number;
  createCategories: boolean;
  leaveOutProblems: boolean;
}

export interface SaveFailure {
  text: string;
  /** The row the save stopped at. */
  row?: number | null;
  /** The same figures can be sent again. */
  retry?: boolean;
}

const FILTERS = [
  { key: 'problems', label: 'Con problemas', of: 'problems' },
  { key: 'warnings', label: 'Para mirar', of: 'warnings' },
  { key: 'new', label: 'Nuevos', of: 'new' },
  { key: 'update', label: 'Se actualizan', of: 'update' },
  { key: 'leftOut', label: 'Quedan afuera', of: 'leftOut' },
] as const;

type Filter = (typeof FILTERS)[number]['key'];

/** How many rows nothing tells apart, and what bringing them again would do. */
function withoutCodeNotice(n: number, object: ImportObject, byName: boolean): string {
  if (object === 'Customer') {
    return `${counted(n, 'cliente viene', 'clientes vienen')} sin identificación ni correo. Si traés este archivo otra vez, se crean repetidos.`;
  }
  const rows = `${counted(n, 'producto viene', 'productos vienen')} sin código (SKU)`;
  return byName
    ? `${rows}: ${n === 1 ? 'se busca' : 'se buscan'} por nombre.`
    : `${rows}. Si traés este archivo otra vez, se crean repetidos, salvo que los busques por nombre.`;
}

export default function ReviewStep({
  load,
  object,
  failure,
  onClearFailure,
  onBack,
  onConfirm,
  onInProgress,
}: {
  onInProgress: () => void;
  load: ImportDto;
  object: ImportObject;
  failure: SaveFailure | null;
  onClearFailure: () => void;
  onBack: () => void;
  onConfirm: (figures: ConfirmFigures) => void;
}) {
  const words = WORDS[object];
  const [review, setReview] = useState<ImportReviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('problems');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ImportRowDto | null>(null);
  const download = useDownload(onInProgress);
  // Kept out of the effect's dependencies: the parent makes a new function on every draw.
  const waitFor = useRef(onInProgress);
  useLayoutEffect(() => {
    waitFor.current = onInProgress;
  });
  // Which rows are shown first is chosen once: by what the first answer holds.
  const chose = useRef(false);

  // An answer that arrives after a newer question says nothing.
  const asked = useRef(0);

  const read = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const answer = await imports.review(load.id, filter, page);
      if (mine !== asked.current) return;
      setError(null);
      if (!chose.current) {
        chose.current = true;
        // Problems first; without them, what is worth a look or what will be saved.
        const first = FILTERS.map((f) => f.key).find((key) => (answer.summary[key] ?? 0) > 0);
        if (!answer.summary.problems && first) {
          setFilter(first);
          return;
        }
      }
      // Rows that were corrected may have taken the last page with them.
      const last = Math.max(1, Math.ceil(answer.totalRows / answer.pageSize));
      if (page > last) {
        setPage(last);
        return;
      }
      setReview(answer);
    } catch (failed) {
      if (mine !== asked.current) return;
      if (isInProgress(failed)) {
        waitFor.current();
        return;
      }
      setError(userMessage(failed, 'No pudimos revisar el archivo. No se guardó nada. Probá de nuevo.'));
    }
  }, [load.id, filter, page]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
  }, [read]);

  const correct = async (row: number, change: ImportRowRequest) => {
    try {
      await imports.correct(load.id, row, change);
    } catch (failed) {
      if (!isInProgress(failed)) throw failed;
      onInProgress();
      return;
    }
    onClearFailure();
    setEditing(null);
    await read();
  };

  /** The row a save stopped at, read again from the server. */
  const openRow = async (row: number) => {
    try {
      const answer = await imports.correct(load.id, row, {});
      setEditing(answer.rows[0] ?? null);
    } catch (failed) {
      if (isInProgress(failed)) {
        onInProgress();
        return;
      }
      setError(userMessage(failed, 'No pudimos abrir la fila. Probá de nuevo.'));
    }
  };

  if (!review) {
    return error ? (
      <Notice title={error}>
        <button type="button" className={BUTTON} onClick={onBack}>
          Volver a las columnas
        </button>
        <button type="button" className={PRIMARY} onClick={() => void read()}>
          Reintentar
        </button>
      </Notice>
    ) : (
      <Working title="Revisando tu archivo…" detail="Todavía no se guardó nada." />
    );
  }

  const { summary, newCategories } = review;
  const total = summary.new + summary.update;
  const figures: ConfirmFigures = {
    expectedNew: summary.new,
    expectedUpdate: summary.update,
    createCategories: newCategories.length > 0,
    leaveOutProblems: summary.problems > 0,
  };
  const blocked = review.problems.length > 0;
  const outside = summary.problems + summary.leftOut;
  const codeKey = words.code;
  const code = load.targets.find((t) => t.key === codeKey);
  const codeLabel = code ? targetLabel(code) : 'Código';
  const shownName = (row: ImportRowDto) => row.values.Name || '(sin nombre)';
  /** What is wrong, or what would be done and what of it is worth a look. */
  const what = (row: ImportRowDto) => {
    const said = (p: ImportProblemDto) =>
      `«${p.column}» ${p.value ? `dice «${p.value}»` : 'no tiene nada'}. ${p.message}`;
    const doubts = row.warnings ?? [];
    if (row.problems.length > 0) {
      return <span className="text-status-danger">{row.problems.map(said).join(' ')}</span>;
    }
    if (doubts.length === 0) {
      return (
        <span className="text-text-muted">
          {{ new: agree(words, 'Es nuevo', 'Es nueva'), update: 'Se actualiza', leftOut: 'La dejaste afuera', unchanged: 'No cambia', skip: 'Ya existe' }[row.action] ?? ''}
        </span>
      );
    }
    return doubts.map((doubt) => (
      <span key={`${doubt.column}:${doubt.value}`} className="block text-status-warning">
        {said(doubt)}
      </span>
    ));
  };
  const actions = (row: ImportRowDto) =>
    row.action === 'leftOut' ? (
      <button
        type="button"
        className={BUTTON}
        aria-label={`Volver a incluir la fila ${row.row}`}
        onClick={() => void correct(row.row, { leftOut: false }).catch((e) => setError(userMessage(e, 'No se pudo cambiar la fila.')))}
      >
        Volver a incluir
      </button>
    ) : (
      <button type="button" className={BUTTON} aria-label={`Corregir la fila ${row.row}`} onClick={() => setEditing(row)}>
        Corregir
      </button>
    );
  const columns: DataTableColumn<ImportRowDto>[] = [
    { key: 'row', header: 'Fila', width: 80, cell: (r) => r.row },
    { key: 'name', header: 'Nombre', minWidth: 180, cell: shownName },
    ...(codeKey ? [{ key: 'code', header: codeLabel, width: 140, cell: (r: ImportRowDto) => r.values[codeKey] || '—' }] : []),
    {
      key: 'what',
      header: 'Qué pasa',
      minWidth: 260,
      cellClassName: '!whitespace-normal break-words',
      cell: what,
    },
    { key: 'actions', header: 'Acciones', headerNode: <span className="sr-only">Acciones</span>, width: 160, align: 'right', cell: actions },
  ];
  const pages = Math.max(1, Math.ceil(review.totalRows / review.pageSize));

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Heading>Revisá antes de guardar</Heading>
        <p className="text-sm text-text-muted">Todavía no se guardó nada.</p>
      </div>
      {failure ? (
        <Notice title={failure.text}>
          {failure.row ? (
            <button type="button" className={PRIMARY} onClick={() => void openRow(failure.row!)}>
              {`Corregir la fila ${failure.row}`}
            </button>
          ) : null}
          {failure.retry ? (
            <button type="button" className={PRIMARY} onClick={() => onConfirm(figures)}>
              Probar de nuevo
            </button>
          ) : null}
        </Notice>
      ) : null}
      {error ? <Notice title={error} /> : null}
      {download.error ? <Notice title={download.error} /> : null}
      {blocked ? (
        <Notice title={review.problems.join(' ')}>
          <button type="button" className={PRIMARY} onClick={onBack}>
            Elegir la columna
          </button>
        </Notice>
      ) : null}

      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          [summary.new, `${words.many} ${agree(words, 'nuevos', 'nuevas')}`],
          [summary.update, 'se actualizan'],
          [summary.problems, 'con problemas'],
          [summary.unchanged + summary.skipped, 'quedan como están'],
        ].map(([n, label]) => (
          <li key={label} className={CARD}>
            <span className="block text-2xl font-bold tabular-nums text-text-main">{count(n as number)}</span>
            <span className="text-sm text-text-muted">{label}</span>
          </li>
        ))}
      </ul>
      {newCategories.length > 0 ? (
        <p className="max-w-[65ch] text-sm text-text-main">
          {`Al guardar se ${newCategories.length === 1 ? 'crea' : 'crean'} ${counted(newCategories.length, 'categoría nueva', 'categorías nuevas')}: ${newCategories.map((c) => c.name).join(', ')}.`}
        </p>
      ) : null}

      {review.withoutCode ? (
        <p className="max-w-[65ch] text-sm text-text-main">
          {withoutCodeNotice(review.withoutCode, object, load.matchByName ?? false)}
        </p>
      ) : null}

      {summary.warnings ? (
        <p className="text-sm text-text-main">
          <strong className="text-status-warning">{`${counted(summary.warnings, 'fila', 'filas')} para mirar.`}</strong>{' '}
          {summary.warnings === 1 ? 'Se guarda igual: corregila, o dejala como está.' : 'Se guardan igual: corregilas, o dejalas como están.'}
        </p>
      ) : null}
      {summary.problems > 0 ? (
        <p className="text-sm text-text-main">
          <strong>{`${counted(summary.problems, 'fila', 'filas')} para corregir.`}</strong>{' '}
          {summary.problems === 1 ? 'Corregila acá, o seguí sin ella.' : 'Corregilas acá, o seguí sin ellas.'}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.filter((f) => f.key === filter || (summary[f.of] ?? 0) > 0).map((f) => (
          <button
            key={f.key}
            type="button"
            aria-pressed={f.key === filter}
            className={`${BUTTON} aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary`}
            onClick={() => {
              setFilter(f.key);
              setPage(1);
            }}
          >
            {`${f.key === 'new' ? agree(words, 'Nuevos', 'Nuevas') : f.label} ${count(summary[f.of] ?? 0)}`}
          </button>
        ))}
        {outside > 0 ? (
          <button
            type="button"
            className={BUTTON}
            disabled={download.busy}
            onClick={() => void download.run(imports.problemsUrl(load.id, 'xlsx'))}
          >
            {download.busy ? 'Preparando el archivo…' : 'Bajar solo estas filas'}
          </button>
        ) : null}
      </div>

      <div className={`${CARD} !p-0`}>
        {review.rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-text-muted">
            {filter === 'problems' ? 'Ninguna fila tiene problemas.' : 'No hay filas acá.'}
          </p>
        ) : (
        <DataTable
          rows={review.rows}
          columns={columns}
          rowKey={(r) => String(r.row)}
          ariaLabel="Filas del archivo"
          // Narrower than its columns it draws cards: an explanation is never off to the side.
          cardBreakpoint={840}
          renderMobileCard={(row) => (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-text-main">{`Fila ${row.row} · ${shownName(row)}`}</p>
              {codeKey ? <p className="text-sm text-text-muted">{row.values[codeKey]}</p> : null}
              <p className="text-sm">{what(row)}</p>
              {actions(row)}
            </div>
          )}
        />
        )}
        {pages > 1 ? (
          <div className="flex items-center justify-between gap-2 border-t border-border-subtle px-4 py-2 text-sm text-text-muted">
            <button type="button" className={BUTTON} disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Anterior
            </button>
            <span>{`Página ${page} de ${pages}`}</span>
            <button type="button" className={BUTTON} disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Siguiente
            </button>
          </div>
        ) : null}
      </div>

      <p className="text-sm text-text-muted">
        {summary.problems > 0
          ? `${summary.problems === 1 ? 'La fila con problemas queda' : `Las ${count(summary.problems)} filas con problemas quedan`} afuera. Al terminar vas a poder deshacer toda la carga.`
          : 'Al terminar vas a poder deshacer toda la carga.'}
      </p>
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={BUTTON} onClick={onBack}>
          Volver
        </button>
        <button type="button" className={PRIMARY} disabled={blocked || total === 0} onClick={() => onConfirm(figures)}>
          {total === 0 ? 'No hay nada para guardar' : `Traer ${count(total)} ${total === 1 ? words.one : words.many}`}
        </button>
      </div>

      {editing ? (
        <RowCorrection load={load} row={editing} onSave={(change) => correct(editing.row, change)} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}
