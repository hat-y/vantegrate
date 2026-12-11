/**
 * Maps the typeshare conversation / folder DTOs to the shapes the console list
 * components read (`Conversation`, `ChatFolder` from the legacy chat client).
 * No field is invented: what the API does not send is `null` / the closest
 * timestamp it does send (`manyChatId` has no equivalent, `updatedAt` is the
 * last message).
 */

import type { ChatConversationDto, ChatFolderDto } from '@vantegrate/api-types';
import type { ChatFolder, Conversation } from '@/core/modules/chat/lib/chatClient';
import type { ConversationExtras } from '@/core/modules/chat/components/chatConsoleModel';

export type ConsoleConversation = Conversation & ConversationExtras;

export function initialsOf(name: string | null | undefined): string | null {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function toConsoleConversation(
  dto: ChatConversationDto,
  opts: { assignedToMe?: boolean } = {},
): ConsoleConversation {
  return {
    id: dto.id,
    manyChatId: dto.sessionKey,
    phoneNumber: dto.phoneNumber,
    subscriberId: dto.subscriberId ?? null,
    displayName: dto.displayName ?? null,
    channel: dto.channel,
    isHumanInTheLoop: dto.isHumanInTheLoop,
    needsHumanIntervention: dto.needsHumanIntervention,
    hadHumanIntervention: dto.hadHumanIntervention,
    isClosed: dto.isClosed,
    closedAt: dto.closedAt ?? null,
    lastMessageDate: dto.lastMessageDate,
    lastMessagePreview: dto.lastMessagePreview ?? null,
    folderId: dto.folderId ?? null,
    rating: dto.rating ?? null,
    createdAt: dto.createdAt,
    updatedAt: dto.lastMessageDate,
    isUnread: dto.isUnread,
    assigneeId: dto.assignedUserId ?? null,
    assigneeName: dto.assignedUserName ?? null,
    assigneeInitials: initialsOf(dto.assignedUserName),
    // The API only says "me" through the `assigned_to=me` filter.
    assignedToMe: opts.assignedToMe === true ? true : undefined,
    // Only the Arconte-mode list (`scope=arconte`) sends them.
    latestDocument: dto.latestDocument ?? null,
    documentCount: dto.documentCount ?? null,
  };
}

export function toConsoleFolder(dto: ChatFolderDto, at: string): ChatFolder {
  return {
    id: dto.id,
    key: dto.key,
    label: dto.label,
    sortOrder: dto.sortOrder,
    archivedAt: dto.archivedAt ?? null,
    conversationCount: dto.conversationCount,
    createdAt: at,
    updatedAt: at,
  };
}
