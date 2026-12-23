'use client';

/**
 * Setup → Arconte: the three pages of settings (canales, lectura, alertas), all of them views of
 * `GET`/`PUT /api/v1/arconte/settings`. A save sends only the members the person changed; the API
 * answers every wrong member as `errors[]` with a JSON pointer (`/timeoutSec`, `/features/Alerts`)
 * and the Spanish message, shown under the field. Writing them needs
 * `tool.arconte-settings:execute`, not only `setup:manage`; without it (the route's `canManage`
 * false, the grant missing from `/me`, or a 403 on save) the page is read-only. The route mounts it
 * with `key={view}`, so each page starts with no pending edits.
 */

import { userMessage } from '@/core/lib/errors/userError';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { ARCONTE_SETTINGS_GRANT } from '@/core/setup/permissions/featureCatalog';
import {
  SaveBar,
  SetupColumns,
  SetupPageHeader,
  setupBtn,
  useUnsavedChangesGuard,
} from '@/core/setup/components/ui';
import type { SetupItem, SetupSection as SetupSectionDef } from '@/core/setup/types';
import { ArconteRequestError, arconteDocuments, type FieldProblem } from '../lib/client';
import type { ArconteSettings } from '../lib/contract';

import type { ArconteSetupView } from '../lib/setupViews';
import { AlertasView } from '../setup/AlertasView';
import { CanalesView } from '../setup/CanalesView';
import { LecturaView } from '../setup/LecturaView';
import { AlertasAside, CanalesAside, LecturaAside } from '../setup/boxes';
import { NO_EDITS, bodyOf, isDirty, type Edits } from '../setup/editor';
import PermissionsUnavailable from './PermissionsUnavailable';

export { ARCONTE_SETUP_VIEWS, isArconteSetupView, type ArconteSetupView } from '../lib/setupViews';

const SETTINGS_KEY = ['arconte', 'settings'] as const;

/** Each page with the JSON pointers its fields show a message for. */
const VIEWS = {
  canales: {
    Fields: CanalesView,
    Aside: CanalesAside,
    pointers: [
      '/features/WhatsAppIntake',
      '/features/WhatsAppReply',
      '/features/EmailIntake',
      '/defaultDays',
      '/defaultExportFormat',
      '/manualMinutes',
    ],
  },
  lectura: {
    Fields: LecturaView,
    Aside: LecturaAside,
    pointers: [
      '/confidenceThreshold',
      '/timeoutSec',
      '/fiscalFormats',
      '/features/AutoApprove',
      '/features/Reread',
      '/features/Agreement',
      '/features/ConfirmReading',
      '/features/Duplicates',
      '/features/FiscalCode',
    ],
  },
  alertas: {
    Fields: AlertasView,
    Aside: AlertasAside,
    pointers: ['/features/Alerts', '/amountPercent', '/pricePercent', '/oldDays', '/dueSoonDays'],
  },
};

export interface ArconteSetupPageProps {
  view: ArconteSetupView;
  section: SetupSectionDef;
  item: SetupItem;
  /** The route lets the person into Setup; the page also asks `tool.arconte-settings:execute`. */
  canManage: boolean;
}

export default function ArconteSetupPage({ view, section, item, canManage }: ArconteSetupPageProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const settings = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: ({ signal }) => arconteDocuments.settings(signal),
    retry: false,
  });
  const [edits, setEdits] = useState<Edits>(NO_EDITS);
  const [problems, setProblems] = useState<FieldProblem[]>([]);
  const [denied, setDenied] = useState(false);
  const { permissions, error: permissionsError } = useEffectivePermissions();
  const holdsSettingsGrant = !permissionsError && permissions.has(ARCONTE_SETTINGS_GRANT);
  const readOnly = !canManage || !holdsSettingsGrant || denied;

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => arconteDocuments.saveSettings(body),
    onSuccess: (saved) => {
      queryClient.setQueryData(SETTINGS_KEY, saved);
      setEdits(NO_EDITS);
      setProblems([]);
      toast({ title: 'Configuración guardada', description: item.LABEL, type: 'success' });
    },
    onError: (err: unknown) => {
      if (err instanceof ArconteRequestError && err.status === 403) {
        setDenied(true);
        return;
      }
      if (err instanceof ArconteRequestError && err.fields.length) {
        setProblems(err.fields);
        toast({ title: 'Revisá los campos marcados', description: 'No se guardó nada.', type: 'error' });
        return;
      }
      toast({
        title: 'No se pudo guardar',
        description: userMessage(err, 'Revisá tu conexión e intentá de nuevo.'),
        type: 'error',
      });
    },
  });

  const data: ArconteSettings | undefined = settings.data;
  const dirty = isDirty(edits);
  const guard = useUnsavedChangesGuard(dirty && !readOnly);

  const errorAt = (pointer: string): string | undefined => problems.find((p) => p.pointer === pointer)?.detail;

  function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!dirty || readOnly || save.isPending) return;
    setProblems([]);
    save.mutate(bodyOf(edits));
  }

  function discard() {
    setEdits(NO_EDITS);
    setProblems([]);
  }

  const { Fields, Aside, pointers } = VIEWS[view];
  // Messages that no field of this page shows are listed apart, so none gets lost.
  const loose = problems.filter((p) => !pointers.includes(p.pointer));

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: section.LABEL },
          { label: item.LABEL },
        ]}
        title={item.LABEL}
        description={item.DESCRIPTION}
      />

      {permissionsError ? <PermissionsUnavailable /> : null}

      {readOnly && !permissionsError ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border border-status-info/30 bg-status-info-soft p-3 text-sm text-status-info"
        >
          <Info className="mt-0.5 size-4 flex-none" aria-hidden="true" />
          <span>
            Solo lectura. Podés ver los valores, y cambiarlos lo hace quien administra la configuración.
          </span>
        </div>
      ) : null}

      {settings.isPending ? (
        <p role="status" className="text-sm text-text-muted">
          Cargando configuración…
        </p>
      ) : settings.isError && !data ? (
        <div role="alert" className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-5 text-sm text-status-danger">
          <p>{userMessage(settings.error, 'No se pudo cargar la configuración.')}</p>
          <button type="button" className={`${setupBtn} mt-3`} onClick={() => void settings.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        <form
          noValidate
          autoComplete="off"
          onSubmit={onSubmit}
          aria-label={item.LABEL}
          className="space-y-6"
        >
          <SetupColumns aside={<Aside />}>
            <Fields editor={{ settings: data!, edits, setEdits, readOnly, errorAt }} />
          </SetupColumns>
          <SaveBar dirty={dirty && !readOnly} saving={save.isPending} onDiscard={discard} />
        </form>
      )}

      {loose.length ? (
        <ul
          role="alert"
          className="space-y-1 rounded-xl border border-status-danger/40 bg-status-danger-soft p-4 text-sm text-status-danger"
        >
          {loose.map((p) => (
            <li key={p.pointer}>{p.detail}</li>
          ))}
        </ul>
      ) : null}

      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        title="¿Salir sin guardar?"
        description={`Cambiaste «${item.LABEL}» y todavía no lo guardaste.`}
        message="Si salís ahora, se pierden los cambios."
        confirmLabel="Salir sin guardar"
        cancelLabel="Seguir editando"
      />
    </div>
  );
}
