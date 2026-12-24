import type { ChangeEmailResponse } from '@vantegrate/api-types';
import { detailsDraft } from '@/core/account/details';
import { fetchMe } from '@/core/auth/me';
import { backServerFetch } from '@/core/lib/backServerFetch';
import PageHeader from '@/core/components/ui/PageHeader';
import { SetupSection } from '@/core/setup/components/ui';
import { DetailsForm } from './DetailsForm';
import { ProfilePhoto } from './ProfilePhoto';
import { SessionsBox } from './SessionsBox';
import { SignInRows } from './SignInRows';

/** «Mi perfil» (user-profile S3, setup-vantegrate-look S13, S14): for every signed-in user, outside Setup. */
export default async function AccountPage() {
  const me = await fetchMe();
  if (me.kind === 'error') throw new Error('No se pudo cargar tu sesión.');
  if (me.kind !== 'ok') return null; // the (app) layout already refuses sessions without /me
  const { user } = me;
  const actingAsName = me.actingAs?.userDisplayName ?? null;
  // Read here so a change waiting for confirmation is there from the first paint. The API refuses
  // it inside «Ver como»; a failed read is retried by the browser.
  const pendingEmail = actingAsName
    ? null
    : await backServerFetch<ChangeEmailResponse | null>('/me/email-change').catch(() => undefined);

  return (
    <div data-tone="neutral">
      <div className="mx-auto max-w-5xl space-y-6">
        {/* The common header of the platform, with the blue title the prototype draws. */}
        <div className="[&_h1]:text-primary">
          <PageHeader title="Mi perfil" />
        </div>

        <ProfilePhoto
          name={user.displayName}
          email={user.email}
          photoUrl={user.photoUrl}
          permissionSet={user.permissionSetLabel?.trim() || 'Sin conjunto de permisos'}
          actingAsName={actingAsName}
        />

        <SetupSection layout="split" id="datos-personales" title="Datos personales" hint="Tu nombre y tu foto los ven los demás. El cargo y el teléfono, solo quienes administran la empresa.">
          {actingAsName ? (
            <div className="space-y-1">
              <p className="text-base text-text-main [overflow-wrap:anywhere]">{user.displayName}</p>
              <p className="text-sm text-text-muted">Mientras ves como otra persona, sus datos no se cambian desde acá.</p>
            </div>
          ) : (
            <DetailsForm initial={detailsDraft(user)} />
          )}
        </SetupSection>

        <SetupSection layout="split" id="seguridad" title="Cómo entrás" hint="El correo y la contraseña de tu cuenta.">
          <SignInRows email={user.email} pending={pendingEmail} actingAsName={actingAsName} />
        </SetupSection>

        {actingAsName ? null : (
          <SetupSection
            layout="split"
            box={false}
            id="sesiones"
            title="Dónde está abierta"
            hint="Si no reconocés una, cerrala y cambiá tu contraseña."
          >
            <SessionsBox />
          </SetupSection>
        )}
      </div>
    </div>
  );
}
