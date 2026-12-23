import { fetchMe } from '@/core/auth/me';
import PageHeader from '@/core/components/ui/PageHeader';
import { ChangePasswordForm } from './password/ChangePasswordForm';
import { DisplayNameForm } from './DisplayNameForm';
import { ProfilePhoto } from './ProfilePhoto';

const SECTION_CLASS =
  'scroll-mt-24 rounded-xl border border-border-subtle bg-surface p-5 shadow-card';
const SECTION_TITLE_CLASS = 'font-display text-xl font-semibold tracking-tight text-text-main';
const LABEL_CLASS = 'text-xs font-semibold uppercase tracking-wider text-text-muted';

/** «Mi perfil» (user-profile S3): for every signed-in user, outside Setup. */
export default async function AccountPage() {
  const me = await fetchMe();
  if (me.kind === 'error') throw new Error('No se pudo cargar tu sesión.');
  if (me.kind !== 'ok') return null; // the (app) layout already refuses sessions without /me
  const { user } = me;
  const permissionSet = user.permissionSetLabel?.trim() || 'Sin conjunto de permisos';

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="Mi perfil" />

      <ProfilePhoto
        name={user.displayName}
        email={user.email}
        photoUrl={user.photoUrl}
        actingAsName={me.actingAs?.userDisplayName ?? null}
      />

      <section aria-labelledby="datos-personales-title" className={SECTION_CLASS}>
        <h2 id="datos-personales-title" className={SECTION_TITLE_CLASS}>
          Datos personales
        </h2>
        <div className="mt-6 space-y-6">
          <DisplayNameForm initialName={user.displayName} />
          <dl className="space-y-5">
            <div>
              <dt className={LABEL_CLASS}>Email</dt>
              <dd className="mt-1.5 text-sm text-text-main">{user.email}</dd>
              <dd className="mt-1 text-sm text-text-muted">Es con el que iniciás sesión.</dd>
            </div>
            <div>
              <dt className={LABEL_CLASS}>Conjunto de permisos</dt>
              <dd className="mt-1.5 text-sm text-text-main">{permissionSet}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section id="seguridad" aria-labelledby="seguridad-title" className={SECTION_CLASS}>
        <h2 id="seguridad-title" className={`${SECTION_TITLE_CLASS} mb-6`}>
          Seguridad
        </h2>
        <ChangePasswordForm forced={false} email={user.email} embedded />
      </section>
    </div>
  );
}
