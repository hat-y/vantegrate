'use client';

import React, { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_LAB_CASE_DOCUMENTS } from './limits';
import type { LabCaseCandidateDto } from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { userMessage } from '@/core/lib/errors/userError';
import { DOCUMENT_TYPE_LABEL } from '@/core/modules/arconte/lib/contract';
import { formatMoney, isoToDmy } from '@/core/modules/arconte/lib/format';
import { SetupSearch, setupBtn, setupBtnPrimary } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { CASES_KEY, cases } from './api';
import { othersMoved } from './GroupModal';

const titleOf = (d: LabCaseCandidateDto) => d.supplierName || d.fileName;

function detailOf(d: LabCaseCandidateDto): string {
  const number = [d.pointOfSale, d.documentNumber].filter(Boolean).join('-');
  const voucher = [d.documentType ? (DOCUMENT_TYPE_LABEL[d.documentType] ?? d.documentType) : null, d.letter, number]
    .filter(Boolean)
    .join(' ');
  return [voucher, isoToDmy(d.issueDate), formatMoney(d.totalAmount, d.currency)].filter(Boolean).join(' · ');
}

/** Approved documents of Arconte that become cases. */
export function FromDocumentsModal({ onClose }: { onClose: () => void }) {
  const id = useId();
  const client = useQueryClient();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    const later = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(later);
  }, [typed]);
  const found = useQuery({ queryKey: [...CASES_KEY, 'documents', q], queryFn: () => cases.documents(q), retry: false });
  const save = useMutation({
    mutationFn: () => cases.fromDocuments([...picked.keys()]),
    onSuccess: () => client.invalidateQueries({ queryKey: CASES_KEY }),
  });
  const done = save.data;
  const full = picked.size >= MAX_LAB_CASE_DOCUMENTS;

  const toggle = (d: LabCaseCandidateDto, on: boolean) =>
    setPicked((current) => {
      const next = new Map(current);
      if (on) next.set(d.id, titleOf(d));
      else next.delete(d.id);
      return next;
    });

  return (
    <Modal
      open
      onClose={onClose}
      title="Desde Arconte"
      description={`Elegí hasta ${MAX_LAB_CASE_DOCUMENTS} documentos aprobados.`}
      mobileSheet
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2 max-sm:[&>button]:flex-1">
          {done ? (
            <button type="button" className={setupBtnPrimary} onClick={onClose}>
              Listo
            </button>
          ) : (
            <>
              <span role="status" className="mr-auto text-sm text-text-muted max-sm:basis-full">
                {picked.size === 1 ? '1 elegido' : `${picked.size} elegidos`}
              </span>
              <button type="button" className={setupBtn} onClick={onClose}>
                Cancelar
              </button>
              <button
                type="button"
                className={setupBtnPrimary}
                disabled={picked.size === 0 || save.isPending}
                aria-busy={save.isPending}
                onClick={() => save.mutate()}
              >
                {save.isPending ? 'Guardando…' : 'Guardar como casos'}
              </button>
            </>
          )}
        </div>
      }
    >
      {done ? (
        <div className="space-y-3 text-sm text-text-main">
          <p role="status">{`${done.created === 1 ? 'Se guardó 1 caso.' : `Se guardaron ${done.created} casos.`}${othersMoved(done.alsoMoved)}`}</p>
          {done.skipped.length > 0 ? (
            <ul className="space-y-1">
              {done.skipped.map((s) => (
                <li key={s.documentId} className="[overflow-wrap:anywhere]">
                  {`${picked.get(s.documentId) ?? 'Un documento'}: ${s.reason}`}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          <SetupSearch id={`${id}-q`} label="Buscar un documento" placeholder="Proveedor, número o archivo" value={typed} onChange={setTyped} />
          {save.error ? (
            <p role="alert" className="text-sm font-medium text-status-danger">
              {userMessage(save.error, 'No se pudieron guardar los casos. Intentá de nuevo.')}
            </p>
          ) : null}
          {found.isError ? (
            <LoadFailure
              message={userMessage(found.error, 'No se pudieron cargar los documentos.')}
              busy={found.isFetching}
              onRetry={() => void found.refetch()}
            />
          ) : !found.data ? (
            <p aria-busy="true" className="text-sm text-text-muted">
              Cargando…
            </p>
          ) : found.data.documents.length === 0 ? (
            <p className="text-sm text-text-muted">No hay documentos para traer.</p>
          ) : (
            <ul className="divide-y divide-border-subtle">
              {found.data.documents.map((d) => (
                <li key={d.id}>
                  <label className="flex min-h-11 items-center gap-3 py-2">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-primary"
                      checked={picked.has(d.id)}
                      disabled={(full && !picked.has(d.id)) || save.isPending}
                      onChange={(e) => toggle(d, e.target.checked)}
                    />
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
                      <span className="block font-semibold text-text-main">{titleOf(d)}</span>
                      <span className="block text-text-muted">{detailOf(d)}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
