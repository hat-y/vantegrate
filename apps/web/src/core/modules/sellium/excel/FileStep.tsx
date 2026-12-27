'use client';

import { useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import type { ImportDto } from '@vantegrate/api-types';
import { userMessage } from '@/core/lib/errors/userError';
import { imports, isTryAgain } from './client';
import { CARD, Heading, Notice, PRIMARY, Working } from './parts';
import { WORDS, type ImportObject } from './words';

const MAX_BYTES = 10 * 1024 * 1024;
/** The old .xls can be picked so that the answer explains how to save it as .xlsx. */
const ACCEPT = '.xlsx,.xls,.csv';

export default function FileStep({ object, onLoaded }: { object: ImportObject; onLoaded: (load: ImportDto) => void }) {
  const [reading, setReading] = useState<string | null>(null);
  // `again`: refused only because something else was being saved.
  const [failed, setFailed] = useState<{ file: string; message: string; again?: File } | null>(null);
  const [over, setOver] = useState(false);
  // An earlier load can be opened while a file is read: the answer of the file no longer counts.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const take = async (file: File | undefined) => {
    if (!file || reading) return;
    setFailed(null);
    if (file.size > MAX_BYTES) {
      setFailed({
        file: file.name,
        message: 'El archivo pesa más de 10 MB. Partilo en varios más chicos y subilos de a uno. No se guardó nada.',
      });
      return;
    }
    setReading(file.name);
    try {
      const load = await imports.upload(object, file);
      if (shown.current) onLoaded(load);
    } catch (error) {
      // Uploading only reads the file: whatever happened, nothing was saved.
      setFailed({
        file: file.name,
        message: userMessage(error, 'No pudimos leer el archivo. No se guardó nada. Probá de nuevo.'),
        again: isTryAgain(error) ? file : undefined,
      });
    } finally {
      setReading(null);
    }
  };

  return (
    <div className="space-y-3">
      <Heading>Elegí tu archivo</Heading>
      {failed ? (
        <Notice title={`No pudimos abrir «${failed.file}»`} detail={failed.message}>
          {failed.again ? (
            <button type="button" className={PRIMARY} onClick={() => void take(failed.again)}>
              Probar de nuevo
            </button>
          ) : null}
        </Notice>
      ) : null}
      {reading ? (
        <Working title={`Leyendo «${reading}»…`} detail="Todavía no se guardó nada." />
      ) : (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            void take(event.dataTransfer.files[0]);
          }}
          className={`${CARD} flex flex-col items-center gap-3 border-2 border-dashed py-10 text-center ${over ? 'border-primary bg-primary-soft' : 'border-border-strong'}`}
        >
          <Upload className="size-8 text-primary" aria-hidden="true" />
          <p className="max-w-[56ch] text-sm text-text-muted">
            {`Un Excel (.xlsx) o un CSV con tus ${WORDS[object].many}, como lo tengas: después decís qué es cada columna. Hasta 10 MB y 10.000 filas.`}
          </p>
          <label className={`${PRIMARY} cursor-pointer focus-within:ring-2 focus-within:ring-primary/40`}>
            Elegir archivo
            <input
              type="file"
              accept={ACCEPT}
              aria-label="Elegir archivo"
              className="sr-only"
              onChange={(event) => {
                void take(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}
