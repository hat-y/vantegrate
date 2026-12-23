/** The Setup pages entered in this browser («Entraste hace poco»). Cleared with the workspace tabs. */

const STORAGE_KEY = 'setup-recent-pages';
const MAX = 8;

export interface SetupVisit {
  href: string;
  /** Epoch ms. */
  at: number;
}

export function readSetupVisits(): SetupVisit[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((v): v is SetupVisit => typeof v?.href === 'string' && typeof v?.at === 'number')
      : [];
  } catch {
    return [];
  }
}

export function recordSetupVisit(href: string, at: number = Date.now()): void {
  const visits = [{ href, at }, ...readSetupVisits().filter((v) => v.href !== href)].slice(0, MAX);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(visits));
  } catch {
    /* private mode or full storage: the visit just is not remembered */
  }
}

export function clearSetupVisits(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing to clear */
  }
}
