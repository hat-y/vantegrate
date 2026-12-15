import { redirect } from 'next/navigation';
import { fetchMe } from '@/core/auth/me';
import { ChangePasswordForm } from './ChangePasswordForm';

export default async function ChangePasswordPage() {
  // The (app) layout already refused sessions without /me. This page only serves the forced
  // change (temporary password: every other route answers 403 until it is replaced); a regular
  // visit now lives in «Mi perfil» (user-profile S3).
  const me = await fetchMe();
  const forced = me.kind === 'ok' && me.user.mustChangePassword === true;
  if (!forced) redirect('/account#seguridad');
  const email = me.kind === 'ok' ? me.user.email : undefined;
  return <ChangePasswordForm forced email={email} />;
}
