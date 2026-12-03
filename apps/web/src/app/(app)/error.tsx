'use client';

import { useEffect } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('AppError caught:', error);
  }, [error]);

  return (
    <div className="flex flex-col items-center justify-center min-h-[400px] w-full p-8 text-center animate-fade-in">
      <div className="w-16 h-16 bg-red-50 text-red-500 rounded-full flex items-center justify-center mb-6 shadow-sm border border-red-100">
        <AlertCircle className="w-8 h-8" />
      </div>
      <h2 className="text-xl font-bold text-text-main mb-2">Algo salió mal</h2>
      <p className="text-sm text-text-muted max-w-md mb-8">
        Ha ocurrido un error inesperado al procesar tu solicitud. Por favor, inténtalo de nuevo en unos instantes.
      </p>
      
      <button
        onClick={() => reset()}
        className="inline-flex items-center gap-2 bg-primary text-white font-semibold px-5 py-2.5 rounded-lg hover:bg-primary-dark transition-colors shadow-sm focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
      >
        <RefreshCw className="w-4 h-4" />
        Reintentar
      </button>
    </div>
  );
}
