import type { DisplayNameRequest, DisplayNameResponse } from '@vantegrate/api-types';
import { parseError } from '@/core/setup/permissions/client';

/** A person renames themselves (user-profile S2). Rejects with `SetupApiError` (`message` is Spanish when the backend refuses the name). */
export async function renameSelf(displayName: string): Promise<DisplayNameResponse> {
  const res = await fetch('/api/account/display-name', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName } satisfies DisplayNameRequest),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as DisplayNameResponse;
}
