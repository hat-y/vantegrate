'use client';

import React, { useId, useState } from 'react';
import type { AssignableUser, PersonDetails } from '@vantegrate/api-types';
import { DetailsFields, focusFirstError } from '@/core/account/DetailsFields';
import { detailErrors, detailsDraft, detailsPatch, sameDetails, type DetailErrors } from '@/core/account/details';
import type { SetupApiError } from '../permissions/types';
import { saveUserDetails } from '../users/client';
import { WindowActions } from './company/WindowActions';
import { DraftModal, useUnsavedChangesGuard } from './ui';

/** «Editar datos» (S13): an administrator writes the name, job title and phone of a person. */
export function EditPersonModal({
  user,
  onClose,
  onSaved,
}: {
  user: AssignableUser;
  onClose: () => void;
  onSaved: (details: PersonDetails) => void;
}) {
  const formId = useId();
  const [stored] = useState(() => detailsDraft(user));
  const [draft, setDraft] = useState(stored);
  const [errors, setErrors] = useState<DetailErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const dirty = !sameDetails(draft, stored);
  useUnsavedChangesGuard(dirty);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (!dirty) return onClose();
    const wrong = detailErrors(draft);
    setErrors(wrong);
    setFailure(null);
    if (Object.keys(wrong).length > 0) return focusFirstError(formId, wrong);
    setPending(true);
    try {
      onSaved(await saveUserDetails(user.id, detailsPatch(stored, draft)));
    } catch (err) {
      setPending(false);
      setFailure(
        (err as SetupApiError).code === 'USER_NOT_FOUND'
          ? 'Esa persona ya no existe.'
          : 'No se pudieron guardar los datos. Lo que escribiste sigue acá: intentá de nuevo.',
      );
    }
  };

  return (
    <DraftModal
      dirty={dirty}
      onClose={pending ? () => {} : onClose}
      title="Editar datos"
      description={`Los datos de ${user.email}. El cambio queda registrado.`}
      footer={(close) => <WindowActions formId={formId} pending={pending} onCancel={close} />}
    >
      <form id={formId} onSubmit={(event) => void submit(event)} className="space-y-4 py-1" noValidate>
        {failure ? (
          <p role="alert" className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger">
            {failure}
          </p>
        ) : null}
        <DetailsFields
          id={formId}
          draft={draft}
          errors={errors}
          onChange={(patch) => {
            setDraft((d) => ({ ...d, ...patch }));
            setErrors((e) => ({ ...e, ...Object.fromEntries(Object.keys(patch).map((k) => [k, undefined])) }));
          }}
        />
      </form>
    </DraftModal>
  );
}
