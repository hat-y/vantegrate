/**
 * TabPlaceholder — empty-state card shown for tabs/pages whose real content
 * is not yet implemented.
 *
 * Renders a minimal, user-facing message. The optional appName/tabKey/
 * componentKey props are accepted for backward compatibility with existing
 * callers but are intentionally not rendered — end users do not need to see
 * the app/tab identifiers.
 */
interface TabPlaceholderProps {
  appName?: string;
  tabKey?: string;
  componentKey?: string;
}

export default function TabPlaceholder({
  appName,
  tabKey,
  componentKey,
}: TabPlaceholderProps) {
  void appName;
  void tabKey;
  void componentKey;
  return (
    <div className="p-12 text-center bg-surface border border-border-subtle rounded-2xl shadow-sm max-w-lg mx-auto">
      <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-primary-soft text-primary mb-4">
        <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z" />
        </svg>
      </div>
      <h2 className="text-2xl font-bold text-text-main mb-2">Página en construcción</h2>
      <p className="text-sm text-text-muted leading-relaxed">
        Esta sección está reservada pero su contenido todavía no se implementó.
      </p>
    </div>
  );
}
