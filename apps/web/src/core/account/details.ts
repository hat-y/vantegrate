import type { PersonDetails, PersonDetailsPatch } from '@vantegrate/api-types';

export const DISPLAY_NAME_MAX = 120;
const JOB_TITLE_MAX = 80;
const PHONE_MAX = 40;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export type DetailErrors = Partial<Record<keyof PersonDetails, string>>;
/** What is typed: every field is text, empty when it is not told. */
export type DetailsDraft = Record<keyof PersonDetails, string>;

export const detailsDraft = (p: { displayName: string; jobTitle?: string; phone?: string }): DetailsDraft => ({
  displayName: p.displayName,
  jobTitle: p.jobTitle ?? '',
  phone: p.phone ?? '',
});

const stored = (d: DetailsDraft) => ({
  displayName: d.displayName.trim(),
  jobTitle: d.jobTitle.trim() || null,
  // What is pasted often brings no-break spaces and tabs.
  phone: d.phone.replace(/\s/g, ' ').trim() || null,
});

/** Only what changed: an old copy of the rest must not undo what somebody else wrote meanwhile. */
export function detailsPatch(from: DetailsDraft, to: DetailsDraft): PersonDetailsPatch {
  const [a, b] = [stored(from), stored(to)];
  return {
    ...(a.displayName === b.displayName ? {} : { displayName: b.displayName }),
    ...(a.jobTitle === b.jobTitle ? {} : { jobTitle: b.jobTitle }),
    ...(a.phone === b.phone ? {} : { phone: b.phone }),
  };
}

export const sameDetails = (a: DetailsDraft, b: DetailsDraft) => Object.keys(detailsPatch(a, b)).length === 0;

/** The same rules as the server (`PATCH …/details`), said per field. */
export function detailErrors(d: DetailsDraft): DetailErrors {
  const { displayName, jobTitle, phone } = stored(d);
  const errors: DetailErrors = {};
  if (displayName === '') errors.displayName = 'Escribí un nombre.';
  else if ([...displayName].length > DISPLAY_NAME_MAX) errors.displayName = `Usá hasta ${DISPLAY_NAME_MAX} caracteres.`;
  else if (CONTROL.test(displayName)) errors.displayName = 'Hay un carácter que no se puede usar.';
  if (jobTitle && [...jobTitle].length > JOB_TITLE_MAX) errors.jobTitle = `Usá hasta ${JOB_TITLE_MAX} caracteres.`;
  else if (jobTitle && CONTROL.test(jobTitle)) errors.jobTitle = 'Hay un carácter que no se puede usar.';
  else if (jobTitle && !/[\p{L}\p{N}]/u.test(jobTitle)) errors.jobTitle = 'Escribí el cargo con letras.';
  if (phone) {
    const digits = phone.replace(/\D/g, '').length;
    if (!/^[\d +\-().\/]+$/.test(phone)) errors.phone = 'Usá solo números, espacios y los signos + - ( ) . /';
    else if (digits < 6 || digits > 20 || phone.length > PHONE_MAX) errors.phone = 'Tiene que tener entre 6 y 20 números.';
  }
  return errors;
}
