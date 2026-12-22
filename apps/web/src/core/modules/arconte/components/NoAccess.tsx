/**
 * «Sin acceso»: what a screen shows where a field the person may not read would go. The backend
 * sends such fields empty, and an empty value must not be mistaken for a missing one.
 */

export const NO_ACCESS_LABEL = 'Sin acceso';
const HINT = 'No tenés permiso para ver este campo.';

/** `unknown`: the permissions could not be read, so the value stays hidden without claiming a refusal. */
export default function NoAccess({ unknown = false }: { unknown?: boolean }) {
  if (unknown) {
    return (
      <span className="text-text-muted" title="No se pudieron cargar tus permisos.">
        —
      </span>
    );
  }
  return (
    <span className="italic text-text-muted" title={HINT}>
      {NO_ACCESS_LABEL}
    </span>
  );
}
