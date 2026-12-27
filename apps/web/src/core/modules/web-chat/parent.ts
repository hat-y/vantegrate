/** Whether `origin` is one of the channel's sites. The same rule as its `frame-ancestors`. */
export function isAllowedParent(origin: string, sites: string[], development: boolean): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin || !sites.includes(url.hostname)) return false;
  if (development) return url.protocol === 'https:' || url.protocol === 'http:';
  return url.protocol === 'https:' && url.port === '';
}
