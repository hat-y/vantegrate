'use client';

import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { FileText, FileImage, X, UploadCloud } from 'lucide-react';

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp';
const ACCEPTED_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const ACCEPTED_EXT = /\.(pdf|jpe?g|png|webp)$/i;

function isAcceptedFile(file: File): boolean {
  if (ACCEPTED_MIMES.has(file.type)) return true;
  return ACCEPTED_EXT.test(file.name);
}

function isImage(mime?: string): boolean {
  return !!mime && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface DropzoneProps {
  /** When set, renders the "loaded" state with name + size + (optional) preview. */
  fileName?: string;
  fileSize?: number;
  fileMime?: string;
  /** Object URL for image previews. Pass `undefined` for non-image files. */
  filePreviewUrl?: string;
  /** True while the parent is converting the file (e.g. base64). Disables re-upload. */
  loading?: boolean;
  onFile: (f: File) => void;
  onRemove?: () => void;
}

export function Dropzone({
  fileName,
  fileSize,
  fileMime,
  filePreviewUrl,
  loading = false,
  onFile,
  onRemove,
}: DropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function acceptFile(file: File) {
    if (isAcceptedFile(file)) {
      setError(null);
      onFile(file);
    } else {
      setError(`Tipo de archivo no soportado: ${file.type || file.name}. Usá PDF, JPG, PNG o WEBP.`);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) acceptFile(file);
  }

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) acceptFile(file);
    // Reset the input so re-picking the same file fires `change` again.
    e.target.value = '';
  }

  const hasFile = !!fileName;
  const imagePreview = isImage(fileMime) && filePreviewUrl;

  const baseClasses =
    'border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-colors bg-surface-alt border-border-subtle';
  const activeClasses = 'border-primary bg-primary/5 ring-1 ring-inset ring-primary/20';
  const loadedClasses = 'border-primary/40 bg-primary/5 cursor-default';

  return (
    <div
      data-testid="arconte-dropzone"
      className={`${baseClasses}${isDragOver ? ` ${activeClasses}` : ''}${hasFile ? ` ${loadedClasses}` : ''}`}
      onClick={(e) => {
        // Don't re-open picker when clicking the loaded state's content or the X button.
        if (hasFile) return;
        e.stopPropagation();
        inputRef.current?.click();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      role={hasFile ? undefined : 'button'}
      tabIndex={hasFile ? -1 : 0}
      onKeyDown={(e) => {
        if (hasFile) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      aria-label={hasFile ? `Archivo cargado: ${fileName}` : 'Subir documento'}
    >
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        onChange={handleInputChange}
        disabled={loading || hasFile}
        className="hidden"
        data-testid="arconte-dropzone-input"
      />
      {loading ? (
        <div className="flex items-center justify-center gap-3 text-text-muted">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-border-subtle border-t-primary" />
          <p className="m-0 font-semibold">Cargando archivo…</p>
        </div>
      ) : hasFile ? (
        <div className="flex items-center gap-4 text-left">
          {imagePreview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={filePreviewUrl}
              alt={`Vista previa de ${fileName}`}
              className="h-16 w-16 rounded-md border border-border-subtle object-cover"
              data-testid="arconte-dropzone-preview"
            />
          ) : (
            <div className="flex h-16 w-16 items-center justify-center rounded-md border border-border-subtle bg-surface">
              {fileMime === 'application/pdf' ? (
                <FileText className="h-7 w-7 text-status-danger" aria-hidden="true" />
              ) : (
                <FileImage className="h-7 w-7 text-primary" aria-hidden="true" />
              )}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="m-0 truncate font-semibold text-text-main" data-testid="arconte-dropzone-name">
              {fileName}
            </p>
            <p className="m-0 text-sm text-text-muted">
              {fileSize !== undefined && formatBytes(fileSize)}
              {fileSize !== undefined && fileMime && ' · '}
              {fileMime}
            </p>
            {onRemove && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove();
                }}
                className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-status-danger transition hover:text-status-danger/80"
                data-testid="arconte-dropzone-remove"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Quitar archivo
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <UploadCloud className="mx-auto mb-2 h-8 w-8 text-text-muted" aria-hidden="true" />
          <p className="m-0 mb-1 font-bold text-text-main">
            Arrastrá un documento o hacé click
          </p>
          <p className="m-0 text-sm text-text-muted">
            Facturas y comprobantes en PDF, JPG, PNG o WEBP · máx. 16 MB
          </p>
        </>
      )}
      {error && (
        <p className="mt-2 text-sm text-status-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
