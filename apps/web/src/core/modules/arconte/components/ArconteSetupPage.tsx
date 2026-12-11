'use client';

/**
 * Setup → Arconte: one page per section of the mockup (design/arconte-os/04-setup.html), all of
 * them views of `GET`/`PUT /api/v1/arconte/settings`. A save sends only the members of its own
 * view; the API answers every wrong member as `errors[]` with a JSON pointer (`/timeoutSec`,
 * `/features/Alerts`) and the Spanish message, shown under the field. Setup itself needs
 * `setup:manage`; without it (`canManage` false, or a 403 on save) the page is read-only.
 * The route mounts it with `key={view}`, so each page of the section starts with no pending edits.
 */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useToast } from '@/core/components/ui/Toast';
import { SetupBreadcrumbs } from '@/core/setup/components/SetupBreadcrumbs';
import { breadcrumbGroupLabel } from '@/core/setup/hierarchy';
import type { SetupItem, SetupSection } from '@/core/setup/types';
import { ArconteRequestError, arconteDocuments, type FieldProblem } from '../lib/client';
import { EXPORT_FORMATS, PERIODS, type ArconteSettings } from '../lib/contract';
import { Btn, FOCUS } from './ui';

export const ARCONTE_SETUP_VIEWS = [
  'canales',
  'fiscal',
  'lectura',
  'alertas',
  'preguntas',
  'pantallas',
] as const;
export type ArconteSetupView = (typeof ARCONTE_SETUP_VIEWS)[number];

export function isArconteSetupView(id: string): id is ArconteSetupView {
  return (ARCONTE_SETUP_VIEWS as readonly string[]).includes(id);
}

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
    hint: 'Espera máxima de la respuesta de cada modelo. Entre 10 y 600.',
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
    'Cada PDF o imagen enviado a la casilla de Arconte entra como documento.',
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
const ASK_SWITCH = sw(
  'Ask',
  'Preguntas en lenguaje natural',
  'El cuadro «Preguntale a Arconte» de Estadísticas.',
);

/** What a save of each view sends. */
const VIEW_MEMBERS: Record<ArconteSetupView, string[]> = {
  canales: ['features'],
  fiscal: ['features', 'fiscalFormats'],
  lectura: ['features', 'readingModels', 'controlModel', 'confidenceThreshold', 'timeoutSec'],
  alertas: ['features', 'amountPercent', 'pricePercent', 'oldDays', 'dueSoonDays'],
  preguntas: ['features'],
  pantallas: ['defaultDays', 'defaultExportFormat', 'manualMinutes'],
};

const FISCAL_FORMAT_LABEL: Record<string, string> = { AR: 'Argentina · QR de ARCA (RG 4892/2020)' };

/** What the person changed and has not saved yet. */
interface Edits {
  features: Record<string, boolean>;
  numbers: Partial<Record<NumberKey, string>>;
  readingModels?: string;
  controlModel?: string;
  fiscalFormats?: string[];
  defaultDays?: number;
  defaultExportFormat?: string;
}

const NO_EDITS: Edits = { features: {}, numbers: {} };

function isDirty(e: Edits): boolean {
  return (
    Object.keys(e.features).length > 0 ||
    Object.keys(e.numbers).length > 0 ||
    e.readingModels !== undefined ||
    e.controlModel !== undefined ||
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
  if (allowed.has('readingModels') && e.readingModels !== undefined) {
    body.readingModels = e.readingModels
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);
  }
  if (allowed.has('controlModel') && e.controlModel !== undefined) body.controlModel = e.controlModel;
  if (allowed.has('fiscalFormats') && e.fiscalFormats !== undefined) body.fiscalFormats = e.fiscalFormats;
  if (allowed.has('defaultDays') && e.defaultDays !== undefined) body.defaultDays = e.defaultDays;
  if (allowed.has('defaultExportFormat') && e.defaultExportFormat !== undefined) {
    body.defaultExportFormat = e.defaultExportFormat;
  }
  return body;
}

const INPUT = 'h-9 rounded-md border bg-surface px-2.5 text-sm disabled:bg-surface-alt';

function ErrorText({ text }: { text: string | undefined }) {
  return text ? (
    <p role="alert" className="text-xs font-medium text-status-danger">
      {text}
    </p>
  ) : null;
}

export interface ArconteSetupPageProps {
  view: ArconteSetupView;
  section: SetupSection;
  item: SetupItem;
  /** Holds `setup:manage`. Setup routes already require it; the page still degrades to read-only. */
  canManage: boolean;
}

