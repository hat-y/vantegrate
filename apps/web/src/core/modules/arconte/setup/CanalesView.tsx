'use client';

import React from 'react';
import { EXPORT_FORMATS, PERIODS } from '../lib/contract';
import type { Editor } from './editor';
import { Block, FeatureSwitch, NumberSetting, SelectSetting } from './fields';

export function CanalesView({ editor }: { editor: Editor }) {
  const { edits, settings, setEdits } = editor;
  return (
    <>
      <Block id="arconte-whatsapp" title="WhatsApp" hint="Archivos que mandan al chat.">
        <FeatureSwitch editor={editor} name="WhatsAppIntake" label="Tomar los archivos que llegan" />
        <FeatureSwitch
          editor={editor}
          name="WhatsAppReply"
          label="Responder con el resultado"
          hint="Dice en el mismo chat qué leyó y si espera a una persona."
        />
      </Block>
      <Block id="arconte-correo" title="Correo" hint="Adjuntos que llegan a tus casillas.">
        <FeatureSwitch editor={editor} name="EmailIntake" label="Tomar los adjuntos que llegan" />
      </Block>
      <Block id="arconte-manual" title="Subida manual" hint="Archivos que arrastrás en la Mesa de entrada.">
        <div className="flex min-h-11 items-center justify-between gap-4">
          <p className="text-sm font-semibold text-text-main">Subir documentos a mano</p>
          <span className="shrink-0 rounded-full border border-border-subtle bg-surface-alt px-2 py-1 text-xs font-semibold text-text-muted">
            Siempre activo
          </span>
        </div>
      </Block>
      <Block id="arconte-exportacion" title="Exportación y estadísticas" hint="Lo que se ofrece primero.">
        <SelectSetting
          editor={editor}
          name="defaultExportFormat"
          label="Formato para exportar"
          value={edits.defaultExportFormat ?? settings.defaultExportFormat}
          options={EXPORT_FORMATS.map((f) => ({ value: f.api, label: `${f.label} (${f.ext})` }))}
          onChange={(v) => setEdits((e) => ({ ...e, defaultExportFormat: v }))}
        />
        <SelectSetting
          editor={editor}
          name="defaultDays"
          label="Estadísticas al abrir"
          value={edits.defaultDays ?? settings.defaultDays}
          options={PERIODS.map((p) => ({ value: p.days, label: p.label }))}
          onChange={(v) => setEdits((e) => ({ ...e, defaultDays: Number(v) }))}
        />
        <NumberSetting
          editor={editor}
          name="manualMinutes"
          label="Cargar un documento a mano lleva"
          unit="minutos"
          hint="Con esto se calculan las horas ahorradas. Entre 1 y 120."
        />
      </Block>
    </>
  );
}
