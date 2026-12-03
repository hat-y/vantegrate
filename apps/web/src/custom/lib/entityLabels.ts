/**
 * @deprecated This file has been moved to @/core/lib/registry/entityLabels.ts
 * with a redesigned metadata-driven API. Update callers to use the new shape:
 *
 *   singularLabelEs(apiName, schema?)
 *   pluralLabelEs(apiName, schema?)
 *   englishSingularLabel(apiName, schema?)
 *   englishPluralLabel(apiName, schema?)
 *   displayFieldLabel(field)
 *   displayFieldLabelForApiName(apiName)
 *
 * The old objectSingularLabel / objectPluralLabel have been removed.
 * Field-level helpers (displayFieldLabel, displayFieldLabelForApiName)
 * are re-exported from the new location for backward compatibility.
 *
 * Import from: @/core/lib/registry/entityLabels
 */
export {
  displayFieldLabel,
  displayFieldLabelForApiName,
  displayFieldHint,
  singularLabelEs,
  pluralLabelEs,
  englishSingularLabel,
  englishPluralLabel,
} from '@/core/lib/registry/entityLabels';
