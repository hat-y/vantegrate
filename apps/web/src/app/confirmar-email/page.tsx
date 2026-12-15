import type { Metadata } from 'next';
import { ConfirmEmailChangeForm } from '@/core/auth/emailChange/ConfirmEmailChangeForm';

/**
 * Public (no session): see PASSWORD_LINK_PAGES in middleware.ts. The address carries the
 * email-change token, so the page asks the browser not to send it as a Referer
 * (`<meta name="referrer">`), and is not indexed.
 */
export const metadata: Metadata = {
  title: 'Confirmá tu nuevo email',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function ConfirmEmailChangePage() {
  return <ConfirmEmailChangeForm />;
}
