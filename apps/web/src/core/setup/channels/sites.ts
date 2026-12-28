/** The hosts of a web chat: what a person pastes, what the server keeps and what the screen shows. */

export const MAX_SITES = 20;

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * The bare host of a pasted address, as the server takes it (lower case, international names in
 * punycode); `null` when it is not a site.
 */
export function parseSite(value: string): string | null {
  const text = value.trim();
  if (!text || /\s/.test(text)) return null;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/\.$/, '');
  const labels = host.split('.');
  const top = labels[labels.length - 1]!;
  const named = top.startsWith('xn--') || /^[a-z]+$/.test(top);
  return host.length <= 253 && labels.length > 1 && labels.every((l) => LABEL.test(l)) && named && top !== 'localhost'
    ? host
    : null;
}

/** RFC 3492 decoding of one `xn--` label; the label as it is when it is not valid punycode. */
function readableLabel(label: string): string {
  if (!label.startsWith('xn--')) return label;
  const input = label.slice(4);
  const dash = input.lastIndexOf('-');
  const out = Array.from(dash > 0 ? input.slice(0, dash) : '', (c) => c.charCodeAt(0));
  let code = 128;
  let index = 0;
  let bias = 72;
  for (let at = dash > 0 ? dash + 1 : 0; at < input.length; ) {
    const before = index;
    for (let weight = 1, k = 36; ; k += 36) {
      const c = input.charCodeAt(at++);
      const digit = c >= 48 && c <= 57 ? c - 22 : c >= 97 && c <= 122 ? c - 97 : 36;
      if (digit >= 36) return label;
      index += digit * weight;
      const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < t) break;
      weight *= 36 - t;
    }
    const length = out.length + 1;
    let delta = Math.floor((index - before) / (before === 0 ? 700 : 2));
    delta += Math.floor(delta / length);
    let k = 0;
    for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
    bias = k + Math.floor((36 * delta) / (delta + 38));
    code += Math.floor(index / length);
    if (code > 0x10ffff) return label;
    index %= length;
    out.splice(index++, 0, code);
  }
  return String.fromCodePoint(...out);
}

/** A stored host as a person writes it. */
export const readableSite = (host: string) => host.split('.').map(readableLabel).join('.');
