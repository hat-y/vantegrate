import { fetchMe } from '@/core/auth/me';
import { ChangePasswordForm } from './ChangePasswordForm';
import { DisplayNameForm } from './DisplayNameForm';

export default async function ChangePasswordPage() {
  // The (app) layout already refused sessions without /me; here it only tells whether the
  // change is forced (temporary password) to show the right explanation.
  const me = await fetchMe();
  const forced = me.kind === 'ok' && me.user.mustChangePassword === true;
  const email = me.kind === 'ok' ? me.user.email : undefined;
  const name = me.kind === 'ok' ? me.user.displayName : null;
  return (
    <div className="space-y-6">
      {/* A temporary password is replaced first: every other route answers 403 until then. */}
      {name !== null && !forced ? <DisplayNameForm initialName={name} /> : null}
      <ChangePasswordForm forced={forced} email={email} />
    </div>
  );
}
