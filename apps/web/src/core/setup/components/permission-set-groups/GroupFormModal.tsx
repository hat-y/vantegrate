'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useRef, useState } from 'react';
import { DraftModal } from '../ui/DraftModal';
import { useToast } from '@/core/components/ui/Toast';
import { createPermissionSetGroup } from '../../permissions/client';
import { fieldErrorFor } from '../../permissions/types';
import type { PermissionSetGroupDto } from '../../permissions/types';
import { DefaultAppSelect } from '../DefaultAppSelect';
import { SetupField, setupBtn, setupBtnPrimary, setupInput } from '../ui';

const KEY_MAX = 40;

function slugifyKey(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, KEY_MAX);
}

/** `<key>_clone`, then `_clone2`…, always within the length of a group key. */
function cloneKeyOf(base: string, taken: ReadonlySet<string>): string {
  let candidate = `${base}_clone`.slice(0, KEY_MAX);
  for (let n = 2; taken.has(candidate); n += 1) {
    const suffix = `_clone${n}`;
    candidate = `${base.slice(0, Math.max(1, KEY_MAX - suffix.length))}${suffix}`;
  }
  return candidate;
}

export interface GroupFormModalProps {
  /** The group to copy; omit it for «Nuevo grupo». */
  source?: PermissionSetGroupDto | null;
  takenKeys: ReadonlyArray<string>;
  onClose: () => void;
  /** Called with the created group once the toast is shown; the caller opens it. */
  onCreated: (created: PermissionSetGroupDto) => void;
}

/**
 * «Nuevo grupo» and «Clonar», with the same fields and words as the modal of the sets. A clone copies
 * the included sets and the starting app, never the people nor the exceptions. Mount it with a `key`
 * per source so each opening starts from the source's values.
 */
export function GroupFormModal({ source, takenKeys, onClose, onCreated }: GroupFormModalProps) {
  const { toast } = useToast();
  const [name, setName] = useState(source ? `Copia de ${source.label}` : '');
  const [apiName, setApiName] = useState(source ? cloneKeyOf(source.key, new Set(takenKeys)) : '');
  const [apiTouched, setApiTouched] = useState(Boolean(source));
  const [description, setDescription] = useState(source?.description ?? '');
  const [app, setApp] = useState<string | null>(source?.defaultAppSlug ?? null);
  const [appError, setAppError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const setKeys = source?.componentSets.map((c) => c.key) ?? [];
  const invalid = !name.trim() || !apiName;
  const [initial] = useState(() => JSON.stringify([name, apiName, description, app]));
  const dirty = JSON.stringify([name, apiName, description, app]) !== initial;

  const submit = async () => {
    if (busy.current || invalid) return;
    busy.current = true;
    setPending(true);
    setAppError(null);
    try {
      const created = await createPermissionSetGroup({
        key: apiName,
        label: name,
        description: description.trim() || null,
        initialSets: setKeys,
        ...(app ? { defaultAppSlug: app } : {}),
      });
      toast({
        title: source ? `Clonaste el grupo «${created.label ?? name}».` : `Creaste el grupo «${created.label ?? name}».`,
        type: 'success',
      });
      onCreated(created);
    } catch (err) {
      const pointer = fieldErrorFor(err, '/defaultAppSlug');
      if (pointer) setAppError(pointer);
      else {
        toast({ title: userMessage(err, 'No se pudo crear el grupo. Intentá de nuevo.'), type: 'error' });
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  return (
    <DraftModal
      dirty={dirty && !pending}
      onClose={pending ? () => {} : onClose}
      title={source ? `Clonar «${source.label}»` : 'Nuevo grupo'}
      description={
        source
          ? `Se copia con sus conjuntos (${setKeys.length}). No se copian las personas ni las excepciones.`
          : 'Los conjuntos y las excepciones los agregás después.'
      }
      footer={() => (
        <>
          <button type="button" onClick={onClose} disabled={pending} className={setupBtn}>
            Cancelar
          </button>
          <button type="button" onClick={() => void submit()} disabled={invalid || pending} className={setupBtnPrimary}>
            {pending ? 'Creando…' : source ? 'Clonar' : 'Crear grupo'}
          </button>
        </>
      )}
    >
      <form
        className="space-y-4 py-1"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <SetupField id="psg-label" label="Nombre">
          {(aria) => (
            <input
              {...aria}
              value={name}
              autoComplete="off"
              placeholder="Equipo de ventas"
              onChange={(event) => {
                setName(event.target.value);
                if (!apiTouched) setApiName(slugifyKey(event.target.value));
              }}
              className={setupInput}
            />
          )}
        </SetupField>
        <SetupField id="psg-desc" label="Descripción">
          {(aria) => (
            <textarea
              {...aria}
              value={description}
              rows={3}
              placeholder="Para quién es este grupo."
              onChange={(event) => setDescription(event.target.value)}
              className={`${setupInput} h-auto resize-y py-2`}
            />
          )}
        </SetupField>
        <DefaultAppSelect id="psg-default-app" value={app} onChange={setApp} disabled={pending} error={appError} />
        <details>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:min-h-6 sm:py-1">
            Nombre interno
          </summary>
          <div className="pt-2">
            <SetupField
              id="psg-key"
              label="Nombre interno"
              hint="Se arma solo con el nombre y podés cambiarlo. Después no se puede editar."
            >
              {(aria) => (
                <input
                  {...aria}
                  value={apiName}
                  autoComplete="off"
                  onChange={(event) => {
                    setApiTouched(true);
                    setApiName(event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''));
                  }}
                  className={`${setupInput} font-mono`}
                />
              )}
            </SetupField>
          </div>
        </details>
      </form>
    </DraftModal>
  );
}
