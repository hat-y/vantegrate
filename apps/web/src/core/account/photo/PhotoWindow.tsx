'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Avatar } from '@/core/components/ui/Avatar';
import { useToast } from '@/core/components/ui/Toast';
import { DraftModal, setupBtn, setupBtnPrimary } from '@/core/setup/components/ui';
import { photosChanged } from '@/core/setup/queryKeys';
import { photoError, removePhoto, uploadPhoto } from './client';
import { PHOTO_TYPES, WHOLE, draw, moved, openImage, photoFile, type Crop } from './image';

export interface PhotoWindowProps {
  /** Whose photo, by name. */
  name: string;
  email?: string;
  photoUrl?: string | null;
  /** Set for another person; without it the photo is one's own. */
  userId?: string;
  /** While viewing as another person, «one's own» is theirs. */
  actingAsName?: string | null;
  onClose: () => void;
}

const HELP = 'JPG, PNG o WebP. Arrastrala para acomodarla.';
const PREVIEW = 240;
/** Pixels of the preview an arrow key moves. */
const STEP = 16;
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
};

export function PhotoWindow({ name, email, photoUrl, userId, actingAsName, onClose }: PhotoWindowProps) {
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [crop, setCrop] = useState<Crop>(WHOLE);
  const [pending, setPending] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const router = useRouter();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const about = actingAsName
    ? `Estás viendo como ${actingAsName}: esta es su foto. ${HELP}`
    : userId
      ? `La foto de ${name}. ${HELP}`
      : HELP;

  // The control that had the focus is gone once there is a picture.
  useEffect(() => {
    if (image) canvas.current?.focus();
  }, [image]);

  useLayoutEffect(() => {
    if (image && canvas.current) draw(canvas.current, image, crop);
  }, [image, crop]);

  const choose = async (file: File | undefined) => {
    if (!file || busy.current) return;
    setError(null);
    try {
      setImage(await openImage(file));
      setCrop(WHOLE);
    } catch {
      setError('No pudimos abrir ese archivo. Elegí una foto JPG, PNG o WebP.');
    }
  };

  const run = async (kind: 'save' | 'remove', work: () => Promise<unknown>, done: string, failed: string) => {
    if (busy.current) return;
    busy.current = true;
    setPending(kind);
    setError(null);
    try {
      await work();
      photosChanged(queryClient);
      // The header and «Mi perfil» are painted by the server.
      router.refresh();
      toast({ title: done, type: 'success' });
      onClose();
    } catch (err) {
      setError(photoError(err, Boolean(userId), failed));
      // The grant may have been taken away: what offers the window is read again.
      if ((err as { status?: number }).status === 403) photosChanged(queryClient);
      busy.current = false;
      setPending(null);
    }
  };

  const save = () =>
    image &&
    void run(
      'save',
      async () => uploadPhoto(await photoFile(image, crop), userId),
      'Guardamos la foto.',
      'No se pudo guardar la foto. Intentá de nuevo.',
    );
  const remove = () =>
    void run('remove', () => removePhoto(userId), 'Quitamos la foto.', 'No se pudo quitar la foto. Intentá de nuevo.');

  const move = (dx: number, dy: number) => {
    if (!image || busy.current) return;
    const shown = canvas.current?.clientWidth || PREVIEW;
    setCrop((now) => moved(image, now, dx, dy, shown));
  };

  return (
    <DraftModal
      dirty={image !== null}
      onClose={pending ? () => {} : onClose}
      title="Cambiar foto"
      description={about}
      footer={() => (
        <>
          {photoUrl ? (
            <button type="button" className={`${setupBtn} mr-auto !text-status-danger`} disabled={!!pending} onClick={remove}>
              {pending === 'remove' ? 'Quitando…' : 'Quitar'}
            </button>
          ) : null}
          {image ? (
            <button type="button" className={setupBtn} disabled={!!pending} onClick={() => input.current?.click()}>
              Elegir otra
            </button>
          ) : null}
          <button type="button" className={setupBtnPrimary} disabled={!image || !!pending} aria-busy={pending === 'save'} onClick={save}>
            {pending === 'save' ? 'Subiendo…' : 'Guardar foto'}
          </button>
        </>
      )}
    >
      <div
        data-testid="photo-drop"
        className="flex flex-col items-center gap-3 py-2"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void choose(e.dataTransfer.files[0]);
        }}
      >
        {error ? (
          <p role="alert" className="w-full rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger">
            {error}
          </p>
        ) : null}
        {image ? (
          <>
            <canvas
              ref={canvas}
              width={PREVIEW * 2}
              height={PREVIEW * 2}
              tabIndex={0}
              role="application"
              aria-label="Posición de la foto. Movela arrastrando o con las flechas."
              className="size-60 max-w-full cursor-grab touch-none rounded-full border border-border-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              onKeyDown={(e) => {
                const step = ARROWS[e.key];
                if (!step) return;
                e.preventDefault();
                move(...step);
              }}
              onPointerDown={(e) => {
                drag.current = { x: e.clientX, y: e.clientY };
                e.currentTarget.setPointerCapture?.(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (!drag.current) return;
                move(e.clientX - drag.current.x, e.clientY - drag.current.y);
                drag.current = { x: e.clientX, y: e.clientY };
              }}
              onPointerUp={() => (drag.current = null)}
              onPointerCancel={() => (drag.current = null)}
            />
            <label className="flex w-full max-w-60 items-center gap-3 text-sm text-text-muted">
              Acercar
              <input
                type="range"
                min={1}
                max={3}
                step={0.05}
                value={crop.zoom}
                disabled={!!pending}
                className="min-h-11 flex-1 accent-primary sm:min-h-6"
                onChange={(e) => setCrop((now) => ({ ...now, zoom: Number(e.target.value) }))}
              />
            </label>
          </>
        ) : (
          <>
            <Avatar name={name} email={email} photoUrl={photoUrl} size="xl" />
            <button type="button" className={setupBtn} onClick={() => input.current?.click()}>
              Elegir foto
            </button>
            <p className="text-center text-sm text-text-muted">También podés soltarla acá.</p>
          </>
        )}
        {pending === 'save' ? (
          <p role="status" className="text-sm text-text-muted">
            Subiendo la foto…
          </p>
        ) : null}
        <input
          ref={input}
          type="file"
          hidden
          accept={PHOTO_TYPES.join(',')}
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            // Choosing the same file again must count.
            e.target.value = '';
          }}
        />
      </div>
    </DraftModal>
  );
}
