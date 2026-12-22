'use client';

import React from 'react';
import type { Editor } from './editor';
import { Block, FeatureSwitch, NumberSetting } from './fields';

export function AlertasView({ editor }: { editor: Editor }) {
  return (
    <>
      <Block id="arconte-estado" title="Estado" hint="Apagado, no avisa nada.">
        <FeatureSwitch
          editor={editor}
          name="Alerts"
          label="Avisar cuando algo no es normal"
          hint="Apagadas, tampoco se cuentan en Estadísticas."
        />
      </Block>
      <Block id="arconte-precios" title="Precios" hint="Comparados con ese proveedor.">
        <NumberSetting
          editor={editor}
          name="amountPercent"
          label="Total más alto que lo habitual"
          unit="%"
          hint="Entre 5 y 500."
        />
        <NumberSetting editor={editor} name="pricePercent" label="Aumento de un precio" unit="%" hint="Entre 1 y 500." />
      </Block>
      <Block id="arconte-fechas" title="Fechas" hint="Vencimientos y documentos viejos.">
        <NumberSetting editor={editor} name="dueSoonDays" label="Vencimientos" unit="días antes" hint="Entre 1 y 60." />
        <NumberSetting editor={editor} name="oldDays" label="Documento antiguo" unit="días" hint="Entre 30 y 3650." />
      </Block>
    </>
  );
}
