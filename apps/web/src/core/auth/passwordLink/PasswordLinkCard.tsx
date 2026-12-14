import React from 'react';

/** Shell of the public password-link pages: the same card as the login. */
export function PasswordLinkCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-screen flex items-center justify-center bg-background text-text-main px-4 py-8">
      <div className="w-full max-w-md p-6 sm:p-8 bg-surface border border-border-subtle shadow-card rounded-2xl">
        <p className="text-center text-xs font-semibold uppercase tracking-wider text-text-muted mb-2">
          Vantegrate OS
        </p>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-text-main text-center mb-6">
          {title}
        </h1>
        {children}
      </div>
    </main>
  );
}

export const FIELD_INPUT_CLASS =
  'w-full px-4 py-3 bg-surface border border-border-subtle rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary text-text-main placeholder:text-text-placeholder transition-all';
export const FIELD_LABEL_CLASS =
  'block text-xs font-semibold text-text-muted uppercase tracking-wider mb-2';
export const SUBMIT_CLASS =
  'w-full py-3 bg-primary hover:bg-primary/90 disabled:bg-surface-alt disabled:text-text-muted disabled:cursor-not-allowed text-white rounded-xl text-sm font-semibold shadow-sm transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';
export const LINK_CLASS =
  'text-sm font-semibold text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded';

export function AlertBox({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="mb-5 p-4 bg-status-danger-soft border border-status-danger/25 text-status-danger text-sm rounded-xl font-medium"
    >
      {children}
    </div>
  );
}
