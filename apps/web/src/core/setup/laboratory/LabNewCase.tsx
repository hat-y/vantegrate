'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import type { LabReadingDto } from '@vantegrate/api-types';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError } from '@/core/modules/vantios/setup/adminClient';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { setupBtn, setupBtnPrimary, useUnsavedChangesGuard } from '@/core/setup/components/ui';
import { CaseEditor } from './CaseEditor';
import { GROUP_LABEL, othersMoved } from './GroupModal';
import { useCaseDraft, type CaseData, type Values } from './caseDraft';
import { cases, readDocument, readFailure, type ReadFailure } from './api';
import { base64Of, FilePicker } from './document';
import { SETTINGS_HREF } from './section';
import { DATA_FIELDS } from './values';

export type CaseSeed = { file: File; reading: LabReadingDto };

function dataOf(reading: LabReadingDto | null): CaseData {
  const values: Values = Object.fromEntries(
    DATA_FIELDS.map(({ field }) => [field, reading?.fields.find((f) => f.field === field)?.value ?? null]),
  );
  return {
    values,
    lines: reading?.lines ?? [],
    read: reading ? values : null,
    readLines: reading?.lines ?? null,
  };
}

export const UNSAVED = {
  title: '¿Salir sin guardar?',
  message: 'Si salís, los cambios se pierden.',
  confirmLabel: 'Salir',
  cancelLabel: 'Seguir editando',
};

/** A case made by hand, or from a reading that was already paid for. */
export function LabNewCase({
  model,
  seed,
  canRun,
  onSaved,
}: {
  model: string;
  seed: CaseSeed | null;
  canRun: boolean;
  onSaved: (notice: string) => void;
}) {
  const [file, setFile] = useState<File | null>(seed?.file ?? null);
  const [reading, setReading] = useState<LabReadingDto | null>(seed?.reading ?? null);
  const [severe, setSevere] = useState(false);
  const [busy, setBusy] = useState<'read' | 'save' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [readError, setReadError] = useState<ReadFailure | null>(null);
  const [saved, setSaved] = useState(false);
  const draft = useCaseDraft(dataOf(reading));
  const guard = useUnsavedChangesGuard(!saved && (!!file || draft.dirty || severe));

  const choose = (next: File | null) => {
    setFile(next);
    // A reading belongs to its document.
    setReading(null);
    setReadError(null);
    setFailure(null);
    draft.reset();
  };

  const read = async () => {
    if (!file) return;
    setBusy('read');
    setReadError(null);
    try {
      const [result] = await readDocument(file, { model, compare: false });
      if (result && !result.error) setReading(result);
      else setReadError({ text: result?.error ?? 'No se pudo leer el documento.', settings: false });
    } catch (err) {
      setReadError(readFailure(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!file) return;
    setFailure(null);
    const problems = draft.problems();
    draft.setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setBusy('save');
    try {
      const { summary, alsoMoved } = await cases.create({
        base64: await base64Of(file),
        fileName: file.name,
        severe,
        fields: draft.allFields(),
        lines: draft.changedLines() ?? reading?.lines ?? [],
        ...(reading ? { reading: { model: reading.model, fields: reading.fields, lines: reading.lines } } : {}),
      });
      setSaved(true);
      onSaved(`Caso guardado en «${GROUP_LABEL[summary.group]}».${othersMoved(alsoMoved)}`);
    } catch (err) {
      if (err instanceof AdminApiError) draft.setErrors(err.fieldErrors);
      setFailure(userMessage(err, 'No se pudo guardar el caso. Intentá de nuevo.'));
      setBusy(null);
    }
  };

  const preview = (
    <>
      <FilePicker tall file={file} disabled={busy !== null} onChange={choose} />
      {canRun && file && !reading ? (
        <button type="button" className={setupBtn} disabled={busy !== null} aria-busy={busy === 'read'} onClick={() => void read()}>
          {busy === 'read' ? 'Leyendo…' : 'Leer con el modelo de hoy'}
        </button>
      ) : null}
      {readError ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {readError.text}{' '}
          {readError.settings ? (
            <Link href={SETTINGS_HREF} className="font-semibold text-primary underline underline-offset-4">
              Ir a Ajustes
            </Link>
          ) : null}
        </p>
      ) : null}
    </>
  );

  return (
    <>
      <CaseEditor
        draft={draft}
        disabled={busy !== null}
        severe={severe}
        onSevere={setSevere}
        document={preview}
        footer={
          <div className="space-y-2">
            {failure ? (
              <p role="alert" className="text-sm font-medium text-status-danger">
                {failure}
              </p>
            ) : null}
            <button
              type="button"
              className={`${setupBtnPrimary} max-sm:w-full`}
              disabled={!file || busy !== null}
              aria-busy={busy === 'save'}
              onClick={() => void save()}
            >
              {busy === 'save' ? 'Guardando…' : 'Guardar caso'}
            </button>
          </div>
        }
      />
      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        description="Hay cambios sin guardar."
        {...UNSAVED}
        destructive
      />
    </>
  );
}
