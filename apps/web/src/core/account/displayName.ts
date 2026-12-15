/** Same rule as the backend (`PUT .../display-name`): trimmed, 1-120 characters, no control characters. */
export const DISPLAY_NAME_MAX = 120;

export const DISPLAY_NAME_INVALID_MESSAGE = `El nombre no puede estar vacío, tener más de ${DISPLAY_NAME_MAX} caracteres ni caracteres de control.`;

/** The trimmed name when it is acceptable, else `null`. */
export function validDisplayName(raw: string): string | null {
  const name = raw.trim();
  if (name === '' || [...name].length > DISPLAY_NAME_MAX) return null;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return null;
  return name;
}
