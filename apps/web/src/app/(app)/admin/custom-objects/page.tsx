import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import AdminCustomObjectsPanel from '@/custom/components/admin/AdminCustomObjectsPanel';
import { listAdminObjectsService } from '@/custom/lib/customObjectsAdmin';

// ---------------------------------------------------------------------------
// /admin/custom-objects — admin server-component shell.
//
// Auth gate mirrors /admin/users and /setup:
//   1. vantegrate_session cookie present
//   2. JWT decoded successfully
//   3. profile === 'admin'
//
// Data fetch happens server-side via the admin BFF (which itself enforces
// require-admin on the backend). If listing fails, we render a placeholder
// error rather than throwing — admins can retry on next render.
// ---------------------------------------------------------------------------

export default async function AdminCustomObjectsPage() {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;

  if (!sessionToken) {
    redirect('/login');
  }

  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    redirect('/login');
  }

  if (decoded.profile !== 'admin') {
    redirect('/dashboard');
  }

  let objects: Awaited<ReturnType<typeof listAdminObjectsService>> = [];
  let loadError: string | null = null;
  try {
    objects = await listAdminObjectsService();
  } catch (e: unknown) {
    loadError = e instanceof Error ? e.message : 'No se pudieron listar los objetos.';
  }

  return (
    <section className="p-6 space-y-4">
      <header>
        <h1 className="text-2xl font-semibold">Objetos personalizados</h1>
        <p className="text-sm text-text-main/70 max-w-prose">
          Crea campos (incluyendo imagen y enlace como tipos seleccionables),
          desactiva y restaura campos u objetos. La eliminación de registros
          sigue siendo reversible desde la vista de detalle.
        </p>
      </header>

      {loadError ? (
        <div role="alert" className="p-3 rounded border border-red-200 bg-red-50 text-red-800 text-sm">
          No se pudieron listar los objetos: {loadError}
        </div>
      ) : (
        <AdminCustomObjectsPanel objects={objects} />
      )}
    </section>
  );
}
