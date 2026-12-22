import type { VantiosModelsSettingsDto } from '@vantegrate/api-types';

export type TierField = 'standardModel' | 'lightModel';

export type Tier = {
  field: TierField;
  /** The role next to a model in a list of spend. */
  name: string;
};

/**
 * The two models VantiOS runs on (S26): one answers every turn; the cheaper one answers only when
 * the budget is reached and the policy is to degrade. A third, deep model stays in the database
 * but is neither shown nor chosen.
 */
export const TIERS: readonly Tier[] = [
  { field: 'standardModel', name: 'principal' },
  { field: 'lightModel', name: 'económico' },
];

/** The roles whose saved model is `model` (both when they share a model). */
export const tiersUsing = (models: VantiosModelsSettingsDto, model: string): Tier[] =>
  TIERS.filter((t) => models[t.field] === model);
