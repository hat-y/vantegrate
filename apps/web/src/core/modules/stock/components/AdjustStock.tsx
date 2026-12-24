'use client';

/** «Ajustar stock»: the header action of a product and its dialog. */

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import { recordActionClass } from '@/core/components/entity/RecordHeader';
import {
  fieldAccessFromContext,
  usePermissions,
  type PermissionContextValue,
} from '@/core/components/entity/PermissionProvider';
import { rethrowNavigation } from '@/core/components/entity/actionErrors';
import { quantityProblem } from '@/core/components/forms/quantity';
import { adjustStockAction, type AdjustStockResult } from '../actions';
import { LOST_ADJUSTMENT } from '../lostAdjustment';

const ADJUST_GRANT = 'tool.sellium-stock-adjust:execute';
const MAX_NOTE = 500;
const REASONS = [
  { value: 'count', label: 'Conté y hay otra cantidad' },
  { value: 'received', label: 'Entró mercadería' },
  { value: 'lost', label: 'Rotura o pérdida' },
] as const;
type Reason = (typeof REASONS)[number]['value'];

const INPUT =
  'mt-1 w-full min-h-11 sm:min-h-9 rounded-md border border-border-subtle bg-surface px-3 text-sm font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

/** What the adjustment leaves, or why it cannot be saved. */
function outcome(reason: Reason, typed: string, stock: number) {
  if (typed.trim() === '') return { quantity: null, left: null, problem: null };
  const refused = quantityProblem(typed, reason === 'count' ? 0 : 1);
  if (refused) return { quantity: null, left: null, problem: refused };
  const quantity = Number(typed);
  const left =
    reason === 'count' ? quantity : reason === 'received' ? stock + quantity : stock - quantity;
  if (left < 0) {
    return { quantity: null, left: null, problem: `No podés sacar más de lo que hay (${stock}).` };
  }
  return { quantity, left, problem: null };
}

/** Whether «Ajustar stock» is offered: then it is the next step of the product's header. */
export function mayAdjustStock(permissions: PermissionContextValue | null): boolean {
  return Boolean(
    permissions?.grants?.includes(ADJUST_GRANT) &&
      fieldAccessFromContext(permissions, 'stock').canEdit,
  );
}

export default function AdjustStock({
  recordId,
  stock,
  link = false,
}: {
  recordId: string;
  stock: number;
  /** Beside the number in the edit window, instead of a button of the header. */
  link?: boolean;
}) {
  const permissions = usePermissions();
  const [open, setOpen] = useState(false);
  if (!mayAdjustStock(permissions)) return null;
  return (
    <>
      <button
        type="button"
        className={
          link
            ? 'min-h-11 rounded text-base font-semibold text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-9'
            : recordActionClass('primary')
        }
        data-variant={link ? 'link' : 'primary'}
        onClick={() => setOpen(true)}
        data-testid="adjust-stock"
      >
        Ajustar stock
      </button>
      {open ? (
        <AdjustDialog recordId={recordId} stock={stock} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function AdjustDialog({
  recordId,
  stock,
  onClose,
}: {
  recordId: string;
  stock: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const formId = useId();
  const [reason, setReason] = useState<Reason>('count');
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { quantity, left, problem } = outcome(reason, typed, stock);

  const save = () => {
    if (quantity === null || pending) return;
    setError(null);
    startTransition(async () => {
      let result: AdjustStockResult;
      try {
        result = await adjustStockAction(recordId, { reason, quantity, note: note.trim() || undefined });
      } catch (err) {
        rethrowNavigation(err);
        result = { kind: 'error', error: LOST_ADJUSTMENT, lost: true };
      }
      if (result.kind === 'error') {
        setError(result.error);
        // What the product says now tells whether it was done.
        if (result.lost) router.refresh();
        return;
      }
      toast({ type: 'success', title: 'Stock ajustado' });
      router.refresh();
      onClose();
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      mobileSheet
      title="Ajustar stock"
      description="Queda registrado con tu nombre."
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={recordActionClass('secondary')} onClick={onClose}>
            Volver
          </button>
          <button
            type="submit"
            form={formId}
            className={recordActionClass('primary')}
            disabled={quantity === null || pending}
          >
            {pending ? 'Guardando…' : 'Guardar ajuste'}
          </button>
        </div>
      }
    >
      <form
        id={formId}
        className="record-form space-y-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <label className="block font-semibold">
          Motivo
          <select className={INPUT} value={reason} onChange={(e) => setReason(e.target.value as Reason)}>
            {REASONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block font-semibold">
          Cantidad
          <input
            className={INPUT}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            aria-invalid={Boolean(problem) || undefined}
            data-problem={problem ?? undefined}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <label className="block font-semibold">
          Nota (opcional)
          <textarea
            className={`${INPUT} py-2`}
            rows={2}
            maxLength={MAX_NOTE}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <p aria-live="polite">
          {problem ? (
            <span className="text-status-danger">{problem}</span>
          ) : left === null ? (
            `Ahora hay ${stock} disponibles.`
          ) : (
            <>
              Va a quedar en <b>{left}</b> disponibles.
            </>
          )}
        </p>
        {error ? (
          <p role="alert" className="text-status-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
