import { permissionResourceFromApiName } from './resourceKey';
import {
  LEGACY_OBJECT_ENTRIES,
  type FieldCatalogEntry,
  type ObjectCatalogEntry,
  type SetupObjectCatalog,
} from './objectCatalog';

export type CatalogObjectInput = {
  apiName: string;
  label: string;
  pluralLabel?: string;
  isSystem: boolean;
  isActive: boolean;
};

export type CatalogFieldInput = {
  apiName: string;
  label: string;
  isActive: boolean;
  displayOrder?: number;
  /** Why the system owns the field (the screen shows it locked); absent for editable fields. */
  lockedReason?: string;
};

/**
 * Build Setup Configuración de objetos catalog from object_definitions + fields.
 * Inactive objects/fields are omitted. Legacy Category is appended when
 * no definition already owns the `categories` resource.
 */
export function buildSetupObjectCatalog(
  objects: ReadonlyArray<CatalogObjectInput>,
  fieldsByApiName: ReadonlyMap<string, ReadonlyArray<CatalogFieldInput>>,
): SetupObjectCatalog {
  const objectEntries: ObjectCatalogEntry[] = [];
  const fieldEntries: FieldCatalogEntry[] = [];
  const resources = new Set<string>();

  const activeObjects = objects
    .filter((o) => o.isActive)
    .slice()
    .sort((a, b) => a.label.localeCompare(b.label, 'es'));

  for (const obj of activeObjects) {
    const resource = permissionResourceFromApiName(obj.apiName, obj.isSystem);
    if (resources.has(resource)) continue;
    resources.add(resource);

    const label = obj.label?.trim() || obj.apiName;
    objectEntries.push({
      resource,
      label,
      apiName: obj.apiName,
      isSystem: obj.isSystem,
    });

    const fields = (fieldsByApiName.get(obj.apiName) ?? [])
      .filter((f) => f.isActive)
      .slice()
      .sort((a, b) => {
        const ao = a.displayOrder ?? 0;
        const bo = b.displayOrder ?? 0;
        if (ao !== bo) return ao - bo;
        return a.label.localeCompare(b.label, 'es');
      });

    for (const field of fields) {
      fieldEntries.push({
        resource,
        objectLabel: label,
        fieldApiName: field.apiName,
        fieldLabel: field.label?.trim() || field.apiName,
        ...(field.lockedReason ? { lockedReason: field.lockedReason } : {}),
      });
    }
  }

  for (const legacy of LEGACY_OBJECT_ENTRIES) {
    if (resources.has(legacy.resource)) continue;
    objectEntries.push({
      resource: legacy.resource,
      label: legacy.label,
      apiName: null,
      isSystem: true,
    });
    for (const field of legacy.fields) {
      fieldEntries.push({
        resource: legacy.resource,
        objectLabel: legacy.label,
        fieldApiName: field.apiName,
        fieldLabel: field.label,
      });
    }
  }

  objectEntries.sort((a, b) => a.label.localeCompare(b.label, 'es'));
  return { objects: objectEntries, fields: fieldEntries };
}
