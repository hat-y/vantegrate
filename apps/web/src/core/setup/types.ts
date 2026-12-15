/**
 * Setup domain types — canonical shape of the Setup registry.
 *
 * Setup is the Salesforce-style configuration surface (gear icon in the
 * suite bar → /setup). The runtime data lives in `registry.ts` as a
 * static, declarative array in core so adding a new section is a single
 * entry, not a new component.
 *
 * Hierarchy:
 *   - Section: top-level sidebar group (e.g. "Administración", "Agentes")
 *   - Group (optional): nested dropdown under a section (e.g. "User")
 *   - Item: leaf configurable surface (e.g. "Conjuntos de permisos")
 *
 * URLs stay two-level: `/setup/<sectionId>/<itemId>`. Groups are a
 * sidebar/IA concern only — same pattern as Salesforce folders.
 */

export interface SetupItem {
  /** Stable id within the section (e.g. "permission-sets"). */
  ID: string;
  /** Human-readable label, bold in the row. */
  LABEL: string;
  /** One-line description, muted below the label. */
  DESCRIPTION: string;
  /** Optional badge, e.g. "Nuevo" or "Beta". */
  BADGE?: string;
  /**
   * URL of the detail page. Canonical shape:
   * `/setup/<sectionId>/<itemId>`. If omitted, computed from ids.
   */
  HREF?: string;
  /**
   * `resource:action` that `/me` must list for the entry to exist at all (menu, home and page):
   * without it the item is not shown and its URL is a 404. Used for entries gated by a normal grant
   * (Modelos: `tool.vantios-models:execute`, S26).
   */
  REQUIRES_PERMISSION?: string;
  /**
   * Licence key (`modules` of `/me`) the tenant must hold for the entry to exist (menu, home and
   * page), on top of `REQUIRES_PERMISSION`. Used by «Modelo de IA» (VantiOS licence, S13).
   */
  REQUIRES_MODULE?: string;
  /** Extra words Quick Find matches besides label and description (e.g. «invitar»). */
  KEYWORDS?: string;
  /** One-line note under the label in the sidebar. */
  HINT?: string;
  /** «Próximamente» row: shown but not a link and never a Quick Find result. */
  COMING_SOON?: boolean;
}

/** Nested folder under a section (Salesforce-style: Administración → User). */
export interface SetupGroup {
  ID: string;
  LABEL: string;
  items: SetupItem[];
}

export interface SetupSection {
  /** Stable id used in URLs (e.g. "administracion"). */
  ID: string;
  /** Sidebar label. */
  LABEL: string;
  /**
   * Flat items when the section has no nested folders (e.g. Agentes).
   * Prefer `groups` when the section needs a User / Object / … dropdown.
   */
  items: SetupItem[];
  /** Optional nested folders rendered as dropdowns under the section. */
  groups?: SetupGroup[];
}

/** All leaf items in a section (flat items + every group's items). */
export function sectionLeafItems(section: SetupSection): SetupItem[] {
  const fromGroups =
    section.groups?.flatMap((group) => group.items) ?? [];
  return [...section.items, ...fromGroups];
}
