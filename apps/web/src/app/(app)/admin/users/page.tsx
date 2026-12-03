import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';

export default async function AdminUsersPage() {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;

  if (!sessionToken) {
    redirect('/login');
  }

  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    redirect('/login');
  }

  // Double check admin role on server side
  if (decoded.profile !== 'admin') {
    redirect('/dashboard');
  }

  // Inline stub. Kept inside the Server Component so no client bundle
  // is produced and no fetch is attempted. Replace with the BFF-backed
  // client component in the follow-up `admin-users-rewire-to-backend`
  // change once the backend contract is confirmed.
  return (
    <section className="p-6">
      <h1 className="text-2xl font-semibold">Gestión de usuarios</h1>
      <p className="mt-3 max-w-prose">
        La administración de usuarios ahora vive en el panel del
        backend. El endpoint local <code>/api/users</code> se retiró en
        <code>remove-oracle-stub</code>. El rewire al backend está
        programado como follow-up (
        <code>admin-users-rewire-to-backend</code>).
      </p>
    </section>
  );
}
