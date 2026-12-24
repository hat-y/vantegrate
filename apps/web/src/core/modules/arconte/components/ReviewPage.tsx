'use client';

/**
 * Revisión de documento (Arconte): header with the actions and the status path, "Para resolver",
 * the extracted data in invoice reading order, the lines tab and the original document.
 * Mirrors design/arconte-os/02-revision-documento.
 *
 * The saved document (React Query) is the source of truth; the form only keeps what the person
 * typed (`draft`, `linesDraft`). Everything else is derived, so saving (which returns the document
 * with its validation recomputed) simply clears the edits.
 */

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useUrlPatch } from '../lib/urlState';
import { Ban, Check, RefreshCw, Save, Trash2 } from 'lucide-react';
import StatusPath from '@/core/components/ui/StatusPath';
import RecordHeader from '@/core/components/entity/RecordHeader';
import { DOCUMENT_LAYOUT } from '@/core/lib/registry/recordLayouts';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { ArconteRequestError, arconteDocuments } from '../lib/client';
import { useArconteFieldAccess, type ArconteFieldAccess } from '../lib/fieldAccess';
import {
  DEFAULT_THRESHOLD,
  REREAD_HINT,
  REREAD_OFF,
  STATUS_LABEL,
  STUCK_COPY,
  canBeReread,
  isReading,
  isStuck,
  severityOf,
  type ArconteDocument,
} from '../lib/contract';
import { formatBusinessDate, formatMoney, formatSeconds, parseAmount } from '../lib/format';
import { documentKeys } from './documentKeys';
import {
  changedFields,
  invalidAmounts,
  invalidDates,
  linesChanged,
  linesFromDoc,
  lowConfidenceFields,
  patchPayload,
  labelOf,
  reconciliationOf,
  savedFieldMessages,
  textOf,
  type Draft,
  type FieldKey,
  type FieldMessage,
  type LineDraft,
} from '../lib/review';
import ExtractedForm from './ExtractedForm';
import LinesTab from './LinesTab';
import OriginalPreview from './OriginalPreview';
import PermissionsUnavailable from './PermissionsUnavailable';
import ToResolvePanel from './ToResolvePanel';
import VoidDialog from './VoidDialog';
import { Btn, Card, Pulse } from './ui';

const POLL_MS = 3000;
const LIST_HREF = '/arconte/mesa-de-entrada';
const PATH_OPTIONS = [
  { value: 'processing', label: STATUS_LABEL.processing },
  { value: 'review', label: STATUS_LABEL.review },
  { value: 'validated', label: STATUS_LABEL.validated },
  { value: 'approved', label: STATUS_LABEL.approved },
  { value: 'exported', label: STATUS_LABEL.exported },
];
const EDITABLE = new Set(['review', 'validated', 'error']);

function messageOf(err: unknown): string {
  return userMessage(err, 'Ocurrió un error. Intentá de nuevo.');
}

/** What the person can do about a failed reading, if anything. */
function readAgainHint({ offersReread, editAny }: ArconteFieldAccess): string {
  if (offersReread && editAny) return ' Podés releerlo o completar los datos a mano.';
  if (offersReread) return ' Podés releerlo.';
  return editAny ? ' Podés completar los datos a mano.' : '';
}

