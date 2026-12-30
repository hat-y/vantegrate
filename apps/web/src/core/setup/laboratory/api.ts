import type {
  ArconteDocumentLine,
  LabCaseActionDto,
  LabCaseCandidatesDto,
  LabCaseDetailDto,
  LabCaseFromDocumentsResponse,
  LabCaseGroup,
  LabCaseListDto,
  LabCaseReading,
  LabFiscalCodeDto,
  LabCurrentInstructionsDto,
  LabInstructionsCreateRequest,
  LabInstructionsDto,
  LabInstructionsListDto,
  LabInstructionsUpdateRequest,
  LabPublishRequest,
  LabReadRequest,
  LabReadResponse,
  LabReadingDto,
  LabReviewConfirmResponse,
  LabReviewDetailDto,
  LabReviewListDto,
  LabSettingsPageDto,
  LabTestCaseDetailDto,
  LabTestCreateRequest,
  LabTestDetailDto,
  LabTestDto,
  LabTestEstimateDto,
  LabTestEstimateRequest,
  LabTestListDto,
  VantiosModelCatalogDto,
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

/** Apart from `CASES_KEY` and `REVIEW_KEY`: the file never changes, so saving does not ask again. */
export const FISCAL_KEY = ['setup', 'lab', 'fiscal-code'] as const;
export const FISCAL_QUERY = {
  retry: false,
  staleTime: Infinity,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

export const cases = {
  list: (deleted: boolean) => call<LabCaseListDto>(deleted ? `${CASES}?deleted=true` : CASES),
  get: (id: string) => call<LabCaseDetailDto>(`${CASES}/${encodeURIComponent(id)}`),
  fiscalCode: (id: string) => call<LabFiscalCodeDto>(`${CASES}/${encodeURIComponent(id)}/fiscal-code`),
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

const REVIEWS = `${CASES}/reviews`;
/** Apart from `CASES_KEY`: saving one must not ask again for the one that is no longer there. */
export const REVIEW_KEY = ['setup', 'lab', 'review'] as const;
export const reviewFileUrl = (id: string) => `${REVIEWS}/${encodeURIComponent(id)}/file`;
const reviewUrl = (id: string) => `${REVIEWS}/${encodeURIComponent(id)}`;

/** The uploaded files that wait to become cases. */
export const reviews = {
  list: (deleted: boolean) => call<LabReviewListDto>(deleted ? `${REVIEWS}?deleted=true` : REVIEWS),
  get: (id: string) => call<LabReviewDetailDto>(reviewUrl(id)),
  fiscalCode: (id: string) => call<LabFiscalCodeDto>(`${reviewUrl(id)}/fiscal-code`),
  upload: (body: { base64: string; fileName: string }) => call<LabReviewDetailDto>(REVIEWS, 'POST', body),
  readAgain: (id: string) => call<LabReviewDetailDto>(`${reviewUrl(id)}/read`, 'POST'),
  confirm: (id: string, body: { severe: boolean; fields: CaseValue[]; lines: ArconteDocumentLine[] }) =>
    call<LabReviewConfirmResponse>(`${reviewUrl(id)}/confirm`, 'POST', body),
  remove: (ids: string[]) => call<LabCaseActionDto>(`${REVIEWS}/delete`, 'POST', { ids }),
  restore: (ids: string[]) => call<LabCaseActionDto>(`${REVIEWS}/restore`, 'POST', { ids }),
};

export const models = () => call<VantiosModelCatalogDto>('/api/setup/lab/models');
export const MODELS_KEY = ['setup', 'lab', 'models'] as const;

export const SETTINGS_KEY = ['setup', 'lab', 'settings'] as const;
export const settingsPage = () => call<LabSettingsPageDto>('/api/setup/lab/settings');

const TESTS = '/api/setup/lab/tests';
export const TESTS_KEY = ['setup', 'lab', 'tests'] as const;
const testUrl = (id: string) => `${TESTS}/${encodeURIComponent(id)}`;

export const tests = {
  list: () => call<LabTestListDto>(TESTS),
  create: (body: LabTestCreateRequest) => call<LabTestDto>(TESTS, 'POST', body),
  estimate: (body: LabTestEstimateRequest) => call<LabTestEstimateDto>(`${TESTS}/estimate`, 'POST', body),
  get: (id: string) => call<LabTestDetailDto>(testUrl(id)),
  stop: (id: string) => call<LabTestDto>(`${testUrl(id)}/stop`, 'POST'),
  invoice: (id: string, caseId: string) =>
    call<LabTestCaseDetailDto>(`${testUrl(id)}/cases/${encodeURIComponent(caseId)}`),
};

const INSTRUCTIONS = '/api/setup/lab/instructions';
export const INSTRUCTIONS_KEY = ['setup', 'lab', 'instructions'] as const;
const versionUrl = (id: string) => `${INSTRUCTIONS}/${encodeURIComponent(id)}`;

/** The versions of the reading rules, with the rules of today to compare. */
export const instructions = {
  list: (deleted: boolean) => call<LabInstructionsListDto>(deleted ? `${INSTRUCTIONS}?deleted=true` : INSTRUCTIONS),
  get: (id: string) => call<LabInstructionsDto>(versionUrl(id)),
  create: (body: LabInstructionsCreateRequest) => call<LabInstructionsDto>(INSTRUCTIONS, 'POST', body),
  update: (id: string, body: LabInstructionsUpdateRequest) => call<LabInstructionsDto>(versionUrl(id), 'PUT', body),
  remove: (id: string) => call<LabInstructionsDto>(`${versionUrl(id)}/delete`, 'POST', {}),
  restore: (id: string) => call<LabInstructionsDto>(`${versionUrl(id)}/restore`, 'POST', {}),
};

/** What Arconte reads with from now on: what a test tried, one published before, or the originals. */
export const publications = {
  publish: (body: LabPublishRequest) =>
    call<LabCurrentInstructionsDto>('/api/setup/lab/publications', 'POST', body),
};

/** How often a running test is asked about. */
export const POLL_MS = 3000;

/** One document read by one model or two, or with other rules; it costs money. */
export async function readDocument(
  file: File,
  asked: Pick<LabReadRequest, 'model' | 'rules' | 'compare'>,
): Promise<LabReadingDto[]> {
  const res = await fetch('/api/setup/lab/arconte/read', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base64: await base64Of(file), ...asked }),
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
