'use client';

export interface ErrorToastProps {
  message: string;
  onDismiss: () => void;
}

export function ErrorToast({ message, onDismiss }: ErrorToastProps) {
  return (
    <div
      data-testid="arconte-error-toast"
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900"
    >
      <p className="flex-1 text-sm">{message}</p>
      <button
        onClick={onDismiss}
        className="text-red-500 hover:text-red-700 text-lg leading-none font-bold"
        aria-label="Cerrar"
      >
        ×
      </button>
    </div>
  );
}
