'use client';

// AssistantGuardrailsBanner — server-appended invariant banner. Surfaces the
// "guardrails cannot be edited here" rule through role="note" so screen
// readers announce it once on load.

export default function AssistantGuardrailsBanner(): React.ReactElement {
  return (
    <aside
      role="note"
      className="bg-status-warning/10 border border-status-warning/40 rounded-xl p-4 text-sm text-status-warning"
    >
      <p className="font-semibold">Guardrails del sistema</p>
      <p className="mt-1">
        Las reglas de seguridad (guardrails) no se pueden editar desde esta pantalla:
        las agrega y mantiene el backend automáticamente para garantizar el cumplimiento.
      </p>
    </aside>
  );
}
