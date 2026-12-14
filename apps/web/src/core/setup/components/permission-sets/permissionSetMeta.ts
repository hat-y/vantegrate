/** Pure helpers of the permission-set list and its clone / delete flows. */

export type SetupApp = 'Sellium' | 'Arconte' | 'VantiOS';
export const SETUP_APPS: readonly SetupApp[] = ['Sellium', 'Arconte', 'VantiOS'];

/** Backend rule for a permission-set API name (`permission_sets.rs`): `^[a-z][a-z0-9_-]{0,62}$`. */
export const API_NAME_RULE = /^[a-z][a-z0-9_-]{0,62}$/;
export const API_NAME_MESSAGE =
  'Usá minúsculas, números, _ o -; empezá con una letra y no pases de 63 caracteres.';

/** The API name that «Nombre» suggests: accents out, separators as `_`, at most 63 characters. */
export function slugifyApiName(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 63)
    .replace(/_+$/, '');
}

/**
 * Apps a set reaches, read from its real grants: `tab.<app>.…` for a tab, `tool.<app>…` for an
 * action. The chat console tool belongs to Sellium.
 */
export function appsOfGrants(grants: readonly string[]): SetupApp[] {
  const found = new Set<SetupApp>();
  for (const g of grants) {
    const tab = /^tab\.([a-z0-9_-]+)\./.exec(g);
    const tool = /^tool\.([a-z0-9_-]+)/.exec(g);
    const head = (tab?.[1] ?? tool?.[1] ?? '').toLowerCase();
    if (head.startsWith('sellium') || head.startsWith('chat-console')) found.add('Sellium');
    else if (head.startsWith('arconte')) found.add('Arconte');
    else if (head.startsWith('vantios')) found.add('VantiOS');
  }
  return SETUP_APPS.filter((a) => found.has(a));
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
