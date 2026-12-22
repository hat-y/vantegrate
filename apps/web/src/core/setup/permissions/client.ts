import { errorText, safeFieldDetail } from '@/core/lib/errors/userError';
import type {
  AssignmentsResponse,
  CreateGroupRequest,
  CreateMutingSetRequest,
  CreatePermissionSetRequest,
  GroupsResponse,
  UpdateGroupRequest,
  UpdateMutingSetRequest,
  UpdatePermissionSetRequest,
  UsersResponse,
} from '@vantegrate/api-types';
import type { SetupObjectCatalog } from './objectCatalog';
import { withArconteCatalog } from './arconteFields';
import type {
  AssignableUserDto,
  MutingSetDto,
  PermissionSetAssignmentDto,
  PermissionSetDto,
  PermissionSetGroupAssignmentDto,
  PermissionSetGroupDto,
  SetupApiError,
  SetupFieldError,
} from './types';

/**
 * Setup → Permisos client. It calls the Next BFF (`/api/setup/...`), which forwards to the
 * Rust `/api/v1` routes with the exact same bodies; wire DTOs are the typeshare types.
 * Users are addressed by id and shown by email; groups, sets and muting are addressed by key.
 */

function normalizeSet(raw: PermissionSetDto): PermissionSetDto {
  return { ...raw, description: raw.description ?? null };
}

export async function parseError(res: Response): Promise<SetupApiError> {
  let detail: string | undefined;
  let code: string | undefined;
  let fieldErrors: SetupFieldError[] | undefined;
  try {
    const body = (await res.json()) as {
      error?: string;
      message?: string;
      code?: string;
      errors?: unknown;
    };
    code = body.code;
    if (Array.isArray(body.errors)) {
      fieldErrors = body.errors.filter(
        (e): e is SetupFieldError =>
          !!e && typeof e.pointer === 'string' && typeof e.detail === 'string',
      );
    }
    if (fieldErrors?.length) {
      fieldErrors = fieldErrors.map((e) => ({ ...e, detail: safeFieldDetail(e.detail) }));
      detail = fieldErrors[0].detail;
    } else if (code === 'VALIDATION_ERROR') {
      detail = 'No se pudo guardar: un permiso de campo o tab no tenía un formato válido.';
    } else {
      detail = body.message ?? body.error;
    }
  } catch {
    // ignore non-JSON
  }
  const message = errorText({ status: res.status, code, detail });
  return { message, code, status: res.status, ...(fieldErrors?.length ? { fieldErrors } : {}) };
}

export async function fetchObjectCatalog(): Promise<SetupObjectCatalog> {
  const res = await fetch('/api/setup/object-catalog', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  return withArconteCatalog((await res.json()) as SetupObjectCatalog);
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
  return ((await res.json()) as PermissionSetDto[]).map(normalizeSet);
}

export async function getPermissionSet(key: string): Promise<PermissionSetDto> {
  const res = await fetch(`/api/setup/permission-sets/${encodeURIComponent(key)}`, {
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res);
  return normalizeSet((await res.json()) as PermissionSetDto);
}

export async function createPermissionSet(
  input: CreatePermissionSetRequest,
): Promise<PermissionSetDto> {
  const res = await fetch('/api/setup/permission-sets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return normalizeSet((await res.json()) as PermissionSetDto);
}

export async function updatePermissionSet(
  key: string,
  input: UpdatePermissionSetRequest,
): Promise<PermissionSetDto> {
  const res = await fetch(`/api/setup/permission-sets/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return normalizeSet((await res.json()) as PermissionSetDto);
}

export async function deletePermissionSet(key: string): Promise<void> {
  const res = await fetch(`/api/setup/permission-sets/${encodeURIComponent(key)}`, {
    method: 'DELETE',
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
  const body = (await res.json()) as AssignmentsResponse;
  return body.assignments;
}

export async function listAssignableUsers(): Promise<AssignableUserDto[]> {
  const res = await fetch('/api/setup/users', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as UsersResponse;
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
    mutingSetKey: raw.mutingSetKey ?? null,
    defaultAppSlug: raw.defaultAppSlug ?? null,
    peopleAssigned: raw.peopleAssigned,
  };
}

export async function listPermissionSetGroups(): Promise<PermissionSetGroupDto[]> {
  const res = await fetch('/api/setup/permission-set-groups', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res);
  const body = (await res.json()) as GroupsResponse;
  return (body.groups as PermissionSetGroupDto[]).map(normalizeGroup);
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

export async function createPermissionSetGroup(
  // Rust accepts an explicit null description (Option<String>); typeshare emits `?: string`.
  input: Omit<CreateGroupRequest, 'description'> & { description?: string | null },
): Promise<PermissionSetGroupDto> {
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
  input: UpdateGroupRequest,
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
  const body = (await res.json()) as AssignmentsResponse;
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

function normalizeMuting(raw: MutingSetDto): MutingSetDto {
  return { ...raw, description: raw.description ?? null };
}

export async function getMutingSet(key: string): Promise<MutingSetDto> {
  const res = await fetch(`/api/setup/muting-permission-sets/${encodeURIComponent(key)}`, {
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res);
  return normalizeMuting((await res.json()) as MutingSetDto);
}

/** Creates the muting set of a group (one per group; the group is named by its key). */
export async function createMutingSet(input: CreateMutingSetRequest): Promise<MutingSetDto> {
  const res = await fetch('/api/setup/muting-permission-sets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return normalizeMuting((await res.json()) as MutingSetDto);
}

export async function updateMutingSet(
  key: string,
  // Rust takes an explicit null to clear the description; typeshare emits `?: string`.
  input: Omit<UpdateMutingSetRequest, 'description'> & { description?: string | null },
): Promise<MutingSetDto> {
  const res = await fetch(`/api/setup/muting-permission-sets/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return normalizeMuting((await res.json()) as MutingSetDto);
}

export async function deleteMutingSet(key: string): Promise<void> {
  const res = await fetch(`/api/setup/muting-permission-sets/${encodeURIComponent(key)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await parseError(res);
}
