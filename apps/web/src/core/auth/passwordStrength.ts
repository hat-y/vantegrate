/**
 * Password strength estimator (user-onboarding S6, S7). A line-by-line port of
 * `backend/crates/vantegrate-core-auth/src/password_strength.rs`: the backend is the authority and
 * this copy only drives the bar and the Spanish hints. Both are pinned to the same vectors
 * (`backend/tests/fixtures/password_strength_vectors.json`), so every vector gets the same level
 * and the same hint codes here and there.
 *
 * Scores are integers in 1/100 bit (no float rounding to disagree about). Every character is
 * accepted: whatever is not an ASCII letter or digit (spaces, accents, emoji) counts as a symbol.
 */
import { COMMON_PASSWORDS } from './commonPasswords';

export const MIN_PASSWORD_LENGTH = 8;
/** Lowest level that may be saved: «Media». */
export const MIN_PASSWORD_LEVEL = 2;
export const LEVEL_NAMES = ['Muy débil', 'Débil', 'Media', 'Fuerte', 'Muy fuerte'] as const;

export type StrengthLevel = 0 | 1 | 2 | 3 | 4;
export type HintCode =
  | 'avoid_common'
  | 'avoid_personal'
  | 'avoid_sequence'
  | 'avoid_repeat'
  | 'avoid_year'
  | 'add_length'
  | 'add_words'
  | 'add_mixcase'
  | 'add_digit'
  | 'add_symbol';

export interface PasswordContext {
  /** The person's email: its local part is penalised. */
  email?: string;
  /** The client's slug (or name): penalised. The backend only knows the slug. */
  tenant?: string;
}

export interface PasswordStrength {
  level: StrengthLevel;
  /** Length in Unicode scalar values. */
  length: number;
  hints: HintCode[];
}

/** log2(pool) * 100 per class combination: bit 0 lowercase, 1 uppercase, 2 digit, 3 symbol. */
const POOL_BITS_X100 = [0, 470, 470, 570, 332, 517, 517, 595, 504, 588, 588, 641, 543, 611, 611, 657];
const ROWS = ['qwertyuiop', 'asdfghjklñ', 'zxcvbnm', '1234567890', 'qazwsx'];
const SEPARATORS = new Set([' ', '\t', '\n', '\r', '\u00a0', '-', '_', '.', ',', ';']);
const NAME_EXTRA = new Set(Array.from('ñáéíóú'));
const COMMON_WORDS: string[][] = COMMON_PASSWORDS.map((w) => Array.from(w));
const LEET: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i',
};

const isAsciiLower = (c: string) => c >= 'a' && c <= 'z' && c.length === 1;
const isAsciiUpper = (c: string) => c >= 'A' && c <= 'Z' && c.length === 1;
const isAsciiDigit = (c: string) => c >= '0' && c <= '9' && c.length === 1;

function lowerChar(c: string): string {
  if (c.length === 1 && c.charCodeAt(0) < 128) return c.toLowerCase();
  const l = c.toLowerCase();
  return Array.from(l).length === 1 ? l : c;
}

