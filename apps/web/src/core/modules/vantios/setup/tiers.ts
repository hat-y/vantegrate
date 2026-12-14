import type { VantiosSettingsDto } from '@vantegrate/api-types';

export type TierKey = 'light' | 'standard' | 'deep';
export type TierField = 'lightModel' | 'standardModel' | 'deepModel';

export type Tier = {
  key: TierKey;
  field: TierField;
  name: string;
  /** What VantiOS uses the tier for. */
  use: string;
  /** Pill text and tone of the tier on the Modelos page. */
  tag: { tone: 'info' | 'ok' | 'warn'; text: string };
};

/** The three levels VantiOS picks from, cheapest first. */
export const TIERS: readonly Tier[] = [
  {
    key: 'light',
    field: 'lightModel',
    name: 'Ligero',
    use: 'Saludos, búsquedas simples y respuestas cortas. También es el que se usa al llegar al presupuesto.',
    tag: { tone: 'info', text: 'Rápido' },
  },
  {
    key: 'standard',
    field: 'standardModel',
    name: 'Estándar',
    use: 'Consultas con herramientas, resúmenes de documentos y preguntas sobre listados.',
    tag: { tone: 'ok', text: 'Por defecto' },
  },
  {
    key: 'deep',
    field: 'deepModel',
    name: 'Profundo',
    use: 'Análisis de varios documentos a la vez, informes y razonamiento paso a paso.',
    tag: { tone: 'warn', text: 'Costoso' },
  },
];

/** The tiers whose saved model is `model` (more than one when two levels share a model). */
export const tiersUsing = (settings: VantiosSettingsDto, model: string): Tier[] =>
  TIERS.filter((t) => settings[t.field] === model);
