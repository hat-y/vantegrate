'use client';

/**
 * Setup → Arconte: one page per section of the mockup (design/arconte-os/04-setup.html), all of
 * them views of `GET`/`PUT /api/v1/arconte/settings`. A save sends only the members of its own
 * view; the API answers every wrong member as `errors[]` with a JSON pointer (`/timeoutSec`,
 * `/features/Alerts`) and the Spanish message, shown under the field. Writing
 * them needs `tool.arconte-settings:execute`, not only `setup:manage`; without it (the route's
 * `canManage` false, the grant missing from `/me`, or a 403 on save) the page is read-only.
 * The route mounts it with `key={view}`, so each page of the section starts with no pending edits.
 */

import { userMessage } from '@/core/lib/errors/userError';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useToast } from '@/core/components/ui/Toast';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { ARCONTE_SETTINGS_GRANT } from '@/core/setup/permissions/featureCatalog';
import {
  SaveBar,
  SetupField,
  SetupPageHeader,
  SetupSection,
  SwitchRow,
  setupBtn,
  setupInput,
} from '@/core/setup/components/ui';
import type { SetupItem, SetupSection as SetupSectionDef } from '@/core/setup/types';
import { ArconteRequestError, arconteDocuments, type FieldProblem } from '../lib/client';
import { EXPORT_FORMATS, PERIODS, type ArconteSettings } from '../lib/contract';

import type { ArconteSetupView } from '../lib/setupViews';
import PermissionsUnavailable from './PermissionsUnavailable';

export { ARCONTE_SETUP_VIEWS, isArconteSetupView, type ArconteSetupView } from '../lib/setupViews';

const SETTINGS_KEY = ['arconte', 'settings'] as const;

type NumberKey =
  | 'confidenceThreshold'
  | 'timeoutSec'
  | 'amountPercent'
  | 'pricePercent'
  | 'oldDays'
  | 'dueSoonDays'
  | 'manualMinutes';

const NUMBER: Record<NumberKey, { label: string; hint: string }> = {
  confidenceThreshold: {
    label: 'Umbral de confianza (%)',
    hint: 'Por debajo de esto, un valor se considera dudoso. Entre 50 y 100.',
  },
  timeoutSec: {
    label: 'Tiempo máximo de espera (s)',
    hint: 'Espera máxima de cada lectura. Entre 10 y 600.',
  },
  amountPercent: {
    label: 'Total por encima del promedio del proveedor (%)',
    hint: 'Entre 5 y 500.',
  },
  pricePercent: { label: 'Aumento del precio unitario (%)', hint: 'Entre 1 y 500.' },
  oldDays: { label: 'Días para considerar un documento antiguo', hint: 'Entre 30 y 3650.' },
  dueSoonDays: {
    label: 'Días de anticipación para avisar un vencimiento',
    hint: 'Entre 1 y 60.',
  },
  manualMinutes: {
    label: 'Minutos que lleva cargar un documento a mano',
    hint: 'Con esto la pestaña Estadísticas estima las horas ahorradas. Entre 1 y 120.',
  },
};

interface SwitchDef {
  name: string;
  label: string;
  hint: string;
}

const sw = (name: string, label: string, hint: string): SwitchDef => ({ name, label, hint });

const CHANNEL_SWITCHES = [
  sw(
    'WhatsAppIntake',
    'WhatsApp: tomar los archivos que llegan',
    'Cada PDF o foto que un contacto manda a la línea de la consola entra como documento. Arranca apagado.',
  ),
  sw(
    'WhatsAppReply',
    'WhatsApp: responder con el resultado',
    'Al terminar la lectura, Arconte contesta en el mismo chat qué leyó y si quedó aprobado o espera a una persona. Arranca apagado.',
  ),
  sw(
    'EmailIntake',
    'Correo: tomar los adjuntos que llegan',
    'Cada PDF o imagen enviado a la casilla de Arconte entra como documento. Arranca apagado.',
  ),
];

const READING_SWITCHES = [
  sw(
    'AutoApprove',
    'Aprobar solo lo que pasa todos los controles',
    'Apagado: lo que pasa todo queda como Validado hasta que una persona lo apruebe.',
  ),
  sw(
    'Reread',
    'Releer lo que no cierra',
    'Antes de pedir una persona, el documento se lee por segunda vez con lo que falló a la vista. Cuesta una lectura más, solo para esos documentos.',
  ),
  sw(
    'Agreement',
    'Confiar en un dato dudoso cuando dos lecturas coinciden',
    'Apagado: un valor con poca confianza siempre va a una persona, aunque la segunda lectura diga lo mismo.',
  ),
  sw(
    'ConfirmReading',
    'Leer dos veces lo que no tiene código fiscal',
    'Un documento sin QR fiscal que lo respalde se lee de nuevo y se comparan número, punto de venta, fecha, CUIT y total. Cualquier diferencia va a una persona.',
  ),
  sw(
    'Duplicates',
    'Detectar duplicados',
    'Un documento con el mismo CUIT, tipo, punto de venta y número que otro va a una persona.',
  ),
];