function findAll(hay: string[], needle: string[]): number[] {
  const n = needle.length;
  const out: number[] = [];
  if (n === 0 || hay.length < n) return out;
  for (let i = 0; i + n <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < n; j++) {
      if (hay[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(i);
  }
  return out;
}

const isNameChar = (c: string) => isAsciiLower(c) || isAsciiDigit(c) || NAME_EXTRA.has(c);

/** Name pieces (3+ characters) of the client and of the email's local part, plus each whole name. */
function personalTokens(ctx: PasswordContext): string[][] {
  const local = (ctx.email ?? '').split('@')[0];
  const out: string[][] = [];
  const seen = new Set<string>();
  for (const source of [ctx.tenant ?? '', local]) {
    const lc = Array.from(source).map(lowerChar);
    const pieces: string[][] = [];
    let cur: string[] = [];
    for (const c of lc) {
      if (isNameChar(c)) cur.push(c);
      else {
        pieces.push(cur);
        cur = [];
      }
    }
    pieces.push(cur);
    pieces.push(lc);
    for (const p of pieces) {
      const key = p.join('');
      if (p.length >= 3 && !seen.has(key)) {
        seen.add(key);
        out.push(p);
      }
    }
  }
  return out;
}

export function estimatePasswordStrength(password: string, ctx: PasswordContext = {}): PasswordStrength {
  const chars = Array.from(password);
  const n = chars.length;
  if (n === 0) return { level: 0, length: 0, hints: ['add_length'] };
  const lc = chars.map(lowerChar);
  const plain = lc.map((c) => LEET[c] ?? c);
  const covered = new Array<boolean>(n).fill(false);
  let personal = false;
  let common = false;
  let sequence = false;
  let repeat = false;
  let year = false;
  const mark = (i: number, len: number) => {
    for (let k = i; k < Math.min(i + len, n); k++) covered[k] = true;
  };

  for (const tk of personalTokens(ctx)) {
    for (const i of findAll(lc, tk)) {
      mark(i, tk.length);
      personal = true;
    }
  }
  for (const w of COMMON_WORDS) {
    if (w.length < 5) continue;
    for (const hay of [lc, plain]) {
      for (const i of findAll(hay, w)) {
        mark(i, w.length);
        common = true;
      }
    }
  }
  // Consecutive runs (abc, 123, cba) of 3+ characters.
  const code = (i: number) => lc[i].codePointAt(0) as number;
  let i = 0;
  while (i + 2 < n) {
    const d = code(i + 1) - code(i);
    let j = i + 1;
    if (d === 1 || d === -1) {
      while (j < n && code(j) - code(j - 1) === d) j++;
      if (j - i >= 3) {
        mark(i, j - i);
        sequence = true;
        i = j;
        continue;
      }
    }
    i++;
  }
  for (const rowText of ROWS) {
    const row = Array.from(rowText);
    for (let s = 0; s + 3 <= row.length; s++) {
      const fwd = row.slice(s, s + 3);
      const back = [...fwd].reverse();
      for (const pat of [fwd, back]) {
        for (const x of findAll(lc, pat)) {
          mark(x, 3);
          sequence = true;
        }
      }
    }
  }
  // Repeats (aaa).
  i = 0;
  while (i < n) {
    let j = i;
    while (j < n && lc[j] === lc[i]) j++;
    if (j - i >= 3) {
      mark(i, j - i);
      repeat = true;
    }
    i = j;
  }
  // Years 1900-2099.
  for (let k = 0; k + 4 <= n; k++) {
    const w = lc.slice(k, k + 4);
    if (w.every(isAsciiDigit) && ((w[0] === '1' && w[1] === '9') || (w[0] === '2' && w[1] === '0'))) {
      mark(k, 4);
      year = true;
    }
  }

  let low = false;
  let up = false;
  let dig = false;
  let sym = false;
  for (const c of chars) {
    if (isAsciiLower(c)) low = true;
    else if (isAsciiUpper(c)) up = true;
    else if (isAsciiDigit(c)) dig = true;
    else sym = true;
  }
  const mask = (low ? 1 : 0) | (up ? 2 : 0) | (dig ? 4 : 0) | (sym ? 8 : 0);
  const per = POOL_BITS_X100[mask];
  const free = covered.filter((c) => !c).length;
  // Maximal covered runs: each one is a single pattern the guesser has to pick (~4 bits).
  let runs = 0;
  for (let k = 0; k < n; k++) if (covered[k] && (k === 0 || !covered[k - 1])) runs++;
  let bits = Math.floor((free * per * 13) / 20) + runs * 400;
  let words = 0;
  let cur = 0;
  for (const c of chars) {
    if (SEPARATORS.has(c)) {
      if (cur >= 3) words++;
      cur = 0;
    } else cur++;
  }
  if (cur >= 3) words++;
  if (words >= 2) bits += Math.min(words - 1, 4) * 400;
  if (new Set(lc).size * 2 < n) bits = Math.floor((bits * 7) / 10);
  // The whole password is a common one, or one with a tail of digits or symbols.
  const trimTail = (s: string[]) => {
    let end = 0;
    for (let k = s.length - 1; k >= 0; k--) {
      if (isAsciiLower(s[k])) {
        end = k + 1;
        break;
      }
    }
    return s.slice(0, end).join('');
  };
  const bases = [lc.join(''), trimTail(lc), plain.join(''), trimTail(plain)];
  const wholeCommon = COMMON_PASSWORDS.some((w) =>
    bases.some((b, k) => (k % 2 === 0 || Array.from(b).length >= 4) && b === w),
  );
  if (wholeCommon) {
    bits = Math.min(bits, 1000);
    common = true;
  }
  let level: StrengthLevel = bits < 2600 ? 0 : bits < 3400 ? 1 : bits < 4400 ? 2 : bits < 5600 ? 3 : 4;
  if (n < MIN_PASSWORD_LENGTH) level = 0;

  const hints: HintCode[] = [];
  if (common) hints.push('avoid_common');
  if (personal) hints.push('avoid_personal');
  if (sequence) hints.push('avoid_sequence');
  if (repeat) hints.push('avoid_repeat');
  if (year) hints.push('avoid_year');
  if (n < MIN_PASSWORD_LENGTH || level < 3) {
    hints.push('add_length');
    if (words < 2) hints.push('add_words');
    if (!(up && low)) hints.push('add_mixcase');
    if (!dig) hints.push('add_digit');
    if (!sym) hints.push('add_symbol');
  }
  return { level, length: n, hints };
}

/** The one rule for a NEW password: 8 characters and level «Media» or better. */
export function isPasswordAcceptable(s: PasswordStrength): boolean {
  return s.length >= MIN_PASSWORD_LENGTH && s.level >= MIN_PASSWORD_LEVEL;
}

export const DEFAULT_PASSWORD_HINT =
  'Mínimo 8 caracteres. Sirven todos: letras, números, símbolos, espacios y acentos.';

const PROBLEM_TEXT: Record<string, (client: string) => string> = {
  avoid_common: () => 'es muy común',
  avoid_personal: (client) => `usa el nombre de ${client} o tu correo`,
  avoid_sequence: () => 'tiene secuencias fáciles (abc, 123, qwerty)',
  avoid_repeat: () => 'repite caracteres',
  avoid_year: () => 'lleva un año',
};
const ADD_TEXT: Record<string, string> = {
  add_length: 'sumá largo (una frase de varias palabras funciona muy bien)',
  add_words: 'usá varias palabras',
  add_mixcase: 'mezclá mayúsculas y minúsculas',
  add_digit: 'agregá números',
  add_symbol: 'agregá símbolos o espacios',
};

/** The Spanish line under the bar for the strength of the current text. */
export function strengthAdvice(s: PasswordStrength, clientName = 'tu empresa'): string {
  if (s.length === 0) return DEFAULT_PASSWORD_HINT;
  if (s.length < MIN_PASSWORD_LENGTH) {
    return `Faltan ${MIN_PASSWORD_LENGTH - s.length} caracteres para llegar al mínimo de ${MIN_PASSWORD_LENGTH}.`;
  }
  if (s.level >= MIN_PASSWORD_LEVEL) {
    return s.level >= 3
      ? 'Muy bien: es una contraseña difícil de adivinar.'
      : 'Alcanza para guardar. Sumale largo o una palabra más y queda más fuerte.';
  }
  const problems = s.hints.filter((h) => h in PROBLEM_TEXT).map((h) => PROBLEM_TEXT[h](clientName));
  const adds = s.hints
    .filter((h) => h in ADD_TEXT)
    .slice(0, 3)
    .map((h) => ADD_TEXT[h]);
  let text = 'Para guardar necesitás nivel Media. ';
  if (problems.length) text += `Ahora ${problems.join(', ')}. `;
  const joined = adds.join(', ');
  return text + joined.charAt(0).toUpperCase() + joined.slice(1) + '.';
}

/**
 * Reads the strength the backend reports on a 400 `PASSWORD_TOO_WEAK` problem
 * (`errors: [{detail: 'level:1'}, {detail: 'hint:add_length'}, …]`).
 */
export function weaknessFromErrors(
  errors: readonly { detail?: unknown }[] | undefined,
): { level: number; hints: string[] } | null {
  if (!errors) return null;
  const details = errors.map((e) => (typeof e.detail === 'string' ? e.detail : ''));
  const level = details.find((d) => d.startsWith('level:'));
  if (level === undefined) return null;
  return {
    level: Number(level.slice('level:'.length)),
    hints: details.filter((d) => d.startsWith('hint:')).map((d) => d.slice('hint:'.length)),
  };
}
