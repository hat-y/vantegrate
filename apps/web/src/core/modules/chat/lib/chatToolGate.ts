/**
 * Tool keys the compact console gates its controls on (the backend enforces the
 * same ones: `tool.chat-console-*`). They come in the effective permissions of
 * `/api/auth/me` as `resource:action` strings.
 */

export const CHAT_TOOL = {
  read: 'tool.chat-console-read:execute',
  takeControl: 'tool.chat-console-take-control:execute',
  returnControl: 'tool.chat-console-return-control:execute',
  send: 'tool.chat-console-send:execute',
  transfer: 'tool.chat-console-transfer:execute',
  close: 'tool.chat-console-close:execute',
  dismiss: 'tool.chat-console-dismiss:execute',
  summarize: 'tool.chat-console-summarize:execute',
} as const;

export interface PermissionState {
  permissions: ReadonlySet<string>;
  loading: boolean;
  error: string | null;
}

/**
 * Fail-closed: an unknown state (still loading, `/me` failed) is not a grant.
 * The backend stays the authority; this only hides what would be refused.
 */
export function canUseChatTool(state: PermissionState, key: string): boolean {
  return !state.loading && state.error === null && state.permissions.has(key);
}
