/**
 * mergeNav.ts — pure, deterministic merge of static built-in NavApps with a
 * dynamic tail derived from GET /api/objects.
 *
 * Framework-agnostic: no React, no DOM, no fetch. Reused by both the client
 * hook (useLauncherNavigation) and the server resolver (customNavigation).
 *
 * REQ-DYN-002: pure, no mutation of inputs, same output for same input.
 * REQ-NEG-002: MUST NOT branch on objectKey value.
 */

import type { NavApp, NavTab } from '@/core/navigation/types';
import { permissionResourceFromApiName } from '@/core/setup/permissions/resourceKey';

// ---------------------------------------------------------------------------
// ObjectLike — subset of ObjectDefinition for the merge function.
// ---------------------------------------------------------------------------

export interface ObjectLike {
  apiName: string;
  pluralLabel?: string;
  label?: string;
  isActive?: boolean;
}

// ---------------------------------------------------------------------------
// Built-in slugs that dynamic entries MUST NOT collide with.
// ---------------------------------------------------------------------------

const BUILT_IN_SLUGS = new Set([
  'chat-console',
  'comparator',
  'customers',
  'products',
  'categories',
  'orders',
]);

/**
 * System object apiNames that must not become dynamic launcher tiles.
 * Customer / Product / Category / Order already have static Sellium tabs —
 * skipping them here prevents mergeNav from duplicating those tiles.
 */
const BUILT_IN_OBJECT_API_NAMES = new Set([
  'Category',
  'Customer',
  'Product',
  'Order',
]);

// ---------------------------------------------------------------------------
// slugify — REQ-DYN-003
// ---------------------------------------------------------------------------

/**
 * Derive a URL-friendly slug from an object's pluralLabel (or apiName as
 * fallback).  NFD-normalises, strips diacritics, collapses non-alphanumeric
 * runs to dashes, trims leading/trailing dashes.
 */
export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-|-$/g, '');
}

// ---------------------------------------------------------------------------
// Tab-ID codec — REQ-DYN-005
// ---------------------------------------------------------------------------

/** Encode an objectKey into a dynamic NavTab ID. */
export function makeDynamicTabId(objectKey: string): string {
  return `tab-dynamic-${objectKey}`;
}

/** Decode an objectKey from a dynamic NavTab ID.  Returns null for built-in IDs. */
export function extractObjectKeyFromTabId(tabId: string): string | null {
  const match = tabId.match(/^tab-dynamic-(.+)$/);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// mergeCustomObjectsIntoNav — REQ-DYN-001, REQ-DYN-002, REQ-DYN-004, REQ-DYN-005
// ---------------------------------------------------------------------------

/**
 * Merge static built-in NavApps with active custom objects from the backend.
 *
 * - Deep-clones staticNav (never mutates inputs).
 * - Appends one NavTab per isActive custom object to SELLIUM_NAV.tabs.
 * - LABEL priority: pluralLabel > label > apiName (REQ-DYN-004).
 * - Collision policy:
 *   1. Built-in static SLUGs win → dynamic entry dropped with console.warn.
 *   2. Dynamic-vs-dynamic collision → smallest -N suffix (REQ-DYN-003).
 * - SORT_ORDER continues from the last built-in tab.
 *
 * @param staticNav  Original NavApp[] from resolveCoreNavigation.
 * @param customObjects  Active custom objects from listObjects().
 * @param now  Reserved for future stable-sort use (v1: unused).
 */
export function mergeCustomObjectsIntoNav(
  staticNav: NavApp[],
  customObjects: ObjectLike[],
  _now: number,
): NavApp[] {
  // Deep-clone — never mutate the caller's arrays/objects.
  const merged: NavApp[] = staticNav.map((app) => ({
    ...app,
    tabs: app.tabs.map((t) => ({ ...t })),
  }));

  const selliumApp = merged.find((a) => a.NAME === 'sellium');
  if (!selliumApp) return merged;

  // Only active objects produce tiles (REQ-DYN-001)
  const active = customObjects.filter((o) => o.isActive !== false);

  // Track used slugs for collision detection.
  const usedSlugs = new Set(
    selliumApp.tabs.map((t) => t.SLUG.toLowerCase()),
  );
  const collisionCounters = new Map<string, number>();
  const warnedBuiltIns = new Set<string>();

  // Start SORT_ORDER after the last built-in tab.
  let nextSort = selliumApp.tabs.reduce((max, t) => Math.max(max, t.SORT_ORDER), 0) + 1;

  for (const obj of active) {
    // Built-in entities: static tabs or lookup-only (Category).
    if (BUILT_IN_OBJECT_API_NAMES.has(obj.apiName)) {
      continue;
    }

    // ---- LABEL (REQ-DYN-004) ----
    const label = (obj.pluralLabel || obj.label || obj.apiName).trim();

    // ---- SLUG (REQ-DYN-003) ----
    let slug = slugify((obj.pluralLabel || '').trim());
    if (!slug) slug = slugify(obj.apiName);

    // ---- Built-in collision ----
    if (BUILT_IN_SLUGS.has(slug)) {
      if (!warnedBuiltIns.has(slug)) {
        console.warn(
          `mergeNav: dynamic object "${obj.apiName}" slug "${slug}" collides with a built-in tab — dropped`,
        );
        warnedBuiltIns.add(slug);
      }
      continue;
    }

    // ---- Dynamic-vs-dynamic collision (case-insensitive) ----
    const key = slug.toLowerCase();
    if (usedSlugs.has(key)) {
      const count = (collisionCounters.get(key) ?? 1) + 1;
      collisionCounters.set(key, count);
      slug = `${slug}-${count}`;
    }
    usedSlugs.add(key);

    // ---- Build the NavTab ----
    const resource = permissionResourceFromApiName(obj.apiName, false);
    const tab: NavTab = {
      ID: makeDynamicTabId(obj.apiName),
      APP_ID: selliumApp.ID,
      LABEL: label,
      COMPONENT_KEY: 'EntityScreen',
      SORT_ORDER: nextSort++,
      SLUG: slug,
      REQUIRED_PERMISSION: `${resource}:read`,
    };

    selliumApp.tabs.push(tab);
  }

  return merged;
}
