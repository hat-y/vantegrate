'use client';

export function BackendInitializingNotice() {
  return (
    <div
      data-testid="arconte-backend-initializing"
      role="status"
      className="rounded-md border border-amber-300 bg-amber-50 p-4 text-amber-900"
    >
      <h3 className="font-semibold">El servidor se está iniciando</h3>
      <p className="text-sm">
        El backend de Arconte aún no está disponible. Vuelve a intentar en unos minutos.
      </p>
    </div>
  );
}
