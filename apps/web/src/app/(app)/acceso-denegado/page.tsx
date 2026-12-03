import Link from 'next/link';

const APP_LABELS: Record<string, string> = {
  sellium: 'Sellium',
  arconte: 'Arconte',
};

export default async function AccesoDenegadoPage({
  searchParams,
}: {
  searchParams: Promise<{ app?: string }>;
}) {
  const { app } = await searchParams;
  const key = (app ?? '').trim().toLowerCase();
  const label = APP_LABELS[key] ?? 'esta aplicación';

  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-border-subtle bg-surface px-8 py-12 text-center shadow-sm">
      <h1 className="font-display text-2xl font-bold text-text-main">
        No tenés acceso
      </h1>
      <p className="mt-2 text-sm text-text-muted">
        Tu perfil no puede abrir {label}. Si necesitás entrar, pedile a un
        administrador que active la App en Profiles.
      </p>
      <Link
        href="/dashboard"
        className="mt-6 inline-flex rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
      >
        Volver al dashboard
      </Link>
    </div>
  );
}
