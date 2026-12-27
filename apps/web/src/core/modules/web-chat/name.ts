/** The API's rules for a visitor's name (`plain_name` in `chat_web.rs`), said before sending. */
const MARKUP = /[<>]/;
/** Characters that reorder, break or hide in the text around them. */
const HIDDEN = /[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u;
const VISIBLE = /[^\s\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Why `name` is not taken, or `null` when it is. */
export function nameProblemOf(name: string): string | null {
  if (MARKUP.test(name)) return 'Escribí tu nombre sin símbolos como < o >.';
  if (HIDDEN.test(name) || !VISIBLE.test(name)) {
    return 'Escribí tu nombre con letras que se vean, sin caracteres ocultos.';
  }
  return null;
}
