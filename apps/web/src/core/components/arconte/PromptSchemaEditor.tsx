'use client';

import { useMemo } from 'react';
import { JsonViewer } from './JsonViewer';
import { extractFirstJson } from '@/core/lib/arconte/promptJson';

const FACTURA_AR_PROMPT = `Sos un extractor de datos de comprobantes fiscales argentinos (facturas A/B/C/E/M, tickets, notas de crédito/débito, presupuestos). Mirá el documento y respondé SOLO con un objeto JSON válido, sin markdown, sin explicaciones, con EXACTAMENTE esta forma:
{"tipo_comprobante":"FACTURA_A|...","numero":"","fecha_emision":"YYYY-MM-DD","emisor":{"razon_social":"","cuit":"","condicion_iva":"","domicilio":""},"receptor":{"razon_social":"","cuit_o_dni":"","condicion_iva":""},"items":[{"descripcion":"","cantidad":0,"unidad":"","precio_unitario":0,"subtotal":0}],"totales":{"neto_gravado":0,"iva":0,"percepciones":0,"exento":0,"total":0,"moneda":"ARS"},"cae":{"numero":"","vencimiento":"YYYY-MM-DD"},"confianza":0.0,"observaciones":""}
Reglas: transcribí TODOS los items sin omitir filas. Los montos van como números, sin separador de miles y con punto decimal. Las fechas en formato YYYY-MM-DD. Todo dato que NO figure en el documento va como null. confianza es tu confianza global de 0 a 1.`;

const DOCUMENTO_GENERICO_PROMPT = `Extraé los datos clave de este documento. Respondé SOLO con un objeto JSON válido, sin markdown, sin explicaciones, con EXACTAMENTE esta forma:
{"tipo_documento":"","numero":"","fecha":"","emisor":"","receptor":"","items":[],"subtotal":0,"impuestos":0,"total":0,"moneda":"","observaciones":""}
Identificá los campos principales que encuentres. Todo dato que NO figure va como null.`;

interface Preset {
  id: string;
  name: string;
  prompt: string;
}

const PRESETS: Preset[] = [
  { id: 'factura-ar', name: 'Factura AR', prompt: FACTURA_AR_PROMPT },
  { id: 'documento-generico', name: 'Documento genérico', prompt: DOCUMENTO_GENERICO_PROMPT },
];

const LABEL_CLASS = 'text-sm font-semibold text-text-main mt-3 first:mt-0';
const TEXTAREA_CLASS =
  'mt-1 w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main placeholder:text-text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary resize-y';
const SELECT_CLASS =
  'mt-1 w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';

/**
 * `SchemaPreview` — derives the expected structure from the prompt itself.
 * The prompt is the single source of truth: edit the textarea and the
 * preview follows. Three states:
 *
 *   1. Prompt is empty → show "Elegí un tipo de documento".
 *   2. Prompt has extractable JSON → show the parsed tree.
 *   3. Prompt has text but no JSON → show "Tu instrucción no incluye un
 *      ejemplo de JSON; la estructura la decidirá el modelo."
 *
 * No more static `schemaHint` field. No more "el árbol es solo de
 * referencia" banner — the tree IS the reference, taken straight from the
 * instruction the operator just wrote.
 */
function SchemaPreview({ prompt }: { prompt: string }) {
  const trimmed = prompt.trim();

  const parsed = useMemo(() => {
    if (!trimmed) return undefined;
    return extractFirstJson(trimmed);
  }, [trimmed]);

  if (!trimmed) {
    return (
      <p className="mt-2 text-xs text-text-muted italic" data-testid="arconte-schema-preview">
        Elegí un tipo de documento para ver la estructura esperada.
      </p>
    );
  }

  if (parsed === null || parsed === undefined) {
    return (
      <p
        className="mt-2 text-xs text-text-muted italic"
        data-testid="arconte-schema-preview"
      >
        Tu instrucción no incluye un ejemplo de JSON. La estructura la decidirá el modelo.
      </p>
    );
  }

  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="arconte-schema-preview">
      <JsonViewer data={parsed} />
    </div>
  );
}

export interface PromptSchemaEditorProps {
  presetId: string;
  prompt: string;
  onChangePreset: (id: string) => void;
  onChangePrompt: (value: string) => void;
}

export function PromptSchemaEditor({
  presetId,
  prompt,
  onChangePreset,
  onChangePrompt,
}: PromptSchemaEditorProps) {
  return (
    <div data-testid="arconte-prompt-editor" className="flex flex-col">
      <label className={LABEL_CLASS} htmlFor="ps-preset">
        Tipo de documento
      </label>
      <select
        id="ps-preset"
        className={SELECT_CLASS}
        value={presetId}
        onChange={(e) => {
          const id = e.target.value;
          onChangePreset(id);
          const preset = PRESETS.find((p) => p.id === id);
          if (preset) {
            onChangePrompt(preset.prompt);
          }
        }}
      >
        {PRESETS.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>

      <label className={LABEL_CLASS} htmlFor="ps-prompt">
        Instrucciones
      </label>
      <textarea
        id="ps-prompt"
        className={TEXTAREA_CLASS}
        rows={6}
        value={prompt}
        onChange={(e) => onChangePrompt(e.target.value)}
        placeholder="Cómo debe interpretar Arconte el documento…"
      />

      <label className={LABEL_CLASS}>Estructura esperada</label>
      <SchemaPreview prompt={prompt} />
    </div>
  );
}
