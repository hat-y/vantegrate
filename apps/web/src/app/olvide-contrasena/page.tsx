import { ForgotPasswordForm } from '@/core/auth/passwordLink/ForgotPasswordForm';

export const metadata = { title: 'Recuperá tu contraseña' };

/** Public (no session): see PASSWORD_LINK_PAGES in middleware.ts. */
export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />;
}