const FISCAL_SWITCH = sw(
  'FiscalCode',
  'Cruzar con el código del documento',
  'El código legible por máquina (en Argentina, el QR de ARCA) se compara con lo leído.',
);
const ALERTS_SWITCH = sw(
  'Alerts',
  'Alertas sobre lo leído',
  'Apagadas, no se generan ni se cuentan en Estadísticas.',
);

/** What a save of each view sends. */
const VIEW_MEMBERS: Record<ArconteSetupView, string[]> = {
  canales: ['features'],
  fiscal: ['features', 'fiscalFormats'],
  lectura: ['features', 'confidenceThreshold', 'timeoutSec'],
  alertas: ['features', 'amountPercent', 'pricePercent', 'oldDays', 'dueSoonDays'],
  pantallas: ['defaultDays', 'defaultExportFormat', 'manualMinutes'],
};

const FISCAL_FORMAT_LABEL: Record<string, string> = { AR: 'Argentina · QR de ARCA (RG 4892/2020)' };

/** What the person changed and has not saved yet. */
interface Edits {
  features: Record<string, boolean>;
  numbers: Partial<Record<NumberKey, string>>;
  fiscalFormats?: string[];
  defaultDays?: number;
  defaultExportFormat?: string;
}

const NO_EDITS: Edits = { features: {}, numbers: {} };

function isDirty(e: Edits): boolean {
  return (
    Object.keys(e.features).length > 0 ||
    Object.keys(e.numbers).length > 0 ||
    e.fiscalFormats !== undefined ||
    e.defaultDays !== undefined ||
    e.defaultExportFormat !== undefined
  );
}

/** A whole number is sent as a number; anything else as typed, so the API answers its own message. */
function integerOrText(text: string): number | string {
  const t = text.trim();
  return /^-?\d+$/.test(t) ? Number(t) : t;
}

function bodyOf(view: ArconteSetupView, e: Edits): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const allowed = new Set(VIEW_MEMBERS[view]);
  if (allowed.has('features') && Object.keys(e.features).length) body.features = e.features;
  for (const [name, value] of Object.entries(e.numbers)) {
    if (allowed.has(name) && value !== undefined) body[name] = integerOrText(value);
  }
  if (allowed.has('fiscalFormats') && e.fiscalFormats !== undefined) body.fiscalFormats = e.fiscalFormats;
  if (allowed.has('defaultDays') && e.defaultDays !== undefined) body.defaultDays = e.defaultDays;
  if (allowed.has('defaultExportFormat') && e.defaultExportFormat !== undefined) {
    body.defaultExportFormat = e.defaultExportFormat;
  }
  return body;
}