/** The fields a 403 `FIELD_PERMISSION` refused (`errors[].pointer` = `/<apiName>`), by their label. */
function refusedFields(err: ArconteRequestError): string {
  const labels = err.fields.map((f) => f.pointer.replace(/^\//, '')).map((k) => (k === 'lines' ? 'Renglones' : labelOf(k)));
  const unique = [...new Set(labels)];
  return unique.length ? `No se guardó: ${unique.join(', ')}.` : messageOf(err);
}

export default function ReviewPage({ id }: { id: string }) {
  const { toast } = useToast();
  const rereading = useRef(false);

  const doc = useQuery({
    queryKey: ['arconte', 'document', id],
    queryFn: async ({ signal }) => {
      const out = await arconteDocuments.get(id, signal);
      if (rereading.current && out.status !== 'processing') {
        rereading.current = false;
        toast({
          title: 'Documento leído otra vez',
          description: 'Revisá los datos: las validaciones se recalcularon con la nueva lectura.',
          type: 'info',
        });
      }
      return out;
    },
    refetchInterval: (q) => (q.state.data && isReading(q.state.data) ? POLL_MS : false),
  });
  const settings = useQuery({
    queryKey: ['arconte', 'settings'],
    queryFn: ({ signal }) => arconteDocuments.settings(signal),
  });
  const threshold = settings.data?.confidenceThreshold ?? DEFAULT_THRESHOLD;
  const rereadOff = settings.data?.features.Reread === false;
  // Until the grants are known nothing is opened (closed by default).
  const { access, loading: accessLoading, unavailable } = useArconteFieldAccess();

  if (doc.isPending || accessLoading) {
    return (
      <p role="status" className="py-16 text-center text-sm text-text-muted">
        Cargando documento…
      </p>
    );
  }
  const missing = doc.error instanceof ArconteRequestError && doc.error.status === 404;
  // A failed refresh keeps the document and what the person typed.
  if (!doc.data || missing) {
    return (
      <div role="alert" className="rounded-xl border border-border-subtle bg-surface p-10 text-center shadow-card">
        <h1 className="font-display text-xl font-bold">
          {missing ? 'El documento no existe.' : 'No se pudo cargar el documento.'}
        </h1>
        <p className="mb-4 mt-1 text-sm text-text-muted">{messageOf(doc.error)}</p>
        <div className="flex justify-center gap-2">
          {missing ? null : <Btn onClick={() => void doc.refetch()}>Reintentar</Btn>}
          <Link
            href={LIST_HREF}
            className="inline-flex min-h-11 items-center rounded-md border border-border-subtle px-4 text-sm font-semibold hover:border-primary/40 sm:min-h-9"
          >
            Volver a la Mesa de entrada
          </Link>
        </div>
      </div>
    );
  }
  if (unavailable) return <PermissionsUnavailable />;
  return (
    <>
      {doc.isError ? (
        <p role="alert" className="mb-3 text-sm text-status-danger">
          No se pudo actualizar el documento.{' '}
          <button type="button" className="font-semibold underline" onClick={() => void doc.refetch()}>
            Reintentar
          </button>
        </p>
      ) : null}
    <ReviewBody
      key={doc.data.id}
      doc={doc.data}
      threshold={threshold}
      rereadOff={rereadOff}
      access={access}
      onReread={() => {
        rereading.current = true;
      }}
    />
    </>
  );
}

function ReviewBody({
  doc,
  threshold,
  rereadOff,
  access,
  onReread,
}: {
  doc: ArconteDocument;
  threshold: number;
  rereadOff: boolean;
  access: ArconteFieldAccess;
  onReread: () => void;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();

  const { sp, replace } = useUrlPatch();
  const tab = sp.get('tab') === 'lines' ? 'lines' : 'details';
  function setTab(next: 'details' | 'lines') {
    replace((p) => {
      if (next === 'lines') p.set('tab', 'lines');
      else p.delete('tab');
    });
  }

  const [draft, setDraft] = useState<Draft>({});
  const [linesDraft, setLinesDraft] = useState<LineDraft[] | null>(null);
  const [busy, setBusy] = useState<null | 'save' | 'approve' | 'reread' | 'delete' | 'void'>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [voiding, setVoiding] = useState(false);

  const status = doc.status;
  const reading = status === 'processing';
  const stuck = isStuck(doc);
  const voided = status === 'voided';
  // An exported or voided document is kept as it is: no delete, no re-read.
  const kept = status === 'exported' || voided;
  const approvedOrLater = status === 'approved' || kept;
  const locked = !EDITABLE.has(status);
  const savedLines = linesFromDoc(doc);
  const lines = linesDraft ?? savedLines;
  const changed = changedFields(doc, draft);
  const dirty = changed.length > 0 || linesChanged(savedLines, linesDraft);
  const invalid = invalidDates(doc, draft).length + invalidAmounts(doc, draft).length > 0;
  const checks = doc.validation ?? [];
  const errorCount = checks.filter((c) => severityOf(c) === 'ERROR').length;
  const low = lowConfidenceFields(doc, draft, threshold);
  const currency = textOf(doc, draft, 'currency');

  // Messages under the fields: the last validation (without the fields edited since) plus the
  // live reconciliation of the amounts.
  const messages: Record<string, FieldMessage> = savedFieldMessages(doc, checks, new Set(changed));
  for (const key of Object.keys(messages)) if (!access.canRead(key)) delete messages[key];
  const amountsVisible = ['netAmount', 'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount'].every(access.canRead);
  const recon = reconciliationOf(doc, draft);
  if (amountsVisible && recon.bad && recon.difference !== null) {
    const total = textOf(doc, draft, 'totalAmount');
    messages.totalAmount = {
      level: 'error',
      text: `No coincide con la suma: calculado ${formatMoney(recon.calculated, currency)} · leído ${formatMoney(
        parseAmount(total),
        currency,
      )} · diferencia ${formatMoney(Math.abs(recon.difference), currency)}`,
    };
  }

  // The saved VAT check already says what the live hint under the field would.
  const vatExplained =
    checks.some((c) => c.code === 'VAT' && severityOf(c) === 'ERROR') &&
    !changed.includes('vatAmount') &&
    !linesChanged(savedLines, linesDraft);

  // ── Approve gate ────────────────────────────────────────────────────
  let whyBlocked = '';
  if (approvedOrLater || reading) whyBlocked = '';
  else if (dirty) whyBlocked = 'Guardá los cambios para aprobar';
  else if (errorCount > 0) whyBlocked = errorCount === 1 ? 'Hay 1 error por resolver' : `Hay ${errorCount} errores por resolver`;
  else if (status === 'error') whyBlocked = 'Releé el documento para poder aprobarlo';
  // Each action is offered to who holds its grant; the state of the document says whether it runs.
  const showApprove = !approvedOrLater && access.canApprove;
  const showSave = !voided && access.editAny;
  const showReread = !kept && access.offersReread;
  const showDelete = !kept && access.canDelete;
  const showVoid = status === 'exported' && access.canVoid;
  const hasActions = showApprove || showSave || showReread || showDelete || showVoid;
  if (!showApprove) whyBlocked = '';
  else if (status === 'error' && !access.offersReread && whyBlocked.startsWith('Releé')) {
    whyBlocked = 'No se puede aprobar sin una lectura correcta';
  }
  const canApprove = showApprove && !reading && !whyBlocked && busy === null;
  const canSave = dirty && !invalid && !locked && !reading && busy === null;

  const refreshLists = () => queryClient.invalidateQueries({ queryKey: ['arconte', 'documents'] });
  const store = (next: ArconteDocument) => queryClient.setQueryData(['arconte', 'document', doc.id], next);

  async function run<T>(kind: NonNullable<typeof busy>, work: () => Promise<T>): Promise<T | undefined> {
    setBusy(kind);
    try {
      return await work();
    } catch (err) {
      if (err instanceof ArconteRequestError && err.code === 'FIELD_PERMISSION') {
        toast({ title: 'No tenés permiso sobre estos campos', description: refusedFields(err), type: 'error' });
      } else {
        toast({ title: 'No se pudo completar la acción', description: messageOf(err), type: 'error' });
      }
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!canSave) return;
    const body = patchPayload(doc, draft, linesDraft, savedLines);
    if (Object.keys(body).length === 0) return;
    const next = await run('save', () => arconteDocuments.patch(doc.id, body));
    if (!next) return;
    store(next);
    setDraft({});
    setLinesDraft(null);
    const errors = (next.validation ?? []).filter((c) => severityOf(c) === 'ERROR').length;
    toast({
      title: 'Cambios guardados y validaciones recalculadas',
      description: errors
        ? `Todavía hay ${errors} ${errors === 1 ? 'validación con error' : 'validaciones con error'}.`
        : 'No quedan validaciones con error: ya podés aprobar.',
      type: errors ? 'info' : 'success',
    });
    void refreshLists();
  }

  async function approve() {
    if (!canApprove) return;
    const next = await run('approve', () => arconteDocuments.approve(doc.id));
    if (!next) return;
    store(next);
    toast({
      title: 'Documento aprobado',
      description: 'Ya figura entre los documentos listos para exportar.',
      type: 'success',
    });
    void refreshLists();
  }

  async function reread() {
    onReread();
    const next = await run('reread', () => arconteDocuments.reprocess(doc.id));
    if (!next) return;
    setDraft({});
    setLinesDraft(null);
    store(next);
    toast({
      title: 'Arconte está leyendo el documento otra vez',
      description: 'Los datos extraídos se actualizan en unos segundos.',
      type: 'info',
    });
    void refreshLists();
  }

  async function remove() {
    setConfirmDelete(false);
    const done = await run('delete', async () => {
      await arconteDocuments.remove(doc.id);
      return true;
    });
    if (!done) return;
    toast({ title: 'Documento eliminado', description: `${doc.code} se quitó de la mesa de entrada.`, type: 'success' });
    void refreshLists();
    router.push(LIST_HREF);
  }

  async function voidDocument(reason: string) {
    const next = await run('void', () => arconteDocuments.voidDocument(doc.id, reason));
    if (!next) return;
    setVoiding(false);
    store(next);
    toast({ title: 'Documento anulado', description: `${doc.code} ya no suma en los totales.`, type: 'success' });
    void refreshLists();
  }

  function focusField(key: string) {
    const el = document.getElementById(`f-${key}`);
    if (!el) return;
    const wrapper = el.closest<HTMLElement>('[data-field]') ?? el;
    wrapper.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    el.focus({ preventScroll: true });
    wrapper.classList.add('ring-2', 'ring-primary/40', 'ring-offset-4');
    setTimeout(() => wrapper.classList.remove('ring-2', 'ring-primary/40', 'ring-offset-4'), 1800);
  }

  function goField(key: string) {
    if (tab !== 'details') {
      setTab('details');
      setTimeout(() => focusField(key), 0);
    } else focusField(key);
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <RecordHeader
          list={{ href: LIST_HREF, label: 'Documentos' }}
          icon={DOCUMENT_LAYOUT.icon}
          typeLabel={DOCUMENT_LAYOUT.typeLabel}
          name={doc.code}
          details={
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs leading-4 text-text-muted">
              {doc.fileName ? <span className="min-w-0 break-all font-mono">{doc.fileName}</span> : null}
              {doc.processingMs ? (
                <span>
                  leído en <b className="font-semibold text-text-main">{formatSeconds(doc.processingMs)}</b>
                </span>
              ) : null}
              {doc.approvedAt ? (
                <span>
                  <b className="font-semibold text-text-main">Aprobado el {formatBusinessDate(doc.approvedAt)}</b>
                </span>
              ) : null}
            </p>
          }
          actions={
            !hasActions ? undefined : (
            <div className="flex flex-wrap items-center gap-2 @max-[639px]:grid @max-[639px]:w-full @max-[639px]:grid-cols-2 @min-[640px]:max-w-xl @min-[640px]:justify-end">
              {showReread ? (
                <Btn
                  className="@max-[639px]:order-4"
                  disabled={!canBeReread(doc) || busy !== null || rereadOff || !access.canReread}
                  title={rereadOff ? REREAD_OFF : access.canReread ? undefined : REREAD_HINT}
                  onClick={() => void reread()}
                >
                  <RefreshCw className="size-4" aria-hidden="true" />
                  Releer
                </Btn>
              ) : null}
              {showSave ? (
                <Btn
                  className={[
                    '@max-[639px]:order-1 @max-[639px]:!px-2',
                    showApprove ? '' : '@max-[639px]:col-span-2',
                  ].join(' ')}
                  disabled={!canSave}
                  onClick={() => void save()}
                >
                  <Save className="size-4 @max-[639px]:hidden" aria-hidden="true" />
                  Guardar cambios
                </Btn>
              ) : null}
              {showDelete ? (
                <Btn
                  className="@max-[639px]:order-5"
                  variant="danger"
                  disabled={(reading && !stuck) || busy !== null}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                  Eliminar
                </Btn>
              ) : null}
              {showVoid ? (
                <Btn
                  className="@max-[639px]:order-4 @max-[639px]:col-span-2"
                  variant="danger"
                  disabled={busy !== null}
                  onClick={() => setVoiding(true)}
                >
                  <Ban className="size-4" aria-hidden="true" />
                  Anular documento
                </Btn>
              ) : null}
              {showApprove ? (
                <Btn
                  variant="primary"
                  className="@max-[639px]:order-2"
                  disabled={!canApprove}
                  aria-describedby="arconte-approve-why"
                  title={whyBlocked || 'Aprobar documento'}
                  onClick={() => void approve()}
                >
                  <Check className="size-4" aria-hidden="true" />
                  Aprobar
                </Btn>
              ) : null}
              <p
                id="arconte-approve-why"
                role="status"
                hidden={!whyBlocked}
                className={[
                  'w-0 min-w-full text-xs font-medium leading-4 @max-[639px]:order-3 @max-[639px]:col-span-2 @max-[639px]:w-auto @max-[639px]:text-right @min-[640px]:text-right',
                  dirty ? 'text-status-warning' : 'text-status-danger',
                ].join(' ')}
              >
                {whyBlocked}
              </p>
            </div>
            )
          }
          keys={documentKeys(doc, access)}
          path={
            <StatusPath
              options={voided ? [...PATH_OPTIONS, { value: 'voided', label: STATUS_LABEL.voided }] : PATH_OPTIONS}
              value={status}
            />
          }
        />

        {EDITABLE.has(status) && !access.editAny ? (
          <p className="text-sm text-text-muted">
            Solo lectura: no tenés permiso para cambiar los datos de este documento.
          </p>
        ) : null}
        {voided ? (
          <div className="rounded-xl border border-border-strong bg-surface-alt px-4 py-3 text-sm">
            <p className="font-semibold">
              {['Anulado', doc.voidedByName ? `por ${doc.voidedByName}` : '', doc.voidedAt ? `el ${formatBusinessDate(doc.voidedAt)}` : '']
                .filter(Boolean)
                .join(' ')}
            </p>
            <p className="break-words text-text-muted">Motivo: {doc.voidReason}</p>
          </div>
        ) : null}
        {stuck ? (
          <div
            role="status"
            className="rounded-xl border border-status-warning/30 bg-status-warning-soft px-4 py-3 font-medium text-status-warning"
          >
            {STUCK_COPY}
          </div>
        ) : null}
        {reading && !stuck ? (
          <div
            role="status"
            className="flex items-center gap-3 rounded-xl border border-status-info/30 bg-status-info-soft px-4 py-3 font-medium text-status-info"
          >
            <Pulse />
            Arconte está leyendo el documento… Los datos extraídos aparecen en unos segundos.
          </div>
        ) : null}
        {status === 'error' ? (
          <div
            role="alert"
            className="rounded-xl border border-status-danger/30 bg-status-danger-soft px-4 py-3 text-sm font-medium text-status-danger"
          >
            Arconte no pudo leer este documento
            {doc.errorMessage ? `: ${userMessage(doc.errorMessage, 'no se pudo leer el archivo.')}` : '.'}
            {readAgainHint(access)}
          </div>
        ) : null}
      </div>

      <div role="tablist" aria-label="Detalles y renglones" className="flex items-end gap-1 border-b border-border-subtle">
        {(
          [
            ['details', 'Detalles'],
            ['lines', 'Renglones'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`arconte-tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`arconte-panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            onKeyDown={(ev) => {
              if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
                ev.preventDefault();
                setTab(key === 'details' ? 'lines' : 'details');
              }
            }}
            className={[
              '-mb-px min-h-11 rounded-t-md border-b-2 px-4 py-2.5 sm:min-h-0 text-sm font-semibold leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
              tab === key
                ? 'border-primary font-bold text-primary'
                : 'border-transparent text-text-muted hover:text-text-main',
            ].join(' ')}
          >
            {label}
            {key === 'lines' && access.canRead('lines') ? (
              <span
                aria-label={`${lines.length} renglones`}
                className="ml-1.5 inline-flex min-w-5 justify-center rounded-md bg-surface-alt px-1.5 py-0.5 text-xs font-semibold tabular-nums text-text-muted"
              >
                {lines.length}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="arconte-panel-details" aria-labelledby="arconte-tab-details" hidden={tab !== 'details'}>
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,10fr)_minmax(0,11fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            {reading || voided ? null : (
              <ToResolvePanel
                doc={doc}
                checks={checks}
                low={low}
                dirty={dirty}
                canSave={canSave}
                saving={busy === 'save'}
                readOnly={locked && status !== 'error'}
                canReread={access.offersReread}
                canRead={access.canRead}
                onGo={goField}
                onLines={() => setTab('lines')}
                onSave={() => void save()}
              />
            )}
            <Card aria-labelledby="arconte-data-title">
              <div className="flex min-h-[50px] flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-subtle py-3 pl-5 pr-4">
                <h2 id="arconte-data-title" className="grow whitespace-nowrap font-display text-sm font-bold leading-5 tracking-tight">
                  Datos extraídos
                </h2>
                <span className="text-xs text-text-muted">Se marcan los campos con confianza menor a {threshold}%</span>
              </div>
              <ExtractedForm
                doc={doc}
                draft={draft}
                threshold={threshold}
                locked={locked || reading || !access.editAny}
                access={access}
                messages={messages}
                low={new Set<string>(low)}
                lines={lines}
                vatExplained={vatExplained}
                onText={(key: FieldKey, text: string) => setDraft((d) => ({ ...d, [key]: text }))}
              />
            </Card>
          </div>
          <aside
            aria-label="Documento original"
            className="min-h-[440px] lg:sticky lg:top-[132px] lg:order-first lg:h-[calc(100dvh-148px)]"
          >
            <OriginalPreview doc={doc} />
          </aside>
        </div>
      </div>
      <div role="tabpanel" id="arconte-panel-lines" aria-labelledby="arconte-tab-lines" hidden={tab !== 'lines'}>
        <LinesTab
          lines={lines}
          currency={currency}
          locked={locked || reading || !access.canEdit('lines')}
          readOnly={!access.canEdit('lines')}
          noAccess={!access.canRead('lines')}
          onChange={setLinesDraft}
        />
      </div>

      <VoidDialog
        open={voiding}
        busy={busy === 'void'}
        onClose={() => setVoiding(false)}
        onConfirm={(reason) => void voidDocument(reason)}
      />
      <ConfirmDialog
        description="Esta acción no se puede deshacer."
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void remove()}
        title="Eliminar documento"
        message={`Se eliminará ${doc.code} con sus renglones y el archivo original. Esta acción no se puede deshacer.`}
        confirmLabel="Eliminar documento"
        destructive
      />
    </div>
  );
}
