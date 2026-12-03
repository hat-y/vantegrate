/**
 * Map object_definitions.apiName → RBAC resource key.
 *
 * Built-ins keep the historic plural keys (`customers:read`).
 * Custom types match seedObjectTypePermissions / deriveApiNamePermission:
 * lowercase, strip trailing `__c`.
 */
const SYSTEM_API_NAME_TO_RESOURCE: Record<string, string> = {
  Category: 'categories',
  Customer: 'customers',
  Product: 'products',
  Order: 'orders',
};

export function isSystemObjectApiName(apiName: string): boolean {
  return Object.prototype.hasOwnProperty.call(SYSTEM_API_NAME_TO_RESOURCE, apiName);
}

export function permissionResourceFromApiName(
  apiName: string,
  isSystem: boolean = isSystemObjectApiName(apiName),
): string {
  if (isSystem) {
    const mapped = SYSTEM_API_NAME_TO_RESOURCE[apiName];
    if (mapped) return mapped;
  }
  return apiName.toLowerCase().replace(/__c$/, '');
}
