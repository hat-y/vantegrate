'use client';

import React, { useId, useState } from 'react';
import type { CompanyProfileDto } from '@vantegrate/api-types';
import { companyLogoSrc, updateCompanyProfile } from '../../company/client';
import { DraftModal } from '../emailMailboxes/DraftModal';
import { SetupField, setupInput, useUnsavedChangesGuard } from '../ui';
import { LoginPreview } from './LoginPreview';
import { timezoneOptions, toDraft, toPayload, type FieldSpec } from './profile';
import { useSaveProfile } from './useSaveProfile';
import { WindowActions } from './WindowActions';

/** Window of one field of the profile. An unchanged value closes without sending. */
export function FieldModal({
  field,
  profile,
  onClose,
}: {
  field: FieldSpec;
  profile: CompanyProfileDto;
  onClose: () => void;
}) {
  const formId = useId();
  const stored = toDraft(profile)[field.id];
  const [value, setValue] = useState(stored);
  const { pending, fieldErrors, setFieldErrors, save } = useSaveProfile(onClose);
  const dirty = value !== stored;
  useUnsavedChangesGuard(dirty);

  const change = (next: string) => {
    setValue(next);
    setFieldErrors({});
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (!dirty) return onClose();
    if (field.id === 'displayName' && !value.trim()) {
      setFieldErrors({ displayName: 'El nombre visible es obligatorio.' });
      return;
    }
    save(() => updateCompanyProfile(toPayload({ ...toDraft(profile), [field.id]: value })));
  };

  return (
    <DraftModal
      dirty={dirty}
      onClose={onClose}
      title={field.title}
      description={field.description}
      footer={(close) => <WindowActions formId={formId} pending={pending} onCancel={close} />}
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4 py-1">
        <SetupField id={`${formId}-value`} label={field.label} error={fieldErrors[field.id]}>
          {(aria) =>
            field.id === 'timezone' ? (
              <select
                {...aria}
                value={value}
                disabled={pending}
                onChange={(event) => change(event.target.value)}
                className={setupInput}
              >
                {timezoneOptions(stored).map((zone) => (
                  <option key={zone.value} value={zone.value}>
                    {zone.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                {...aria}
                type={field.type ?? 'text'}
                maxLength={field.maxLength}
                value={value}
                disabled={pending}
                placeholder={field.placeholder}
                onChange={(event) => change(event.target.value)}
                className={setupInput}
              />
            )
          }
        </SetupField>
        {field.id === 'displayName' ? (
          <LoginPreview name={value.trim() || profile.displayName} logoSrc={companyLogoSrc(profile)} />
        ) : null}
      </form>
    </DraftModal>
  );
}
