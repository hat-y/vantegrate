const RETIRED_AGENTES_STUBS = new Set(['modelos', 'plantillas', 'herramientas']);

/**
 * Old Setup URLs that no longer have a page of their own: the section landings
 * (the sidebar is grouped by task now) and the retired Agentes placeholders.
 * Returns where to send the visitor, or `null` when the URL is still live.
 */
export function legacySetupRedirect(section: string, item?: string): string | null {
  const sectionId = section.toLowerCase();
  if (item === undefined) return '/setup';
  if (sectionId === 'agentes' && RETIRED_AGENTES_STUBS.has(item.toLowerCase())) return '/setup';
  // The Arconte «Preguntas» toggle was reserved and had no effect; it left the Setup.
  if (sectionId === 'arconte' && item.toLowerCase() === 'preguntas') return '/setup/arconte/canales';
  // The read-only permission catalogue left the Setup; the sets list is where permissions live now.
  if (sectionId === 'administracion' && item.toLowerCase() === 'permission-catalog') {
    return '/setup/administracion/permission-sets';
  }
  // Modelos was a page of its own; it is a section of Consumo y topes now (S7).
  if (sectionId === 'administracion' && item.toLowerCase() === 'vantios-modelos') {
    return '/setup/administracion/vantios-consumo#modelos';
  }
  return null;
}
