'use client';

/**
 * «Fotos» of a product: in its record, in its edit form and right after it is created. Every
 * change is saved at once, apart from the form around it.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useOptionalPermissions } from '@/core/components/entity/PermissionProvider';
import { recordActionClass } from '@/core/components/entity/RecordHeader';
import {
  PICTURE_TYPES,
  PictureError,
  fileProblem,
  listPictures,
  makeMainPicture,
  removePicture,
  uploadPicture,
  uploadProblem,
} from '../client';
import { holdPage } from '../leaveWarning';
import { mayChangePictures } from '../mayChangePictures';
import Picture from './Picture';

interface Upload {
  seq: number;
  file: File;
  progress: number;
  /** Why it did not go; absent while it waits or uploads. */
  error?: string;
  /** The same file would be refused again. */
  final?: boolean;
}

export interface ProductPicturesProps {
  productId: string;
  name: string;
  /** As the record answered them, main first; absent to ask for them. */
  pictures?: string[];
  /** The tenant has no pictures to offer (asking answered 403). */
  onUnavailable?: () => void;
  /** Inside a record window: small squares, and «Agregar fotos» is one more of them. */
  inWindow?: boolean;
}

export default function ProductPictures({ productId, name, pictures, onUnavailable, inWindow = false }: ProductPicturesProps) {
  const router = useRouter();
  const titleId = useId();
  const canChange = mayChangePictures(useOptionalPermissions()?.grants);
  const choose = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const nextSeq = useRef(0);
  // What changed here since the record was read; a record read again replaces it.
  const [changed, setChanged] = useState<{ source?: string[]; ids: string[] }>();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = changed && changed.source === pictures ? changed.ids : (pictures ?? changed?.ids);

  const source = useRef(pictures);
  useEffect(() => {
    source.current = pictures;
  }, [pictures]);

  const reload = useCallback(async () => {
    try {
      const next = await listPictures(productId);
      setChanged({ source: source.current, ids: next });
      setError(null);
    } catch (err) {
      if (err instanceof PictureError && err.status === 403 && onUnavailable) onUnavailable();
      else setError('No se pudieron cargar las fotos. Recargá la página.');
    }
  }, [productId, onUnavailable]);

  const asked = pictures === undefined;
  useEffect(() => {
    if (asked) void Promise.resolve().then(reload);
  }, [asked, reload]);

  const update = (seq: number, next: Partial<Upload>) =>
    setUploads((all) => all.map((u) => (u.seq === seq ? { ...u, ...next } : u)));

  const start = (upload: Upload) => {
    const release = holdPage();
    queue.current = queue.current.then(async () => {
      try {
        await uploadPicture(productId, upload.file, (progress) => update(upload.seq, { progress }));
        await reload();
        setUploads((all) => all.filter((u) => u.seq !== upload.seq));
        router.refresh();
      } catch (err) {
        update(upload.seq, { error: uploadProblem(err) });
      } finally {
        release();
      }
    });
  };

  const add = (files: FileList | File[] | null) => {
    const added = Array.from(files ?? []).map((file): Upload => {
      const problem = fileProblem(file);
      return {
        seq: nextSeq.current++,
        file,
        progress: 0,
        ...(problem ? { error: problem, final: true } : {}),
      };
    });
    setUploads((all) => [...all, ...added]);
    added.filter((u) => !u.error).forEach(start);
  };

  const retry = (upload: Upload) => {
    const again = { ...upload, progress: 0, error: undefined };
    update(upload.seq, again);
    start(again);
  };

  const change = async (request: () => Promise<unknown>, failure: string) => {
    setError(null);
    try {
      await request();
    } catch (err) {
      setError(err instanceof PictureError && err.status === 403 ? uploadProblem(err) : failure);
      return;
    }
    await reload();
    router.refresh();
  };

  if (ids === undefined && !error) return null;

  const picker = (ref: typeof choose, label: string, capture?: 'environment') => (
    <input
      ref={ref}
      type="file"
      aria-label={label}
      accept={PICTURE_TYPES.join(',')}
      multiple={!capture}
      capture={capture}
      className="sr-only"
      tabIndex={-1}
      onChange={(e) => {
        add(e.target.files);
        e.target.value = '';
      }}
    />
  );

  const tile =
    'size-18 rounded-lg border border-dashed border-border-field text-sm font-semibold text-primary hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
  const action = `min-h-11 font-semibold hover:underline sm:min-h-9 ${inWindow ? 'text-left' : ''}`;
  const buttons = canChange ? (
    <>
      {picker(choose, 'Elegir fotos')}
      {picker(camera, 'Sacar una foto', 'environment')}
      <button
        type="button"
        className={`${inWindow ? tile : recordActionClass('secondary')} sm:hidden`}
        onClick={() => camera.current?.click()}
      >
        Sacar foto
      </button>
      <button
        type="button"
        className={inWindow ? tile : recordActionClass('secondary')}
        onClick={() => choose.current?.click()}
      >
        Agregar fotos
      </button>
    </>
  ) : null;

  return (
    <section
      aria-labelledby={titleId}
      className={inWindow ? 'space-y-2' : 'space-y-3 px-5 pt-5 md:px-6 md:pt-6'}
      onDragOver={canChange ? (e) => e.preventDefault() : undefined}
      onDrop={
        canChange
          ? (e) => {
              e.preventDefault();
              add(e.dataTransfer.files);
            }
          : undefined
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3
          id={titleId}
          className={`grow font-display ${inWindow ? 'text-base font-semibold text-primary' : 'text-sm font-bold tracking-tight text-text-main'}`}
        >
          Fotos
        </h3>
        {inWindow ? null : buttons}
      </div>

      {ids?.length === 0 && !(inWindow && canChange) ? (
        <p className="text-sm text-text-muted">
          Todavía no tiene fotos.
          {canChange ? <span className="hidden sm:inline"> También podés arrastrarlas acá.</span> : null}
        </p>
      ) : null}
      {(ids && ids.length > 0) || (inWindow && canChange) ? (
        <ul className={inWindow ? 'flex flex-wrap items-center gap-x-4 gap-y-2' : 'grid grid-cols-2 gap-3 sm:grid-cols-4'}>
          {(ids ?? []).map((id, index) => (
            <li key={id} className={inWindow ? 'flex items-center gap-2' : 'min-w-0 space-y-1'}>
              <Picture
                id={id}
                alt={index === 0 ? `Foto principal de ${name}` : `Foto ${index + 1} de ${name}`}
                side={inWindow ? 72 : 160}
                className={
                  inWindow
                    ? 'size-18 rounded-lg border border-border-subtle'
                    : 'aspect-square h-auto w-full rounded-lg border border-border-subtle'
                }
              />
              <div
                className={`flex text-sm ${inWindow ? 'flex-col items-start' : 'min-h-11 flex-wrap items-center gap-x-3 sm:min-h-9'}`}
              >
                {index === 0 ? (
                  <span className="font-semibold text-text-muted">Principal</span>
                ) : canChange ? (
                  <button
                    type="button"
                    aria-label={`Hacer principal la foto ${index + 1}`}
                    className={`${action} text-primary`}
                    onClick={() =>
                      void change(() => makeMainPicture(id), 'No se pudo cambiar la foto principal. Intentá de nuevo.')
                    }
                  >
                    Hacer principal
                  </button>
                ) : null}
                {canChange ? (
                  <button
                    type="button"
                    aria-label={`Quitar la foto ${index + 1}`}
                    className={`${action} text-status-danger`}
                    onClick={() => setRemoving(id)}
                  >
                    Quitar
                  </button>
                ) : null}
              </div>
            </li>
          ))}
          {inWindow && canChange ? <li className="flex gap-3">{buttons}</li> : null}
        </ul>
      ) : null}

      {uploads.length > 0 ? (
        <ul className="space-y-2" aria-live="polite">
          {uploads.map((upload) => (
            <li key={upload.seq} className="rounded-lg border border-border-subtle px-3 py-2 text-sm">
              <p className="break-all font-semibold">{upload.file.name}</p>
              {upload.error ? (
                <div className="flex flex-wrap items-center gap-x-3">
                  <span className="text-status-danger">{upload.error}</span>
                  {upload.final ? null : (
                    <button
                      type="button"
                      aria-label={`Reintentar ${upload.file.name}`}
                      className="min-h-11 font-semibold text-primary hover:underline sm:min-h-9"
                      onClick={() => retry(upload)}
                    >
                      Reintentar
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Descartar ${upload.file.name}`}
                    className="min-h-11 font-semibold text-text-muted hover:underline sm:min-h-9"
                    onClick={() => setUploads((all) => all.filter((u) => u.seq !== upload.seq))}
                  >
                    Descartar
                  </button>
                </div>
              ) : (
                <div
                  role="progressbar"
                  aria-label={`Subiendo ${upload.file.name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={upload.progress}
                  className="mt-1 h-1 overflow-hidden rounded-full bg-border-subtle"
                >
                  <div className="h-full bg-primary" style={{ width: `${upload.progress}%` }} />
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Quitar foto"
        description="La foto deja de verse en el producto y en el catálogo."
        message={`¿Quitar esta foto de ${name}? No se puede deshacer.`}
        confirmLabel="Quitar"
        cancelLabel="Volver"
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const id = removing;
          setRemoving(null);
          if (id) void change(() => removePicture(id), 'No se pudo quitar la foto. Intentá de nuevo.');
        }}
      />
    </section>
  );
}
