'use client';

import React, { useEffect, useRef, useState } from 'react';
import { formatSize } from '@/core/modules/arconte/lib/format';
import { setupBtn } from '@/core/setup/components/ui';

export const ACCEPTED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
/** What Arconte takes per file. */
const MAX_BYTES = 4 * 1024 * 1024;

export function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function fileProblem(file: File): string | null {
  if (!ACCEPTED.includes(file.type)) return 'Subí un PDF o una imagen JPG, PNG o WebP.';
  if (file.size === 0) return 'El archivo está vacío.';
  if (file.size > MAX_BYTES) return 'El archivo pesa más de 4 MB. Subilo con menor resolución.';
  return null;
}

const FRAME = 'rounded-lg border border-border-subtle bg-surface-alt';

export function DocumentView({
  src,
  pdf,
  name,
  tall,
  imageRef,
  onFailed,
}: {
  src?: string;
  pdf: boolean;
  name: string;
  /** As high as the window lets it, where there is room beside it. */
  tall?: boolean;
  imageRef?: React.Ref<HTMLIFrameElement & HTMLImageElement>;
  onFailed?: () => void;
}) {
  return pdf ? (
    <iframe ref={imageRef} src={src} title={`Documento ${name}`} className={`h-96 w-full ${tall ? '@[960px]/workspace:h-[calc(100dvh-18rem)]' : ''} ${FRAME}`} />
  ) : (
    // eslint-disable-next-line @next/next/no-img-element -- a local or private file, size unknown
    <img
      ref={imageRef}
      src={src}
      alt={`Documento ${name}`}
      onError={onFailed}
      className={`mx-auto block max-h-96 object-contain ${tall ? '@[960px]/workspace:max-h-[calc(100dvh-18rem)]' : ''} ${FRAME}`}
    />
  );
}

function FilePreview({ file, tall, onFailed }: { file: File; tall?: boolean; onFailed: () => void }) {
  const shown = useRef<HTMLIFrameElement & HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (shown.current) shown.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <DocumentView imageRef={shown} pdf={file.type === 'application/pdf'} name={file.name} tall={tall} onFailed={onFailed} />;
}

/** Choosing a document of the computer and seeing it; `onChange` gets `null` when the one chosen cannot be used. */
export function FilePicker({
  file,
  disabled,
  tall,
  onChange,
}: {
  file: File | null;
  disabled?: boolean;
  tall?: boolean;
  onChange: (next: File | null) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const choose = (event: React.ChangeEvent<HTMLInputElement>) => {
    const next = event.target.files?.[0];
    if (!next) return;
    const problem = fileProblem(next);
    setError(problem);
    onChange(problem ? null : next);
  };
  const label = file ? 'Elegir otro documento' : 'Elegir documento';
  return (
    <>
      <label
        className={`${setupBtn} relative inline-flex cursor-pointer has-[:disabled]:cursor-not-allowed has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary`}
      >
        {label}
        <input
          type="file"
          aria-label={label}
          accept={ACCEPTED.join(',')}
          disabled={disabled}
          onChange={choose}
          // The same file can be chosen again after a refusal.
          onClick={(e) => {
            e.currentTarget.value = '';
          }}
          className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
      {file ? (
        <>
          <p className="text-sm text-text-muted [overflow-wrap:anywhere]">{`${file.name} · ${formatSize(file.size)}`}</p>
          <FilePreview
            file={file}
            tall={tall}
            onFailed={() => {
              onChange(null);
              setError('No se pudo abrir la imagen. Probá con otro archivo.');
            }}
          />
        </>
      ) : (
        <p className="text-sm text-text-muted">PDF, JPG, PNG o WebP, hasta 4 MB.</p>
      )}
    </>
  );
}
