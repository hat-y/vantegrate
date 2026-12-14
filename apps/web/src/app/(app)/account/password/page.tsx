import { fetchMe } from '@/core/auth/me';
import { ChangePasswordForm } from './ChangePasswordForm';

export default async function ChangePasswordPage() {
  // The (app) layout already refused sessions without /me; here it only tells whether the
  // change is forced (temporary password) to show the right explanation.
  const me = await fetchMe();
  const forced = me.kind === 'ok' && me.user.mustChangePassword === true;
  const email = me.kind === 'ok' ? me.user.email : undefined;
  return <ChangePasswordForm forced={forced} email={email} />;
}
