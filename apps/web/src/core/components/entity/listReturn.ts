/** The list of an object as the person left it (page, filters, order), to go back to it. */
const key = (path: string) => `lista:${path}`;

export function rememberList(path: string, search: string): void {
  try {
    window.sessionStorage.setItem(key(path), path + search);
  } catch {
    // Private mode or a full store: the plain list is the way back.
  }
}

export function listAsLeft(path: string): string {
  try {
    return window.sessionStorage.getItem(key(path)) ?? path;
  } catch {
    return path;
  }
}
