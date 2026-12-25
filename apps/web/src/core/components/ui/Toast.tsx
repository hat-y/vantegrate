'use client';

import React, { createContext, useContext, useState, useCallback } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  type?: ToastType;
  /** Optional button (e.g. «Reintentar»). An error toast with an action stays until dismissed or acted on. */
  action?: { label: string; onClick: () => void };
  /** Optional link; a toast with one stays until dismissed or followed. */
  link?: { label: string; href: string };
}

interface ToastContextValue {
  toast: (message: Omit<ToastMessage, 'id'>) => void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const toast = useCallback((message: Omit<ToastMessage, 'id'>) => {
    const id = Math.random().toString(36).substring(2, 9);
    setToasts((prev) => [...prev, { ...message, id }]);

    if (message.link || (message.type === 'error' && message.action)) return;
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const anyError = toasts.some((t) => t.type === 'error');
  const containerRole = anyError ? 'alert' : 'region';
  const containerLive = anyError ? 'assertive' : 'polite';

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        role={containerRole}
        aria-live={containerLive}
        aria-atomic="true"
        className="fixed top-32 right-4 z-[9999] flex flex-col gap-2 pointer-events-none"
      >
        <style>{`
          @keyframes toastSlideIn {
            from { opacity: 0; transform: translateY(-12px) scale(0.95); }
            to { opacity: 1; transform: translateY(0) scale(1); }
          }
          .animate-toast-in {
            animation: toastSlideIn 0.2s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          }
        `}</style>
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-start justify-between p-4 rounded-xl shadow-xl border min-w-[300px] max-w-[400px] animate-toast-in ${
              t.type === 'error'
                ? 'bg-red-50 border-red-100 text-red-900'
                : t.type === 'success'
                ? 'bg-emerald-50 border-emerald-100 text-emerald-900'
                : 'bg-white border-surface-alt text-text-main shadow-sm'
            }`}
          >
            <div className="min-w-0 pr-2 [overflow-wrap:anywhere]">
              <p className="font-medium text-sm">{t.title}</p>
              {t.description && <p className="text-sm opacity-80 mt-0.5">{t.description}</p>}
              {t.link && (
                <Link
                  href={t.link.href}
                  onClick={() => setToasts((prev) => prev.filter((toast) => toast.id !== t.id))}
                  className="mt-2 inline-block rounded-md border border-current px-2 py-1 text-sm font-semibold hover:bg-black/5"
                >
                  {t.link.label}
                </Link>
              )}
              {t.action && (
                <button
                  type="button"
                  onClick={() => {
                    t.action?.onClick();
                    setToasts((prev) => prev.filter((toast) => toast.id !== t.id));
                  }}
                  className="mt-2 rounded-md border border-current px-2 py-1 text-sm font-semibold hover:bg-black/5"
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label="Cerrar aviso"
              onClick={() => setToasts((prev) => prev.filter((toast) => toast.id !== t.id))}
              className="text-current opacity-50 hover:opacity-100 transition-opacity p-1 -mr-2 -mt-1 rounded hover:bg-black/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
}