function ErrorText({ text }: { text: string | undefined }) {
  return text ? (
    <p role="alert" className="text-sm font-medium text-status-danger">
      {text}
    </p>
  ) : null;
}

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

  // Pointers that a field of this view displays; the rest are listed apart so none gets lost.
  const shown = new Set<string>();
  const errorAt = (pointer: string): string | undefined => {
    shown.add(pointer);
    return problems.find((p) => p.pointer === pointer)?.detail;
  };

  const featureOn = (name: string): boolean => edits.features[name] ?? data?.features[name] ?? false;
  const setFeature = (name: string, on: boolean) =>
    setEdits((e) => ({ ...e, features: { ...e.features, [name]: on } }));
  const numberText = (name: NumberKey): string => edits.numbers[name] ?? String(data?.[name] ?? '');
  const setNumber = (name: NumberKey, text: string) =>
    setEdits((e) => ({ ...e, numbers: { ...e.numbers, [name]: text } }));

  function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!dirty || readOnly || save.isPending) return;
    setProblems([]);
    save.mutate(bodyOf(view, edits));
  }

  function discard() {
    setEdits(NO_EDITS);
    setProblems([]);
  }

  function renderSwitch(def: SwitchDef) {
    return (
      <SwitchRow
        key={def.name}
        id={`arconte-${def.name}`}
        label={def.label}
        hint={def.hint}
        error={errorAt(`/features/${def.name}`)}
        checked={featureOn(def.name)}
        disabled={readOnly}
        onChange={(on) => setFeature(def.name, on)}
      />
    );
  }

  function renderNumber(name: NumberKey) {
    const def = NUMBER[name];
    return (
      <SetupField
        key={name}
        id={`arconte-${name}`}
        label={def.label}
        hint={def.hint}
        error={errorAt(`/${name}`)}
      >
        {(aria) => (
          <input
            {...aria}
            type="number"
            inputMode="numeric"
            step={1}
            value={numberText(name)}
            disabled={readOnly}
            onChange={(ev) => setNumber(name, ev.target.value)}
            className={setupInput}
          />
        )}
      </SetupField>
    );
  }

  function renderSelect(
    id: string,
    label: string,
    value: string | number,
    pointer: string,
    options: { value: string | number; label: string }[],
    onChange: (v: string) => void,
  ) {
    return (
      <SetupField id={id} label={label} error={errorAt(pointer)}>
        {(aria) => (
          <select
            {...aria}
            value={value}
            disabled={readOnly}
            onChange={(ev) => onChange(ev.target.value)}
            className={setupInput}
          >
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </SetupField>
    );
  }

  function body(s: ArconteSettings) {
    switch (view) {
      case 'canales':
        return (
          <SetupSection id="arconte-canales" title="Por dónde entran" hint="Prendé solo los canales que usa tu equipo.">
            <div>
              <div className="flex items-center justify-between gap-4 pb-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-text-main">Subida manual</p>
                  <p className="text-sm text-text-muted">
                    Se arrastran PDF o imágenes en la Mesa de entrada. No se puede apagar.
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-muted">
                  Siempre activo
                </span>
              </div>
              <div className="border-t border-border-subtle">{CHANNEL_SWITCHES.map((d) => renderSwitch(d))}</div>
            </div>
          </SetupSection>
        );
      case 'fiscal': {
        const formats = edits.fiscalFormats ?? s.fiscalFormats;
        return (
          <SetupSection
            id="arconte-fiscal"
            title="Cruce con el comprobante"
            hint="Compara el código fiscal impreso con los datos que se leyeron."
          >
            <div>{renderSwitch(FISCAL_SWITCH)}</div>
            <fieldset
              className="border-t border-border-subtle pt-4"
              disabled={readOnly || !featureOn('FiscalCode')}
              aria-describedby={featureOn('FiscalCode') ? undefined : 'arconte-fiscal-formats-reason'}
            >
              <legend className="float-left mb-1 w-full text-sm font-semibold text-text-main">Formatos que se cruzan</legend>
              {featureOn('FiscalCode') ? null : (
                <p id="arconte-fiscal-formats-reason" className="clear-both text-sm text-text-muted">
                  Está deshabilitado porque «{FISCAL_SWITCH.label}» está apagado. Activalo arriba para elegir los
                  formatos.
                </p>
              )}
              {Object.keys(FISCAL_FORMAT_LABEL).map((code) => (
                <label key={code} className="clear-both flex min-h-11 items-center gap-2 text-sm text-text-main sm:min-h-9">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={formats.includes(code)}
                    onChange={(ev) =>
                      setEdits((e) => ({
                        ...e,
                        fiscalFormats: ev.target.checked
                          ? [...new Set([...formats, code])]
                          : formats.filter((c) => c !== code),
                      }))
                    }
                  />
                  {FISCAL_FORMAT_LABEL[code]}
                </label>
              ))}
              <ErrorText text={errorAt('/fiscalFormats')} />
            </fieldset>
          </SetupSection>
        );
      }
      case 'lectura':
        return (
          <>
            <SetupSection id="arconte-limites" title="Límites de la lectura" hint="Cuándo se duda de un dato y cuánto se espera.">
              <div className="grid gap-5 sm:grid-cols-2">
                {renderNumber('confidenceThreshold')}
                {renderNumber('timeoutSec')}
              </div>
            </SetupSection>
            <SetupSection id="arconte-controles" title="Controles y aprobación" hint="Qué se revisa antes de aprobar un documento.">
              <div>{READING_SWITCHES.map((d) => renderSwitch(d))}</div>
            </SetupSection>
          </>
        );
      case 'alertas':
        return (
          <>
            <SetupSection id="arconte-alertas" title="Alertas">
              <div>{renderSwitch(ALERTS_SWITCH)}</div>
            </SetupSection>
            <SetupSection id="arconte-umbrales" title="Cuándo avisar" hint="A partir de estos valores se genera la alerta.">
              <div className="grid gap-5 sm:grid-cols-2">
                {renderNumber('amountPercent')}
                {renderNumber('pricePercent')}
                {renderNumber('oldDays')}
                {renderNumber('dueSoonDays')}
              </div>
            </SetupSection>
          </>
        );
      case 'pantallas':
        return (
          <SetupSection id="arconte-pantallas" title="Estadísticas y exportación" hint="Lo que se ofrece al abrir cada pantalla.">
            <div className="grid gap-5 sm:grid-cols-2">
            {renderSelect(
              'arconte-defaultDays',
              'Período que se muestra al abrir',
              edits.defaultDays ?? s.defaultDays,
              '/defaultDays',
              PERIODS.map((p) => ({ value: p.days, label: p.label })),
              (v) => setEdits((e) => ({ ...e, defaultDays: Number(v) })),
            )}
            {renderSelect(
              'arconte-defaultExportFormat',
              'Formato de exportación que se ofrece primero',
              edits.defaultExportFormat ?? s.defaultExportFormat,
              '/defaultExportFormat',
              EXPORT_FORMATS.map((f) => ({ value: f.api, label: `${f.label} (${f.ext})` })),
              (v) => setEdits((e) => ({ ...e, defaultExportFormat: v })),
            )}
            {renderNumber('manualMinutes')}
            </div>
          </SetupSection>
        );
    }
  }

  const content = data ? body(data) : null;
  const loose = problems.filter((p) => !shown.has(p.pointer));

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
          {content}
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
    </div>
  );
}
