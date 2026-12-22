'use client';

import React from 'react';
import type { Editor } from './editor';
import { Block, FeatureSwitch, NumberSetting, featureOn } from './fields';

const FISCAL_FORMAT_LABEL: Record<string, string> = { AR: 'Argentina · QR de ARCA (RG 4892/2020)' };
const FISCAL_LABEL = 'Comparar con el código del documento';

function FiscalFormats({ editor }: { editor: Editor }) {
  const formats = editor.edits.fiscalFormats ?? editor.settings.fiscalFormats;
  const on = featureOn(editor, 'FiscalCode');
  const error = editor.errorAt('/fiscalFormats');
  return (
    <fieldset
      className="border-t border-border-subtle pt-3"
      disabled={editor.readOnly || !on}
      aria-describedby={on ? undefined : 'arconte-fiscal-formats-reason'}
    >
      <legend className="float-left w-full text-sm font-semibold text-text-main">País</legend>
      {on ? null : (
        <p id="arconte-fiscal-formats-reason" className="clear-both max-w-[56ch] text-sm text-text-muted">
          Está deshabilitado porque «{FISCAL_LABEL}» está apagado. Activalo arriba para elegir el país.
        </p>
      )}
      {Object.entries(FISCAL_FORMAT_LABEL).map(([code, label]) => (
        <label key={code} className="clear-both flex min-h-11 items-center gap-2 text-sm text-text-main sm:min-h-9">
          <input
            type="checkbox"
            className="size-6 shrink-0 accent-primary"
            checked={formats.includes(code)}
            onChange={(ev) => {
              const next = ev.target.checked
                ? [...new Set([...formats, code])]
                : formats.filter((c) => c !== code);
              editor.setEdits((e) => ({ ...e, fiscalFormats: next }));
            }}
          />
          {label}
        </label>
      ))}
      {error ? (
        <p role="alert" className="text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

export function LecturaView({ editor }: { editor: Editor }) {
  return (
    <>
      <Block id="arconte-confianza" title="Confianza" hint="Por debajo de esto, el dato se marca para revisar.">
        <NumberSetting
          editor={editor}
          name="confidenceThreshold"
          label="Confianza mínima"
          unit="%"
          hint="Entre 50 y 100."
        />
      </Block>
      <Block id="arconte-aprobacion" title="Aprobación" hint="Apagado, siempre aprueba una persona.">
        <FeatureSwitch editor={editor} name="AutoApprove" label="Aprobar solo lo que pasa todos los controles" />
      </Block>
      <Block id="arconte-controles" title="Controles" hint="Lo que se revisa antes de aprobar.">
        <FeatureSwitch
          editor={editor}
          name="Reread"
          label="Releer lo que no cierra"
          hint="Cuesta una lectura más, solo en esos documentos."
        />
        <FeatureSwitch
          editor={editor}
          name="Agreement"
          label="Confiar cuando dos lecturas coinciden"
          hint="Apagado, un dato con poca confianza siempre va a una persona."
        />
        <FeatureSwitch
          editor={editor}
          name="ConfirmReading"
          label="Leer dos veces lo que no tiene código fiscal"
          hint="Si cambian número, punto de venta, fecha, CUIT o total, va a una persona."
        />
        <FeatureSwitch
          editor={editor}
          name="Duplicates"
          label="Detectar duplicados"
          hint="Mismo CUIT, tipo, punto de venta y número que otro."
        />
      </Block>
      <Block id="arconte-fiscal" title="Código fiscal" hint="Lo leído contra el código impreso en el documento.">
        <FeatureSwitch editor={editor} name="FiscalCode" label={FISCAL_LABEL} />
        <FiscalFormats editor={editor} />
      </Block>
      <Block id="arconte-tiempo" title="Tiempo" hint="Cuánto se espera cada lectura.">
        <NumberSetting
          editor={editor}
          name="timeoutSec"
          label="Espera máxima por lectura"
          unit="segundos"
          hint="Entre 10 y 600."
        />
      </Block>
    </>
  );
}
