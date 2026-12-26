import type {
  ArconteDocumentLine,
  LabCaseActionDto,
  LabCaseCandidatesDto,
  LabCaseDetailDto,
  LabCaseFromDocumentsResponse,
  LabCaseGroup,
  LabCaseListDto,
  LabCaseReading,
  LabReadResponse,
  LabReadingDto,
} from '@vantegrate/api-types';
import { AdminApiError, parseError } from '@/core/modules/vantios/setup/adminClient';
import { userMessage } from '@/core/lib/errors/userError';
import { base64Of } from './document';

const CASES = '/api/setup/lab/cases';
export const CASES_KEY = ['setup', 'lab', 'cases'] as const;

async function call<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

/** `value` is always sent: `null` says the paper does not say it, and a missing member is refused. */
export type CaseValue = { field: string; value: string | null };

export const fileUrl = (id: string) => `${CASES}/${encodeURIComponent(id)}/file`;

export const cases = {
  list: (deleted: boolean) => call<LabCaseListDto>(deleted ? `${CASES}?deleted=true` : CASES),
  get: (id: string) => call<LabCaseDetailDto>(`${CASES}/${encodeURIComponent(id)}`),
  create: (body: {
    base64: string;
    fileName: string;
    severe: boolean;
    fields: CaseValue[];
    lines: ArconteDocumentLine[];
    reading?: LabCaseReading;
  }) => call<LabCaseDetailDto>(CASES, 'POST', body),
  patch: (
    id: string,
    body: { revision: number; fields?: CaseValue[]; lines?: ArconteDocumentLine[]; severe?: boolean },
  ) => call<LabCaseDetailDto>(`${CASES}/${encodeURIComponent(id)}`, 'PATCH', body),
  group: (ids: string[], group: LabCaseGroup) => call<LabCaseActionDto>(`${CASES}/group`, 'POST', { ids, group }),
  remove: (ids: string[]) => call<LabCaseActionDto>(`${CASES}/delete`, 'POST', { ids }),
  restore: (ids: string[]) => call<LabCaseActionDto>(`${CASES}/restore`, 'POST', { ids }),
  documents: (q: string) => call<LabCaseCandidatesDto>(`${CASES}/documents?q=${encodeURIComponent(q)}`),
  fromDocuments: (documentIds: string[]) =>
    call<LabCaseFromDocumentsResponse>(`${CASES}/from-documents`, 'POST', { documentIds, severe: false }),
};

/** One document read by one model or two; it costs money. */
export async function readDocument(file: File, model: string, compare: boolean): Promise<LabReadingDto[]> {
  const res = await fetch('/api/setup/lab/arconte/read', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base64: await base64Of(file), model, compare }),
  });
  if (!res.ok) throw await parseError(res);
  return ((await res.json()) as LabReadResponse).results;
}

export type ReadFailure = { text: string; settings: boolean };

/** Why a reading was refused, and whether Ajustes is where it is solved. */
export function readFailure(err: unknown): ReadFailure {
  const code = err instanceof AdminApiError ? err.code : undefined;
  return {
    text: userMessage(err, 'No se pudo leer el documento. Intentá de nuevo.'),
    settings: code === 'LAB_CAP_REACHED' || code === 'LAB_KEY_UNAVAILABLE',
  };
}
