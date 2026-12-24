'use client';

import React, { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/core/components/ui/Toast';
import { saveOwnDetails } from '@/core/account/client';
import { DetailsFields, focusFirstError } from '@/core/account/DetailsFields';
import { detailErrors, detailsDraft, detailsPatch, sameDetails, type DetailErrors, type DetailsDraft } from '@/core/account/details';
import { setupBtnPrimary } from '@/core/setup/components/ui';

/** «Datos personales» (S13): name, job title and phone. The name is the one of the user menu. */
export function DetailsForm({ initial }: { initial: DetailsDraft }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<DetailErrors>({});
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const canSave = !sameDetails(draft, saved) && !saving;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSave) return;
    const wrong = detailErrors(draft);
    setErrors(wrong);
    setFailed(false);
    if (Object.keys(wrong).length > 0) return focusFirstError(id, wrong);
    setSaving(true);
    try {
      const stored = detailsDraft(await saveOwnDetails(detailsPatch(saved, draft)));
      setSaved(stored);
      // What was typed while it was being saved stays, to be saved next.
      setDraft((now) => ({
        displayName: now.displayName === draft.displayName ? stored.displayName : now.displayName,
        jobTitle: now.jobTitle === draft.jobTitle ? stored.jobTitle : now.jobTitle,
        phone: now.phone === draft.phone ? stored.phone : now.phone,
      }));
      toast({ title: 'Guardamos tus datos', type: 'success' });
      // The (app) layout reads /me on the server: refresh it so the user menu shows the new name.
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
      {failed ? (
        <p role="alert" className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-4 text-sm font-medium text-status-danger">
          No se pudieron guardar tus datos. Lo que escribiste sigue acá: intentá de nuevo.
        </p>
      ) : null}
      <DetailsFields
        id={id}
        own
        draft={draft}
        errors={errors}
        onChange={(patch) => {
          setDraft((d) => ({ ...d, ...patch }));
          setErrors((e) => ({ ...e, ...Object.fromEntries(Object.keys(patch).map((k) => [k, undefined])) }));
        }}
      />
      <div className="-mx-4 flex justify-end border-t border-border-subtle px-4 pt-4 sm:-mx-5 sm:px-5">
        <button type="submit" disabled={!canSave} className={`${setupBtnPrimary} max-sm:w-full`}>
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </form>
  );
}
