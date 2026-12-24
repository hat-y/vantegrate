'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useRef, useState } from 'react';
import { DraftModal } from '../ui/DraftModal';
import { useToast } from '@/core/components/ui/Toast';
import { createPermissionSet } from '../../permissions/client';
import type { PermissionSetDto, SetupApiError } from '../../permissions/types';
import { SetupField } from '../ui';
import { setupBtn, setupBtnPrimary, setupInput } from '../ui/controls';
import { API_NAME_MESSAGE, API_NAME_RULE, slugifyApiName } from './permissionSetMeta';

export interface ClonePermissionSetModalProps {
  open: boolean;
  /** The set to copy; omit it for «Nuevo conjunto». */
  source?: PermissionSetDto | null;
  onClose: () => void;
  /** Called with the created set once the toast is shown; the caller opens it. */
  onCreated: (created: PermissionSetDto) => void;
}

const DUPLICATE_MESSAGE = 'Ya existe un conjunto con ese nombre interno. Probá con otro.';

/**
 * «Clonar» (with `source`) and «Nuevo conjunto» (without) share this modal. A clone copies the
 * description and every grant of the source, never its people or groups (same payload as before).
 * Mount it with a `key` per source so each opening starts from the source's values.
 */
export function ClonePermissionSetModal(props: ClonePermissionSetModalProps) {
  if (!props.open) return null;
  return <CloneForm {...props} />;
}

function CloneForm({ source, onClose, onCreated }: ClonePermissionSetModalProps) {
  const { toast } = useToast();
  const isNew = !source;
  const [name, setName] = useState(source ? `Copia de ${source.label}` : '');
  const [apiName, setApiName] = useState(slugifyApiName(name));
  const [description, setDescription] = useState(source?.description ?? '');
  const [apiTouched, setApiTouched] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [initial] = useState(() => JSON.stringify([name, apiName, description]));
  const dirty = JSON.stringify([name, apiName, description]) !== initial;

  const nameError = !name.trim() ? 'Escribí un nombre para el conjunto.' : undefined;
  const apiRuleError = apiName && !API_NAME_RULE.test(apiName) ? API_NAME_MESSAGE : undefined;
  const apiMissing = !apiName ? 'El nombre interno no puede quedar vacío.' : undefined;
  const apiError = duplicate
    ? DUPLICATE_MESSAGE
    : (apiRuleError ?? (apiTouched || nameTouched ? apiMissing : undefined));
  const invalid = Boolean(nameError || apiRuleError || apiMissing);

  const submit = async () => {
    if (busy.current || invalid) return;
    busy.current = true;
    setPending(true);
    setDuplicate(false);
    try {
      const created = await createPermissionSet({
        key: apiName,
        label: name.trim(),
        description: description.trim() || undefined,
        grants: source ? [...source.grants] : [],
      });
      const result: PermissionSetDto = {
        ...created,
        label: created.label || name.trim(),
        grants: Array.isArray(created.grants) ? created.grants : (source?.grants ?? []),
      };
      if (source) {
        toast({
          title: `Clonaste «${source.label}»`,
          description: `La copia «${result.label}» arranca sin personas. Ya la abrimos para que la ajustes.`,
          type: 'success',
        });
      } else {
        toast({
          title: `Creaste «${result.label}»`,
          description: 'Elegí qué puede hacer en «Permisos».',
          type: 'success',
        });
      }
      onCreated(result);
    } catch (err) {
      const e = err as Partial<SetupApiError> | null;
      if (e?.status === 409 && e.code === 'DUPLICATE_PERMISSION_SET') {
        setDuplicate(true);
      } else {
        toast({
          title: userMessage(err, 'No se pudo crear el conjunto. Intentá de nuevo.'),
          type: 'error',
          action: { label: 'Reintentar', onClick: () => void submit() },
        });
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  return (
    <DraftModal
      dirty={dirty}
      onClose={onClose}
      title={isNew ? 'Nuevo conjunto' : `Clonar «${source.label}»`}
      description={
        isNew
          ? 'Un conjunto nuevo, sin permisos ni personas.'
          : 'Se crea un conjunto nuevo con los mismos permisos. El original no cambia.'
      }
      footer={() => (
        <>
          <button type="button" onClick={onClose} className={setupBtn}>
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={invalid || pending}
            className={setupBtnPrimary}
          >
            {isNew ? 'Crear conjunto' : 'Clonar'}
          </button>
        </>
      )}
    >
      <form
        className="space-y-4 py-1"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <SetupField id="ps-clone-name" label="Nombre" error={nameTouched ? nameError : undefined}>
          {(aria) => (
            <input
              {...aria}
              value={name}
              autoComplete="off"
              placeholder={isNew ? 'Por ejemplo, Supervisor de ventas' : undefined}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
                setDuplicate(false);
                if (!apiTouched) setApiName(slugifyApiName(e.target.value));
              }}
              className={setupInput}
            />
          )}
        </SetupField>
        <SetupField
          id="ps-clone-key"
          label="Nombre interno"
          hint="Se arma solo con el nombre y podés cambiarlo. Después no se puede editar."
          error={apiError}
        >
          {(aria) => (
            <input
              {...aria}
              value={apiName}
              autoComplete="off"
              onChange={(e) => {
                setApiTouched(true);
                setDuplicate(false);
                setApiName(e.target.value);
              }}
              className={`${setupInput} font-mono`}
            />
          )}
        </SetupField>
        <SetupField id="ps-clone-desc" label="Descripción">
          {(aria) => (
            <textarea
              {...aria}
              value={description}
              rows={3}
              placeholder="Qué permite este conjunto y a quién está dirigido."
              onChange={(e) => setDescription(e.target.value)}
              className={`${setupInput} h-auto resize-y py-2`}
            />
          )}
        </SetupField>
        <div className="space-y-1 rounded-lg border border-border-subtle bg-surface-alt px-3 py-3 text-sm text-text-main">
          <h3 className="font-semibold">{isNew ? 'Cómo arranca' : 'Qué se copia'}</h3>
          {isNew ? (
            <p>
              <b>Sin permisos</b>: los elegís después. <b>Sin personas ni grupos</b>: lo asignás vos.
            </p>
          ) : (
            <>
              <p>
                <b>Se copia</b> la descripción y todos los permisos del conjunto.
              </p>
              <p className="text-text-muted">
                <b>No se copia</b> a las personas ni los grupos: la copia arranca sin nadie y la
                asignás vos.
              </p>
            </>
          )}
        </div>
      </form>
    </DraftModal>
  );
}
