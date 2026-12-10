import type { NavApp, NavTab } from './types';

// ---------------------------------------------------------------------------
// Public input types
// ---------------------------------------------------------------------------

export interface CreateNavTabInput {
  /** Stable key for this tab (used to generate NavTab.ID). */
  id: string;
  /** Human-readable label (e.g. 'Chat Console'). */
  label: string;
  /** URL-friendly slug, unique within the parent NavApp. */
  slug: string;
  /** COMPONENT_KEY that the registry resolves to a page component. */
  componentKey: string;
  /**
   * Effective permission required to show/open this tab
   * (e.g. `tool.chat-console-read:execute`). Optional — omit for unrestricted tabs.
   */
  requiredPermission?: string;
}

export interface CreateNavAppInput {
  /** Stable key for this NavApp (used to generate NavApp.ID). */
  id: string;
  /** Human-readable label (e.g. 'Sellium'). */
  label: string;
  /** Icon identifier resolved by AppIcon's registered-icons map. */
  icon: string;
  /** Ordered list of tabs. SORT_ORDER is derived from array position. */
  tabs: CreateNavTabInput[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function validateNonEmpty(value: string, label: string): void {
  if (!value || value.trim().length === 0) {
    throw new Error(`${label} must be non-empty`);
  }
}

function buildNavTab(
  appId: string,
  appName: string,
  input: CreateNavTabInput,
  sortOrder: number,
): NavTab {
  validateNonEmpty(input.id, 'tab id');
  validateNonEmpty(input.slug, 'tab slug');

  return {
    ID: `tab-${appName}-${input.id}`,
    APP_ID: appId,
    LABEL: input.label,
    COMPONENT_KEY: input.componentKey,
    SORT_ORDER: sortOrder,
    SLUG: input.slug,
    ...(input.requiredPermission
      ? { REQUIRED_PERMISSION: input.requiredPermission }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Public factory
// ---------------------------------------------------------------------------

/**
 * Create a NavApp from a declarative input.
 *
 * The factory validates the input and returns a fully-formed NavApp with
 * auto-generated IDs and sort orders. Tab SORT_ORDER values are derived
 * from the input array position (1-based).
 *
 * @throws {Error} if id or any tab id/slug is empty, or if duplicate slugs
 *   exist (case-insensitive).
 */
export function createNavApp(input: CreateNavAppInput): NavApp {
  validateNonEmpty(input.id, 'id');

  const appId = `app-${input.id}`;
  const seenSlugs = new Set<string>();

  const tabs: NavTab[] = input.tabs.map((t, i) => {
    // Duplicate slug check (case-insensitive)
    const slugKey = t.slug.toLowerCase();
    if (seenSlugs.has(slugKey)) {
      throw new Error(`Duplicate slug "${t.slug}" in NavApp "${input.id}"`);
    }
    seenSlugs.add(slugKey);

    return buildNavTab(appId, input.id, t, i + 1);
  });

  return {
    ID: appId,
    NAME: input.id,
    LABEL: input.label,
    ICON: input.icon,
    SORT_ORDER: 0, // NavApp ordering controlled by array position in aggregator
    tabs,
  };
}
