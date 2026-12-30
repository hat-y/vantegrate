'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabCurrentInstructionsDto, LabPublishRequest, LabTestDetailDto } from '@vantegrate/api-types';
import { useClientBrand } from '@/core/auth/clientBrand';
import Modal from '@/core/components/ui/Modal';
import { userMessage } from '@/core/lib/errors/userError';
import { setupBtn, setupBtnPrimary } from '@/core/setup/components/ui';
import { INSTRUCTIONS_KEY, publications, TESTS_KEY, tests } from './api';
import { RulesChanges } from './RulesChanges';

export const publishedNotice = (name: string) =>
  `«${name}» publicada. Arconte ya lee con estas instrucciones.`;

/** Why what a «Conviene» tried can no longer be published; nothing for any other reason. */
const BLOCKED: Record<string, string> = {
  'in-use': 'Es la que está en uso.',
  'version-changed': 'La versión cambió después de la prueba. Probala de nuevo.',
  'version-deleted': 'La versión que se probó está eliminada.',
  'rules-changed': 'Las instrucciones en uso ya no son las de la prueba. Probá de nuevo.',
  'model-changed': 'El modelo en uso ya no es el de la prueba. Probá de nuevo.',
};

export const blockedText = (reason: string | undefined) => (reason ? BLOCKED[reason] : undefined);

/**
 * The window that confirms what Arconte will read with from now on. It stays open while it is
 * asked, and with why the server refused. Mount it only while it is shown.
 */
export function PublishWindow({
  title,
  confirmLabel,
  body,
  result,
  current,
  next,
  footnote,
  onDone,
  onClose,
}: {
  title: string;
  confirmLabel: string;
  body: LabPublishRequest;
  /** What the test said, over what changes. */
  result?: React.ReactNode;
  /** The rules in force, and the ones that would replace them. */
  current: string;
  next: string;
  footnote?: string;
  /** Not called if the window is gone when the answer arrives. */
  onDone: (now: LabCurrentInstructionsDto) => void;
  onClose: (refused: boolean) => void;
}) {
  const client = useQueryClient();
  const company = useClientBrand()?.name ?? 'tu empresa';
  const publish = useMutation({
    mutationFn: () => publications.publish(body),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: INSTRUCTIONS_KEY }),
        client.invalidateQueries({ queryKey: TESTS_KEY }),
      ]),
  });
  const close = () => {
    if (!publish.isPending) onClose(publish.isError);
  };
  return (
    <Modal
      open
      onClose={close}
      title={title}
      description={`Arconte va a leer así desde la próxima factura de ${company}. Lo que ya leyó no cambia.`}
      size="sm"
      mobileSheet
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={setupBtn} disabled={publish.isPending} onClick={close}>
            Cancelar
          </button>
          <button
            type="button"
            className={setupBtnPrimary}
            disabled={publish.isPending}
            aria-busy={publish.isPending}
            onClick={() => publish.mutate(undefined, { onSuccess: onDone })}
          >
            {confirmLabel}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm text-text-main">
        {result}
        <RulesChanges current={current} tried={next} />
        {footnote ? <p>{footnote}</p> : null}
        {publish.error ? (
          <p role="alert" className="font-medium text-status-danger">
            {userMessage(publish.error, 'No se pudo publicar. Intentá de nuevo.')}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/** «Publicar en Arconte», in the head of the result of a test that allows it. */
export function PublishTest({ testId, onPublished }: { testId: string; onPublished: (notice: string) => void }) {
  const client = useQueryClient();
  const [asking, setAsking] = useState<LabTestDetailDto | null>(null);
  // The same entry the result reads: it is not asked twice.
  const detail = useQuery({ queryKey: [...TESTS_KEY, testId], queryFn: () => tests.get(testId), retry: false });
  const canPublish = !!detail.data?.publish?.canPublish && !!detail.data.instructionsRules;
  const name = asking?.summary.instructions?.name;
  return (
    <>
      {canPublish ? (
        <button type="button" className={setupBtnPrimary} onClick={() => setAsking(detail.data!)}>
          Publicar en Arconte
        </button>
      ) : null}
      {asking ? (
        <PublishWindow
          title={`¿Publicar «${name}» en Arconte?`}
          confirmLabel="Publicar"
          body={{ testId }}
          result={
            <p>
              <strong>Conviene:</strong>
              {` en ${asking.comparable} facturas gana ${asking.won} y ${
                asking.lost === 0 ? 'no pierde ninguna' : `pierde ${asking.lost}`
              }.`}
            </p>
          }
          current={asking.instructionsRules!.current}
          next={asking.instructionsRules!.tried}
          footnote="Podés volver a las anteriores cuando quieras."
          onDone={(now) => onPublished(publishedNotice(now.name ?? name!))}
          onClose={(refused) => {
            setAsking(null);
            // What refused it has to be seen under the window too.
            if (refused) void client.invalidateQueries({ queryKey: TESTS_KEY });
          }}
        />
      ) : null}
    </>
  );
}
