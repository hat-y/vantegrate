'use client';

// AssistantGuardrailsBanner — the server appends the security rules; they cannot
// be edited here.

export default function AssistantGuardrailsBanner(): React.ReactElement {
  return (
    <p role="note" className="max-w-[56ch] text-sm text-text-muted">
      Las reglas de seguridad no se pueden editar desde esta pantalla: se agregan solas a cada
      respuesta.
    </p>
  );
}
