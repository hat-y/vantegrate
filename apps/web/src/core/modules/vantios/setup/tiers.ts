import type { VantiosModelsSettingsDto } from '@vantegrate/api-types';

export type TierKey = 'standard' | 'light';
export type TierField = 'standardModel' | 'lightModel';

export type Tier = {
  key: TierKey;
  field: TierField;
  name: string;
  /** What VantiOS uses the model for. */
  use: string;
  /** Pill text and tone of the model on the Modelos page. */
  tag: { tone: 'info' | 'ok' | 'warn'; text: string };
};

/**
 * The two models VantiOS runs on (S26): the principal one answers every turn; the savings one
 * answers only when the budget is reached and the policy is to degrade. A third, deep model stays
 * in the database but is neither shown nor chosen.
 */
export const TIERS: readonly Tier[] = [
  {
    key: 'standard',
    field: 'standardModel',
    name: 'Modelo principal',
    use: 'Responde todos los pedidos: consultas con herramientas, resúmenes de documentos y listados.',
    tag: { tone: 'ok', text: 'Por defecto' },
  },
  {
    key: 'light',
    field: 'lightModel',
    name: 'Modelo de ahorro',
    use: 'Se usa cuando se llega al presupuesto con la política de degradar.',
    tag: { tone: 'info', text: 'Ahorro' },
  },
];

/** The roles whose saved model is `model` (both when they share a model). */
export const tiersUsing = (models: VantiosModelsSettingsDto, model: string): Tier[] =>
  TIERS.filter((t) => models[t.field] === model);