export default function ArconteSetupPage({ view, section, item, canManage }: ArconteSetupPageProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: arconteDocuments.settings, retry: false });
  const [edits, setEdits] = useState<Edits>(NO_EDITS);
  const [problems, setProblems] = useState<FieldProblem[]>([]);
  const [denied, setDenied] = useState(false);
  const readOnly = !canManage || denied;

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
        description: err instanceof Error ? err.message : 'Intentá de nuevo.',
        type: 'error',
      });
    },
  });

  const data: ArconteSettings | undefined = settings.data;
  const dirty = isDirty(edits);
  const groupLabel = breadcrumbGroupLabel(section, item.ID);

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

  function renderSwitch(def: SwitchDef, first = false) {
    const on = featureOn(def.name);
    return (
      <div
        key={def.name}
        className={['flex items-start gap-4 px-5 py-4', first ? '' : 'border-t border-border-subtle'].join(' ')}
      >
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-text-main">{def.label}</p>
          <p className="mt-0.5 text-xs leading-4 text-text-muted">{def.hint}</p>
          <ErrorText text={errorAt(`/features/${def.name}`)} />
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={def.label}
          disabled={readOnly}
          onClick={() => setFeature(def.name, !on)}
          className={[
            'inline-flex flex-none items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60',
            FOCUS,
            on ? 'border-primary bg-primary-soft text-primary' : 'border-border-strong bg-surface-alt text-text-muted',
          ].join(' ')}
        >
          <span aria-hidden="true" className={['size-4 rounded-full', on ? 'bg-primary' : 'bg-border-strong'].join(' ')} />
          {on ? 'Activado' : 'Apagado'}
        </button>
      </div>
    );
  }

  function renderNumber(name: NumberKey) {
    const def = NUMBER[name];
    const id = `arconte-${name}`;
    const err = errorAt(`/${name}`);
    return (
      <div key={name} className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="text-sm font-semibold text-text-main">
          {def.label}
        </label>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          step={1}
          value={numberText(name)}
          disabled={readOnly}
          aria-invalid={err ? true : undefined}
          aria-describedby={`${id}-h`}
          onChange={(ev) => setNumber(name, ev.target.value)}
          className={`${INPUT} ${err ? 'border-status-danger' : 'border-border-strong'} ${FOCUS}`}
        />
        <p id={`${id}-h`} className="text-xs leading-4 text-text-muted">
          {def.hint}
        </p>
        <ErrorText text={err} />
      </div>
    );
  }

  function renderText(id: string, label: string, hint: string, value: string, pointer: string, onChange: (v: string) => void) {
    const err = errorAt(pointer);
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="text-sm font-semibold text-text-main">
          {label}
        </label>
        <input
          id={id}
          type="text"
          value={value}
          disabled={readOnly}
          aria-invalid={err ? true : undefined}
          onChange={(ev) => onChange(ev.target.value)}
          className={`${INPUT} ${err ? 'border-status-danger' : 'border-border-strong'} ${FOCUS}`}
        />
        <p className="text-xs leading-4 text-text-muted">{hint}</p>
        <ErrorText text={err} />
      </div>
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
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="text-sm font-semibold text-text-main">
          {label}
        </label>
        <select
          id={id}
          value={value}
          disabled={readOnly}
          onChange={(ev) => onChange(ev.target.value)}
          className={`${INPUT} border-border-strong ${FOCUS}`}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ErrorText text={errorAt(pointer)} />
      </div>
    );
  }

  function body(s: ArconteSettings) {
    switch (view) {
      case 'canales':
        return (
          <>
            <div className="flex items-start gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-text-main">Subida manual</p>
                <p className="mt-0.5 text-xs leading-4 text-text-muted">
                  Se arrastran PDF o imágenes en la Mesa de entrada. No se puede apagar.
                </p>
              </div>
              <span className="rounded-md bg-surface-alt px-2 py-1 text-xs font-semibold text-text-muted">
                Siempre activo
              </span>
            </div>
            {CHANNEL_SWITCHES.map((d) => renderSwitch(d))}
          </>
        );
      case 'fiscal': {
        const formats = edits.fiscalFormats ?? s.fiscalFormats;
        return (
          <>
            {renderSwitch(FISCAL_SWITCH, true)}
            <fieldset className="border-t border-border-subtle px-5 py-4" disabled={readOnly || !featureOn('FiscalCode')}>
              <legend className="text-sm font-semibold text-text-main">Formatos que se cruzan</legend>
              {Object.keys(FISCAL_FORMAT_LABEL).map((code) => (
                <label key={code} className="mt-2 flex items-center gap-2 text-sm text-text-main">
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
          </>
        );
      }
      case 'lectura':
        return (
          <>
            <div className="grid gap-5 p-5 sm:grid-cols-2">
              {renderText(
                'arconte-readingModels',
                'Modelos de lectura',
                'Entre 1 y 4 modelos separados por coma. Leen cada documento la primera vez.',
                edits.readingModels ?? s.readingModels.join(', '),
                '/readingModels',
                (v) => setEdits((e) => ({ ...e, readingModels: v })),
              )}
              {renderText(
                'arconte-controlModel',
                'Modelo de control (relectura)',
                'Hace la segunda lectura. Conviene que sea otro modelo.',
                edits.controlModel ?? s.controlModel,
                '/controlModel',
                (v) => setEdits((e) => ({ ...e, controlModel: v })),
              )}
              {renderNumber('confidenceThreshold')}
              {renderNumber('timeoutSec')}
            </div>
            {READING_SWITCHES.map((d) => renderSwitch(d))}
          </>
        );
      case 'alertas':
        return (
          <>
            {renderSwitch(ALERTS_SWITCH, true)}
            <div className="grid gap-5 border-t border-border-subtle p-5 sm:grid-cols-2">
              {renderNumber('amountPercent')}
              {renderNumber('pricePercent')}
              {renderNumber('oldDays')}
              {renderNumber('dueSoonDays')}
            </div>
          </>
        );
      case 'preguntas':
        return renderSwitch(ASK_SWITCH, true);
      case 'pantallas':
        return (
          <div className="grid gap-5 p-5 sm:grid-cols-2">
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
        );
    }
  }

  const content = data ? body(data) : null;
  const loose = problems.filter((p) => !shown.has(p.pointer));

  return (
    <div className="space-y-6">
      <header>
        <SetupBreadcrumbs
          crumbs={[
            { label: 'Configuración', href: '/setup' },
            { label: section.LABEL, href: `/setup/${section.ID}` },
            ...(groupLabel ? [{ label: groupLabel }] : []),
            { label: item.LABEL },
          ]}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-2xl font-bold text-text-main">{item.LABEL}</h1>
          {!readOnly && data ? (
            <div className="flex items-center gap-3">
              <span role="status" className="text-xs text-text-muted">
                {save.isPending ? 'Guardando…' : dirty ? 'Cambios sin guardar' : 'Sin cambios'}
              </span>
              <Btn variant="primary" type="submit" form="arconte-setup-form" disabled={!dirty || save.isPending}>
                Guardar
              </Btn>
            </div>
          ) : null}
        </div>
        <p className="mt-1 max-w-2xl text-sm text-text-muted">{item.DESCRIPTION}</p>
      </header>

      {readOnly ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border border-status-info/30 bg-status-info-soft p-3 text-sm text-status-info"
        >
          <Info className="mt-0.5 size-4 flex-none" aria-hidden="true" />
          <span>
            Solo lectura: cambiar esta configuración requiere el permiso de administración de Setup (setup:manage).
            Podés ver los valores pero no editarlos.
          </span>
        </div>
      ) : null}

      {settings.isPending ? (
        <p role="status" className="text-sm text-text-muted">
          Cargando configuración…
        </p>
      ) : settings.isError ? (
        <div role="alert" className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-5 text-sm text-status-danger">
          <p>{settings.error instanceof Error ? settings.error.message : 'No se pudo cargar la configuración.'}</p>
          <Btn className="mt-3" onClick={() => void settings.refetch()}>
            Reintentar
          </Btn>
        </div>
      ) : (
        <form
          id="arconte-setup-form"
          noValidate
          autoComplete="off"
          onSubmit={onSubmit}
          aria-label={item.LABEL}
          className="max-w-3xl overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card"
        >
          {content}
        </form>
      )}

      {loose.length ? (
        <ul
          role="alert"
          className="max-w-3xl space-y-1 rounded-xl border border-status-danger/40 bg-status-danger-soft p-4 text-sm text-status-danger"
        >
          {loose.map((p) => (
            <li key={p.pointer}>{p.detail}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
