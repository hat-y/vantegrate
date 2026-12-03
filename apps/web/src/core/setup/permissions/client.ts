import type { SetupObjectCatalog } from './objectCatalog';
import type {
  AssignableUserDto,
  PermissionSetAssignmentDto,
  PermissionSetDto,
  PermissionSetGroupAssignmentDto,
  PermissionSetGroupDto,
  RolePermissionsDto,
  SetupApiError,
} from './types';

async function parseError(res: Response): Promise<SetupApiError> {
  let message = `Error ${res.status}`;
  let code: string | undefined;
  try {
    const body = (await res.json()) as {
      error?: string;
      message?: string;
      code?: string;
    };
    code = body.code;
    if (code === 'VALIDATION_ERROR') {
      message =
        'No se pudo guardar: un permiso de campo o tab no tenía un formato válido.';
    } else {
      message = body.message ?? body.error ?? message;
    }
  } catch {
    // ignore non-JSON
  }
  return { message, code, status: res.status };
}

export async function fetchObjectCatalog(): Promise<SetupObjectCatalog> {
  const res = await fetch('/api/setup/object-catalog', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as SetupObjectCatalog;
}

export async function fetchTabCatalog(): Promise<{
  tabs: import('./tabCatalog').TabCatalogEntry[];
}> {
  const res = await fetch('/api/setup/tab-catalog', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as {
    tabs: import('./tabCatalog').TabCatalogEntry[];
  };
}

export async function listPermissionSets(): Promise<PermissionSetDto[]> {
  const res = await fetch('/api/setup/permission-sets', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as PermissionSetDto[];
}

export async function getPermissionSet(key: string): Promise<PermissionSetDto> {
  const res = await fetch(`/api/setup/permission-sets/${encodeURIComponent(key)}`, {
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as PermissionSetDto;
}

export async function createPermissionSet(input: {
  key: string;
  label: string;
  description?: string;
  grants: string[];
}): Promise<PermissionSetDto> {
  const res = await fetch('/api/setup/permission-sets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as PermissionSetDto;
}

export async function updatePermissionSet(
  key: string,
  input: { label?: string; description?: string | null; grants?: string[] },
): Promise<PermissionSetDto> {
  const res = await fetch(`/api/setup/permission-sets/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as PermissionSetDto;
}

export async function deletePermissionSet(key: string): Promise<void> {
  const res = await fetch(`/api/setup/permission-sets/${encodeURIComponent(key)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await parseError(res);
}

export async function getRolePermissions(key: string): Promise<RolePermissionsDto> {
  const res = await fetch(`/api/setup/roles/${encodeURIComponent(key)}/permissions`, {
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as { role: RolePermissionsDto };
  return body.role;
}

export async function replaceRolePermissions(
  key: string,
  grants: Array<{ permissionKey: string; effect: 'allow' | 'deny' }>,
): Promise<void> {
  const res = await fetch(`/api/setup/roles/${encodeURIComponent(key)}/permissions`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grants }),
  });
  if (!res.ok) throw await parseError(res);
}

export async function listPermissionSetAssignments(
  key: string,
): Promise<PermissionSetAssignmentDto[]> {
  const res = await fetch(
    `/api/setup/permission-sets/${encodeURIComponent(key)}/assignments`,
    { cache: 'no-store' },
  );
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as { assignments: PermissionSetAssignmentDto[] };
  return body.assignments;
}

export async function listAssignableUsers(): Promise<AssignableUserDto[]> {
  const res = await fetch('/api/setup/users', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as { users: AssignableUserDto[] };
  return body.users;
}

export async function grantPermissionSetToUser(
  userId: string,
  setKey: string,
): Promise<void> {
  const res = await fetch(
    `/api/setup/users/${encodeURIComponent(userId)}/permission-sets/${encodeURIComponent(setKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    },
  );
  if (!res.ok) throw await parseError(res);
}

export async function revokePermissionSetFromUser(
  userId: string,
  setKey: string,
): Promise<void> {
  const res = await fetch(
    `/api/setup/users/${encodeURIComponent(userId)}/permission-sets/${encodeURIComponent(setKey)}`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw await parseError(res);
}

function normalizeGroup(raw: PermissionSetGroupDto): PermissionSetGroupDto {
  return {
    id: raw.id,
    key: raw.key,
    label: raw.label ?? '',
    description: raw.description ?? null,
    componentSets: Array.isArray(raw.componentSets) ? raw.componentSets : [],
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    createdBy: raw.createdBy ?? null,
    lastModifiedBy: raw.lastModifiedBy ?? null,
  };
}

export async function listPermissionSetGroups(): Promise<PermissionSetGroupDto[]> {
  const res = await fetch('/api/setup/permission-set-groups', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as
    | { groups: PermissionSetGroupDto[] }
    | PermissionSetGroupDto[];
  const groups = Array.isArray(body) ? body : (body.groups ?? []);
  return groups.map(normalizeGroup);
}

export async function getPermissionSetGroup(
  key: string,
): Promise<PermissionSetGroupDto> {
  const res = await fetch(
    `/api/setup/permission-set-groups/${encodeURIComponent(key)}`,
    { cache: 'no-store' },
  );
  if (!res.ok) throw await parseError(res);
  return normalizeGroup((await res.json()) as PermissionSetGroupDto);
}

export async function createPermissionSetGroup(input: {
  key: string;
  label: string;
  description?: string | null;
  initialSets?: string[];
}): Promise<PermissionSetGroupDto> {
  const res = await fetch('/api/setup/permission-set-groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return normalizeGroup((await res.json()) as PermissionSetGroupDto);
}

export async function updatePermissionSetGroup(
  key: string,
  input: { label?: string; description?: string | null },
): Promise<PermissionSetGroupDto> {
  const res = await fetch(
    `/api/setup/permission-set-groups/${encodeURIComponent(key)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  if (!res.ok) throw await parseError(res);
  return normalizeGroup((await res.json()) as PermissionSetGroupDto);
}

export async function deletePermissionSetGroup(key: string): Promise<void> {
  const res = await fetch(
    `/api/setup/permission-set-groups/${encodeURIComponent(key)}`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw await parseError(res);
}

export async function addPermissionSetToGroup(
  groupKey: string,
  setKey: string,
): Promise<PermissionSetGroupDto> {
  const res = await fetch(
    `/api/setup/permission-set-groups/${encodeURIComponent(groupKey)}/components`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setKey }),
    },
  );
  if (!res.ok) throw await parseError(res);
  return normalizeGroup((await res.json()) as PermissionSetGroupDto);
}

export async function removePermissionSetFromGroup(
  groupKey: string,
  setKey: string,
): Promise<PermissionSetGroupDto> {
  const res = await fetch(
    `/api/setup/permission-set-groups/${encodeURIComponent(groupKey)}/components`,
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setKey }),
    },
  );
  if (!res.ok) throw await parseError(res);
  return normalizeGroup((await res.json()) as PermissionSetGroupDto);
}

export async function listPermissionSetGroupAssignments(
  key: string,
): Promise<PermissionSetGroupAssignmentDto[]> {
  const res = await fetch(
    `/api/setup/permission-set-groups/${encodeURIComponent(key)}/assignments`,
    { cache: 'no-store' },
  );
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as {
    assignments: PermissionSetGroupAssignmentDto[];
  };
  return body.assignments ?? [];
}

export async function grantPermissionSetGroupToUser(
  userId: string,
  groupKey: string,
): Promise<void> {
  const res = await fetch(
    `/api/setup/users/${encodeURIComponent(userId)}/permission-set-groups/${encodeURIComponent(groupKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    },
  );
  if (!res.ok) throw await parseError(res);
}

export async function revokePermissionSetGroupFromUser(
  userId: string,
  groupKey: string,
): Promise<void> {
  const res = await fetch(
    `/api/setup/users/${encodeURIComponent(userId)}/permission-set-groups/${encodeURIComponent(groupKey)}`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw await parseError(res);
}
