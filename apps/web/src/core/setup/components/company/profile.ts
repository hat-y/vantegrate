import type { CompanyProfileDto, UpdateCompanyProfileRequest } from '@vantegrate/api-types';
import { COMPANY_TIMEZONES } from '../../company/client';

export interface FormDraft {
  displayName: string;
  legalName: string;
  taxId: string;
  supportEmail: string;
  website: string;
  timezone: string;
}

export function toDraft(profile: CompanyProfileDto): FormDraft {
  return {
    displayName: profile.displayName,
    legalName: profile.legalName ?? '',
    taxId: profile.taxId ?? '',
    supportEmail: profile.supportEmail ?? '',
    website: profile.website ?? '',
    timezone: profile.timezone,
  };
}

/** The PUT replaces the profile: it always carries every field, empty optional ones left out. */
export function toPayload(draft: FormDraft): UpdateCompanyProfileRequest {
  const opt = (value: string): string | undefined => value.trim() || undefined;
  return {
    displayName: draft.displayName.trim(),
    legalName: opt(draft.legalName),
    taxId: opt(draft.taxId),
    supportEmail: opt(draft.supportEmail),
    website: opt(draft.website),
    timezone: draft.timezone.trim(),
  };
}

/** The known zones, plus the stored one when it is not among them. */
export function timezoneOptions(current: string) {
  return COMPANY_TIMEZONES.some((zone) => zone.value === current)
    ? COMPANY_TIMEZONES
    : [{ value: current, label: current }, ...COMPANY_TIMEZONES];
}

/** The city of a zone, for the row that shows it. */
export function timezoneName(value: string): string {
  const label = COMPANY_TIMEZONES.find((zone) => zone.value === value)?.label ?? value;
  return label.split(/,| \(/)[0];
}

export interface FieldSpec {
  id: keyof FormDraft;
  /** Name of the row. */
  row: string;
  title: string;
  label: string;
  description: string;
  type?: 'email' | 'url';
  maxLength?: number;
  placeholder?: string;
}

export const NAME_FIELD: FieldSpec = {
  id: 'displayName',
  row: 'Nombre visible',
  title: 'Cambiar nombre visible',
  label: 'Nombre visible',
  description: 'Es el nombre que ven las personas de tu equipo al iniciar sesión.',
  maxLength: 80,
  placeholder: 'Ej.: Mi Empresa',
};

export const CONTACT_FIELDS: readonly FieldSpec[] = [
  {
    id: 'legalName',
    row: 'Razón social',
    title: 'Razón social',
    label: 'Razón social (opcional)',
    description: 'El nombre legal de la organización.',
    maxLength: 120,
    placeholder: 'Ej.: Mi Empresa S.A.',
  },
  {
    id: 'taxId',
    row: 'CUIT',
    title: 'CUIT',
    label: 'Identificación fiscal / CUIT (opcional)',
    description: 'El número con el que la organización se identifica ante el fisco.',
    maxLength: 40,
    placeholder: 'Ej.: 30-71234567-8',
  },
  {
    id: 'supportEmail',
    row: 'Correo de soporte',
    title: 'Correo de soporte',
    label: 'Correo de soporte (opcional)',
    description: 'A dónde escribir cuando hace falta ayuda.',
    type: 'email',
    maxLength: 254,
    placeholder: 'soporte@tuempresa.com',
  },
  {
    id: 'website',
    row: 'Sitio web',
    title: 'Sitio web',
    label: 'Sitio web (opcional)',
    description: 'La página de la organización.',
    type: 'url',
    maxLength: 255,
    placeholder: 'https://tuempresa.com',
  },
];

export const TIMEZONE_FIELD: FieldSpec = {
  id: 'timezone',
  row: 'Zona horaria',
  title: 'Cambiar zona horaria',
  label: 'Zona horaria',
  description: 'La zona horaria de referencia de tu organización.',
};
