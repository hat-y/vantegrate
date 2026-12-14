import type { Metadata } from 'next';
import { ResetPasswordForm } from '@/core/auth/passwordLink/ResetPasswordForm';

/**
 * Public (no session): see PASSWORD_LINK_PAGES in middleware.ts. The address carries the link
 * token, so the page asks the browser not to send it as a Referer (`<meta name="referrer">`),
 * and is not indexed.
 */
export const metadata: Metadata = {
  title: 'Creá tu contraseña',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
  return <ResetPasswordForm />;
}
