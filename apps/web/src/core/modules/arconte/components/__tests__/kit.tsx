// Test kit of the Arconte screens: renders them with the real providers (React Query, toasts) and
// answers `fetch` like the BFF would, from a table of routes. Tests assert what a person sees and
// the requests that leave the browser; nothing inside the components is mocked.

import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { ToastProvider } from '@/core/components/ui/Toast';
import { ARCONTE_FIELD_KEYS } from '@/core/setup/permissions/arconteFields';
import type {
  ArconteDocument,
  ArconteDocumentList,
  ArconteSettings,
} from '../../lib/contract';

export function makeDoc(over: Partial<ArconteDocument> = {}): ArconteDocument {
  return {
    id: 'doc-1',
    code: 'ARC-000147',
    status: 'review',
    source: 'upload',
    fileName: 'factura.pdf',
    contentType: 'application/pdf',
    fileSize: 120_000,
    documentType: 'Factura',
    letter: 'A',
    pointOfSale: '0004',
    documentNumber: '00012345',
    issueDate: '2026-06-02',
    dueDate: '2026-06-18',
    supplierName: 'Distribuidora Pampa Norte S.R.L.',
    supplierTaxId: '30-25179338-3',
    supplierForeign: false,
    buyerName: 'Comercial Sur Austral S.R.L.',
    buyerTaxId: '30-36151743-8',
    currency: 'ARS',
    netAmount: '1000.00',
    nonTaxedAmount: '0.00',
    vatAmount: '210.00',
    perceptionsAmount: '0.00',
    totalAmount: '1210.00',
    cae: '74126593048210',
    caeDueDate: '2026-06-12',
    confidence: '89',
    fieldConfidence: { totalAmount: 97, cae: 62, supplierName: 99 },
    correctedFields: [],
    humanTouched: false,
    alertCount: 0,
    validation: [],
    alerts: [],
    createdAt: '2026-06-12T16:05:00Z',
    updatedAt: '2026-06-12T16:05:00Z',
    lines: [],
    ...over,
  };
}

export const SETTINGS: ArconteSettings = {
  features: {},
  fiscalFormats: ['AR'],
  confidenceThreshold: 85,
  amountPercent: 30,
  pricePercent: 10,
  oldDays: 90,
  dueSoonDays: 7,
  defaultDays: 90,
  defaultExportFormat: 'xlsx',
  askObjects: [],
  manualMinutes: 5,
  readingModels: ['m'],
  controlModel: 'c',
  timeoutSec: 60,
};

export function listOf(
  documents: ArconteDocument[],
  over: Partial<ArconteDocumentList> = {},
): ArconteDocumentList {
  const byStatus: Record<string, number> = {
    processing: 0,
    review: 0,
    validated: 0,
    approved: 0,
    exported: 0,
    error: 0,
    voided: 0,
  };
  const bySource: Record<string, number> = { upload: 0, whatsapp: 0, email: 0 };
  let alerts = 0;
  for (const d of documents) {
    byStatus[d.status] += 1;
    bySource[d.source] += 1;
    if (d.alertCount > 0) alerts += 1;
  }
  return {
    days: 90,
    total: documents.length,
    page: 1,
    pageSize: 20,
    documents,
    counts: { byStatus, bySource, alerts },
    summary: {
      toReview: byStatus.review + byStatus.validated,
      readyToExport: byStatus.approved,
      straightThroughPct: 50,
    },
    ...over,
  };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function problem(status: number, message: string, code: string): Response {
  return json({ statusCode: status, message, code, error: 'Error' }, status);
}

export interface Call {
  method: string;
  url: URL;
  body: unknown;
}

type Handler = (call: Call) => Response | Promise<Response> | undefined;

/** What an administrator permission set holds for Arconte: no `setup:manage` pass is left. */
export const ADMIN_GRANTS: string[] = [
  'setup:manage',
  'arconte_documents:read',
  'arconte_documents:edit',
  'arconte_documents:delete',
  'tool.arconte_approve:execute',
  'tool.arconte_export:execute',
  'tool.arconte_reprocess:execute',
  'tool.arconte-settings:execute',
  ...ARCONTE_FIELD_KEYS.flatMap((k) => [`arconte_documents.${k}:read`, `arconte_documents.${k}:edit`]),
];

/** `/api/auth/me` of a person holding exactly these grants. */
export function me(...permissions: string[]): (call: Call) => Response | undefined {
  return (call) => (call.url.pathname === '/api/auth/me' ? json({ user: { permissions } }) : undefined);
}

/** Installs a `fetch` that tries the handlers in order; an unanswered request fails the test. */
export function installFetch(...handlers: Handler[]) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const raw = init?.body;
    const call: Call = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url,
      body: typeof raw === 'string' ? JSON.parse(raw) : undefined,
    };
    calls.push(call);
    for (const h of handlers) {
      const res = await h(call);
      if (res) return res;
    }
    // The person: an administrator as migration 0080 leaves it (every Arconte grant, explicit)
    // unless the test answers `/api/auth/me` itself.
    if (call.url.pathname === '/api/auth/me') return json({ user: { permissions: ADMIN_GRANTS } });
    throw new Error(`Unexpected request: ${call.method} ${url.pathname}${url.search}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    count: (method: string, path: string) =>
      calls.filter((c) => c.method === method && c.url.pathname === path).length,
    last: (method: string, path: string) =>
      [...calls].reverse().find((c) => c.method === method && c.url.pathname === path),
  };
}

export function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
}
