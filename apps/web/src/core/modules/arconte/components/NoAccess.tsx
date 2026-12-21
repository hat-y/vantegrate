/**
 * «Sin acceso»: what a screen shows where a field the person may not read would go. The backend
 * sends such fields empty, and an empty value must not be mistaken for a missing one.
 */

export const NO_ACCESS_LABEL = 'Sin acceso';
const HINT = 'No tenés permiso para ver este campo.';

export default function NoAccess() {
  return (
    <span className="italic text-text-muted" title={HINT}>
      {NO_ACCESS_LABEL}
    </span>
  );
}
