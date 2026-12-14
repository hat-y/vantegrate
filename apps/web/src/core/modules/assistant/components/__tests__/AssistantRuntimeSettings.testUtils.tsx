import React from 'react';
import { render } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';

/** Renders under the real ToastProvider, as the app layout does. */
export function renderWithToasts(ui: React.ReactElement) {
  return render(<ToastProvider>{ui}</ToastProvider>);
}
