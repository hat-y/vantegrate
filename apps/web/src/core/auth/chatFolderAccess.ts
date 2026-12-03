/**
 * Chat folder create/rename/archive.
 *
 * Back SoT is `requireAdmin` on `/api/chat/folders/admin` — there is no
 * seeded `chat:manage_folders` grant. The inbox used to fail-open that
 * missing key while `/me` loaded, then hide the + once real permissions
 * arrived. Gate on admin `role_key` instead, and stay hidden until `/me`
 * resolves so the button does not flash.
 */

export function isAdminRoleKey(roleKey: string | null | undefined): boolean {
  return (roleKey ?? '').trim().toLowerCase() === 'admin';
}

export function canManageChatFolders(input: {
  loading: boolean;
  roleKey?: string | null;
}): boolean {
  if (input.loading) return false;
  return isAdminRoleKey(input.roleKey);
}
