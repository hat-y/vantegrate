export type TextPart = { text: string; href?: string };

const ADDRESS = /(https?:\/\/[^\s<>"']+)/g;
/** Punctuation that ends a sentence rather than an address. */
const TRAILING = /[.,;:!?)\]}]+$/;

function safe(address: string): boolean {
  try {
    const url = new URL(address);
    // No credentials: `https://banco.com@otro.com` reads as one site and opens another.
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

/** A message as plain text with its web addresses marked. Only `http` and `https` become links. */
export function linkParts(message: string): TextPart[] {
  const parts: TextPart[] = [];
  let plain = '';
  message.split(ADDRESS).forEach((piece, index) => {
    const address = index % 2 ? piece.replace(TRAILING, '') : '';
    if (address && safe(address)) {
      if (plain) parts.push({ text: plain });
      parts.push({ text: address, href: address });
      plain = piece.slice(address.length);
    } else {
      plain += piece;
    }
  });
  if (plain) parts.push({ text: plain });
  return parts;
}
