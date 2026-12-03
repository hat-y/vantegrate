'use client';

/**
 * ChatInboxSidebar — conversation list with HITL chips + org folders +
 * Salesforce-like FilterPanel (AND-only, local criteria).
 *
 * Lives in src/core — shared console chrome (folder rail + DnD).
 * Folder manage matches back `requireAdmin` (no seeded manage_folders grant).
 */

import Link from 'next/link';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Folder, GripVertical, Plus, RefreshCw } from 'lucide-react';
import type { ChatFolder, Conversation } from '@/custom/lib/chatClient';
import { formatMessageClock } from '@/custom/lib/chatInterventionWindow';
import { getInitials, getContactDisplay, countPriority } from '@/custom/lib/format';
import ChannelAvatar from '@/custom/components/chat/ChannelAvatar';
import ChatFilterPanelTrigger from '@/custom/components/chat/ChatFilterPanelTrigger';
import type { FilterCriterion } from '@/custom/lib/filterOperators';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { canManageChatFolders } from '@/core/auth/chatFolderAccess';
import {
  type FolderFilter,
  conversationMatchesCriteria,
  criteriaFromChipChange,
  chipsFromCriteria,
} from '@/custom/lib/conversationFilterMatch';

import './chatFolderDnD.css';

const FOLDER_DND = 'application/x-vantegrate-folder-id';
const CONV_DND = 'application/x-vantegrate-conversation-id';
const DROP_RECEIVE_MS = 720;
const CHAT_CONSOLE_BASE = '/sellium/chat-console';
const RAIL_ORDER_KEY = 'vantegrate.chat.folderRailOrder';
const RAIL_ALL = 'all';
const RAIL_NONE = 'none';
const LONG_PRESS_MS = 480;

type RailSlotId = typeof RAIL_ALL | typeof RAIL_NONE | string;

function readSavedRailOrder(): RailSlotId[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(RAIL_ORDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return null;
  }
}

function writeSavedRailOrder(order: RailSlotId[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RAIL_ORDER_KEY, JSON.stringify(order));
  } catch {
    /* ignore quota */
  }
}

/** Keep Todas / Sin carpeta positions; drop missing folders; append new ones. */
function mergeRailOrder(
  saved: RailSlotId[] | null,
  folderIds: string[],
): RailSlotId[] {
  const folderSet = new Set(folderIds);
  const seed =
    saved && saved.length > 0 ? saved : [RAIL_ALL, RAIL_NONE, ...folderIds];
  const seen = new Set<string>();
  const out: RailSlotId[] = [];
  for (const id of seed) {
    if (id === RAIL_ALL || id === RAIL_NONE) {
      if (!seen.has(id)) {
        out.push(id);
        seen.add(id);
      }
      continue;
    }
    if (folderSet.has(id) && !seen.has(id)) {
      out.push(id);
      seen.add(id);
    }
  }
  if (!seen.has(RAIL_ALL)) out.unshift(RAIL_ALL);
  if (!seen.has(RAIL_NONE)) {
    const allIdx = out.indexOf(RAIL_ALL);
    out.splice(allIdx + 1, 0, RAIL_NONE);
  }
  for (const id of folderIds) {
    if (!seen.has(id)) out.push(id);
  }
  return out;
}

function conversationIdFromPath(pathname: string | null): string | undefined {
  if (!pathname) return undefined;
  const match = pathname.match(
    /\/(?:sellium\/chat-console|chat\/inbox)\/([^/?#]+)/,
  );
  return match?.[1];
}

interface ChatInboxSidebarProps {
  conversations: Conversation[];
  folders?: ChatFolder[];
  unfiledCount?: number;
  activeConversationId?: string;
  /** Extra icon actions in the inbox header (e.g. agent personality gear). */
  headerActions?: ReactNode;
}

function sortFolders(list: ChatFolder[]): ChatFolder[] {
  return [...list]
    .map((f) => ({
      ...f,
      id: String(f.id),
      conversationCount:
        typeof f.conversationCount === 'number' ? f.conversationCount : 0,
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}

function slugifyFolderKey(label: string): string {
  const key = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 64);
  return key || `folder_${Date.now()}`;
}

function sameFolderId(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return String(a) === String(b);
}

export default function ChatInboxSidebar({
  conversations: initialConversations,
  folders: foldersProp = [],
  unfiledCount = 0,
  activeConversationId,
  headerActions,
}: ChatInboxSidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const activeId =
    activeConversationId ?? conversationIdFromPath(pathname);
  const { roleKey, loading: permsLoading } = useEffectivePermissions();
  const canManageFolders = canManageChatFolders({
    loading: permsLoading,
    roleKey,
  });
  const [refreshing, setRefreshing] = useState(false);
  const [conversations, setConversations] = useState(initialConversations);
  const [prevInitial, setPrevInitial] = useState(initialConversations);
  if (prevInitial !== initialConversations) {
    setPrevInitial(initialConversations);
    setConversations(initialConversations);
  }

  const [folders, setFolders] = useState(() => sortFolders(foldersProp));
  const [prevFoldersProp, setPrevFoldersProp] = useState(foldersProp);
  if (prevFoldersProp !== foldersProp) {
    setPrevFoldersProp(foldersProp);
    setFolders(sortFolders(foldersProp));
  }

  const [unfiled, setUnfiled] = useState(unfiledCount);
  const [prevUnfiledProp, setPrevUnfiledProp] = useState(unfiledCount);
  if (prevUnfiledProp !== unfiledCount) {
    setPrevUnfiledProp(unfiledCount);
    setUnfiled(unfiledCount);
  }

  const [searchQuery, setSearchQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<FolderFilter>('all');
  const [appliedCriteria, setAppliedCriteria] = useState<FilterCriterion[]>([]);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [draggingFolderId, setDraggingFolderId] = useState<string | null>(null);
  const [folderDropIndex, setFolderDropIndex] = useState<number | null>(null);
  const lastFolderDropRef = useRef<number | null>(null);
  const [draggingConvId, setDraggingConvId] = useState<string | null>(null);
  const [convDropTarget, setConvDropTarget] = useState<string | 'none' | null>(
    null,
  );
  const [dropFlash, setDropFlash] = useState<string | 'none' | null>(null);
  const [receiveTick, setReceiveTick] = useState(0);
  const dropFlashTimerRef = useRef<number | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderLabel, setNewFolderLabel] = useState('');
  const [createFolderError, setCreateFolderError] = useState<string | null>(
    null,
  );
  const [railOrder, setRailOrder] = useState<RailSlotId[]>([
    RAIL_ALL,
    RAIL_NONE,
  ]);
  const [folderMenu, setFolderMenu] = useState<{
    folderId: string;
    x: number;
    y: number;
  } | null>(null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameLabel, setRenameLabel] = useState('');
  const [manageError, setManageError] = useState<string | null>(null);
  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const suppressChipClickRef = useRef(false);

  const folderIdsKey = folders.map((f) => String(f.id)).join(',');
  useEffect(() => {
    const folderIds = folderIdsKey ? folderIdsKey.split(',') : [];
    const merged = mergeRailOrder(readSavedRailOrder(), folderIds);
    setRailOrder(merged);
    writeSavedRailOrder(merged);
  }, [folderIdsKey]);

  useEffect(() => {
    if (!folderMenu) return;
    const close = () => setFolderMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [folderMenu]);

  // Poll the inbox so a new conversation from an external session
  // (a visitor opening the widget in a new incognito) appears
  // without requiring the operator to hit the Refresh button. Uses
  // router.refresh() to re-fetch the RSC payload; the data here is
  // RSC-owned (ChatConsoleShell's server fetch), not a client
  // store. Gated on document.visibility so a backgrounded tab
  // doesn't hammer the back, and catches up on visibilitychange
  // so the operator sees new traffic the moment they return.
  useEffect(() => {
    const POLL_MS = 5_000;
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      startTransition(() => {
        router.refresh();
      });
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) tick();
    };
    const intervalId = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, startTransition]);

  const setFolderDrop = (index: number | null) => {
    lastFolderDropRef.current = index;
    setFolderDropIndex(index);
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return conversations.filter((c) => {
      if (!conversationMatchesCriteria(c, appliedCriteria)) return false;
      if (q) {
        const name = (c.displayName ?? '').toLowerCase();
        const phoneRaw = c.phoneNumber?.toLowerCase() ?? '';
        const phoneDigits = (c.phoneNumber ?? '').replace(/\D/g, '');
        const matchesName = name.includes(q);
        const matchesPhoneRaw = phoneRaw.includes(q);
        const matchesPhoneDigits =
          qDigits.length >= 3 && phoneDigits.includes(qDigits);
        if (!matchesName && !matchesPhoneRaw && !matchesPhoneDigits) {
          return false;
        }
      }
      return true;
    });
  }, [conversations, searchQuery, appliedCriteria]);

  function setFolderChip(value: FolderFilter) {
    setFolderFilter(value);
    setAppliedCriteria((prev) =>
      criteriaFromChipChange(prev, { kind: 'folder', value }),
    );
  }

  function applyPanelCriteria(next: FilterCriterion[]) {
    setAppliedCriteria(next);
    const chips = chipsFromCriteria(next, {
      status: 'all',
      folder: folderFilter,
    });
    setFolderFilter(chips.folder);
  }

  const priorityActive = appliedCriteria.some(
    (c) =>
      c.field === 'needsHumanIntervention' &&
      c.operator === '__eq' &&
      c.value === 'true',
  );

  function togglePriorityFilter() {
    applyPanelCriteria(
      criteriaFromChipChange(appliedCriteria, {
        kind: 'status',
        value: priorityActive ? 'all' : 'priority',
      }),
    );
  }

  function openFolderMenu(folderId: string, x: number, y: number) {
    if (!canManageFolders) return;
    suppressChipClickRef.current = true;
    setFolderMenu({ folderId, x, y });
  }

  function beginRename(folderId: string) {
    const folder = folders.find((f) => sameFolderId(f.id, folderId));
    if (!folder) return;
    setFolderMenu(null);
    setRenamingFolderId(folderId);
    setRenameLabel(folder.label);
    setManageError(null);
  }

  function commitRename() {
    const folderId = renamingFolderId;
    const label = renameLabel.trim();
    if (!folderId) return;
    if (!label) {
      setManageError('Ingresá un nombre');
      return;
    }
    setManageError(null);
    startTransition(async () => {
      try {
        const res = await fetch(`/api/setup/chat-folders/${folderId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error ?? `Error ${res.status}`);
        }
        const updated = (await res.json()) as ChatFolder;
        setFolders((prev) =>
          sortFolders(
            prev.map((f) =>
              sameFolderId(f.id, folderId)
                ? { ...f, label: updated.label ?? label }
                : f,
            ),
          ),
        );
        setRenamingFolderId(null);
        setRenameLabel('');
      } catch (err) {
        setManageError(
          err instanceof Error ? err.message : 'No se pudo renombrar',
        );
      }
    });
  }

  function archiveFolder(folderId: string) {
    setFolderMenu(null);
    setManageError(null);
    startTransition(async () => {
      try {
        const res = await fetch(`/api/setup/chat-folders/${folderId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archived: true }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error ?? `Error ${res.status}`);
        }
        const cleared = conversations.filter((c) =>
          sameFolderId(c.folderId, folderId),
        ).length;
        setFolders((prev) => prev.filter((f) => !sameFolderId(f.id, folderId)));
        setRailOrder((prev) => {
          const next = prev.filter((id) => id !== folderId);
          writeSavedRailOrder(next);
          return next;
        });
        setConversations((prev) =>
          prev.map((c) =>
            sameFolderId(c.folderId, folderId) ? { ...c, folderId: null } : c,
          ),
        );
        if (cleared > 0) setUnfiled((u) => u + cleared);
        if (folderFilter === folderId) setFolderChip('all');
        if (renamingFolderId === folderId) {
          setRenamingFolderId(null);
          setRenameLabel('');
        }
      } catch (err) {
        setManageError(
          err instanceof Error ? err.message : 'No se pudo eliminar',
        );
      }
    });
  }

  const totalCount = conversations.length;
  const withoutReplyCount = countPriority(conversations);

  function refreshInbox() {
    if (refreshing) return;
    setRefreshing(true);
    startTransition(() => {
      router.refresh();
      // Local spin cue; props re-sync when the RSC payload lands.
      window.setTimeout(() => setRefreshing(false), 700);
    });
  }

  const folderLabel = (folderId: string | null) => {
    if (!folderId) return null;
    return folders.find((f) => sameFolderId(f.id, folderId))?.label ?? null;
  };

  function playFolderReceive(folderId: string | 'none') {
    // Clear hover target but apply receive immediately — never paint idle
    // `bg-surface` (white) between over and receive.
    setConvDropTarget(null);
    setDropFlash(folderId);
    setReceiveTick((t) => t + 1);
    if (dropFlashTimerRef.current != null) {
      window.clearTimeout(dropFlashTimerRef.current);
    }
    dropFlashTimerRef.current = window.setTimeout(() => {
      setDropFlash((cur) => (cur === folderId ? null : cur));
      dropFlashTimerRef.current = null;
    }, DROP_RECEIVE_MS);
  }

  function moveConversation(conversationId: string, folderId: string | null) {
    setMoveError(null);
    const nextFolderId = folderId == null ? null : String(folderId);
    const previousFolderId =
      conversations.find((c) => c.id === conversationId)?.folderId ?? null;
    const previousNormalized =
      previousFolderId == null ? null : String(previousFolderId);
    if (sameFolderId(previousNormalized, nextFolderId)) {
      // Still play catch feedback — drop was acknowledged even if membership unchanged.
      playFolderReceive(nextFolderId ?? 'none');
      return;
    }

    playFolderReceive(nextFolderId ?? 'none');

    startTransition(async () => {
      try {
        const res = await fetch(`/api/chat/folder/${conversationId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderId: nextFolderId }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error ?? `Error ${res.status}`);
        }
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId ? { ...c, folderId: nextFolderId } : c,
          ),
        );
        // Keep chip counts in sync without waiting for a full page refresh.
        setFolders((prev) =>
          prev.map((f) => {
            let count =
              typeof f.conversationCount === 'number' ? f.conversationCount : 0;
            if (sameFolderId(previousNormalized, f.id)) {
              count = Math.max(0, count - 1);
            }
            if (sameFolderId(nextFolderId, f.id)) count += 1;
            return { ...f, conversationCount: count };
          }),
        );
        setUnfiled((n) => {
          let next = n;
          if (previousNormalized == null) next = Math.max(0, next - 1);
          if (nextFolderId == null) next += 1;
          return next;
        });
      } catch (err) {
        setDropFlash(null);
        setMoveError(err instanceof Error ? err.message : String(err));
      }
    });
  }

  function createFolderFromRail() {
    const label = newFolderLabel.trim();
    if (!label) {
      setCreateFolderError('Ingresá un nombre');
      return;
    }
    setCreateFolderError(null);
    const key = slugifyFolderKey(label);
    startTransition(async () => {
      try {
        const res = await fetch('/api/setup/chat-folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, label }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error ?? `Error ${res.status}`);
        }
        const folder = (await res.json()) as ChatFolder;
        const folderId = String(folder.id);
        setFolders((prev) => sortFolders([...prev, folder]));
        setRailOrder((prev) => {
          const next = prev.includes(folderId) ? prev : [...prev, folderId];
          writeSavedRailOrder(next);
          return next;
        });
        setNewFolderLabel('');
        setCreatingFolder(false);
        setFolderChip(folderId);
      } catch (err) {
        setCreateFolderError(
          err instanceof Error ? err.message : 'No se pudo crear la carpeta',
        );
      }
    });
  }

  function commitRailReorder(fromId: string, toIndex: number) {
    const fromIndex = railOrder.findIndex((id) => id === fromId);
    if (fromIndex < 0 || toIndex < 0) return;
    let insertAt = toIndex;
    if (fromIndex < insertAt) insertAt -= 1;
    if (insertAt === fromIndex) return;

    const next = [...railOrder];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(insertAt, 0, moved);
    setRailOrder(next);
    writeSavedRailOrder(next);

    const folderIdsInOrder = next.filter(
      (id) => id !== RAIL_ALL && id !== RAIL_NONE,
    );
    const withOrder = folderIdsInOrder
      .map((id, i) => {
        const f = folders.find((x) => sameFolderId(x.id, id));
        return f ? { ...f, sortOrder: (i + 1) * 10 } : null;
      })
      .filter((f): f is ChatFolder => f != null);
    if (withOrder.length === 0) return;
    setFolders(withOrder);

    startTransition(async () => {
      try {
        const results = await Promise.all(
          withOrder.map((f) =>
            fetch(`/api/setup/chat-folders/${String(f.id)}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sortOrder: f.sortOrder }),
            }),
          ),
        );
        if (results.some((r) => !r.ok)) {
          setFolders(sortFolders(foldersProp));
          setMoveError('No se pudo reordenar las carpetas.');
        }
      } catch {
        setFolders(sortFolders(foldersProp));
        setMoveError('No se pudo reordenar las carpetas.');
      }
    });
  }

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    appliedCriteria.length > 0 ||
    folderFilter !== 'all';

  const showFolderRail = true;
  const isDraggingConv = draggingConvId != null;
  /** While filing a chat, chips must not be reorder-draggable or drops fight the drag source. */
  const folderChipsReorderable = canManageFolders && !isDraggingConv;

  return (
    <aside className="w-full h-full bg-surface rounded-2xl border border-border-subtle shadow-card flex flex-col overflow-hidden">
      <div className="p-5 border-b border-border-subtle">
        <div className="flex justify-between items-start mb-4">
          <div>
            <h2 className="text-base font-bold text-text-main leading-tight">
              Conversaciones
            </h2>
            <p className="text-[11px] text-text-muted font-semibold mt-1">
              {totalCount} activas • {withoutReplyCount} sin responder
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {headerActions}
            <button
              type="button"
              title="Refrescar"
              aria-label="Refrescar lista"
              disabled={refreshing || pending}
              onClick={refreshInbox}
              className="inline-flex h-8 w-8 items-center justify-center border border-border-subtle rounded-lg text-text-muted hover:bg-surface-alt transition-colors disabled:opacity-60"
            >
              <RefreshCw
                className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={togglePriorityFilter}
              aria-pressed={priorityActive}
              title="Solo chats con prioridad"
              className={[
                'shrink-0 h-8 px-2.5 rounded-lg border text-xs font-semibold transition-colors',
                priorityActive
                  ? 'border-secondary/40 bg-secondary/10 text-secondary'
                  : 'border-border-subtle text-text-muted hover:bg-surface-alt hover:text-text-main',
              ].join(' ')}
            >
              Prioridad
            </button>
          </div>
        </div>

        <div className="flex gap-2 items-center">
          <div className="relative flex-grow min-w-0">
            <svg
              className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted w-4 h-4 pointer-events-none"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
              />
            </svg>
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-surface border border-border-subtle rounded-lg pl-9 pr-3 py-2 text-sm text-text-main outline-none placeholder:text-text-placeholder focus:border-primary/40 focus:ring-1 focus:ring-primary"
              placeholder="Buscar nombre o teléfono"
              type="search"
              aria-label="Buscar conversaciones por nombre o teléfono"
            />
          </div>
          <ChatFilterPanelTrigger
            folders={folders}
            criteria={appliedCriteria}
            onApply={applyPanelCriteria}
          />
        </div>

        {showFolderRail && (
          <div
            className={`-mx-5 mt-4 pt-3 border-t transition-colors ${
              isDraggingConv
                ? 'chat-folder-rail--active border-primary/30'
                : 'border-border-subtle'
            }`}
            role="group"
            aria-label="Carpetas"
          >
            <div className="px-5 mb-2 flex items-center justify-between gap-2 min-h-[1.5rem]">
              {isDraggingConv ? (
                <p className="text-[10px] font-semibold text-primary">
                  Soltá el chat en una carpeta
                </p>
              ) : (
                <p className="text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                  Carpetas
                </p>
              )}
              {canManageFolders && !creatingFolder ? (
                <button
                  type="button"
                  title="Nueva carpeta"
                  aria-label="Nueva carpeta"
                  onClick={() => {
                    setCreatingFolder(true);
                    setCreateFolderError(null);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-primary hover:bg-primary-soft transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden />
                  Nueva carpeta
                </button>
              ) : null}
            </div>

            {creatingFolder && canManageFolders ? (
              <div className="px-5 mb-2 flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <input
                    autoFocus
                    value={newFolderLabel}
                    onChange={(e) => setNewFolderLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        createFolderFromRail();
                      }
                      if (e.key === 'Escape') {
                        setCreatingFolder(false);
                        setNewFolderLabel('');
                        setCreateFolderError(null);
                      }
                    }}
                    placeholder="Nombre de la carpeta"
                    className="flex-1 min-w-0 rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-xs text-text-main outline-none focus:ring-1 focus:ring-primary"
                  />
                  <button
                    type="button"
                    disabled={pending}
                    onClick={createFolderFromRail}
                    className="shrink-0 rounded-lg bg-primary px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                  >
                    Crear
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingFolder(false);
                      setNewFolderLabel('');
                      setCreateFolderError(null);
                    }}
                    className="shrink-0 rounded-lg border border-border-subtle px-2 py-1.5 text-[11px] font-semibold text-text-muted hover:bg-surface-alt"
                  >
                    Cancelar
                  </button>
                </div>
                {createFolderError ? (
                  <p className="text-[10px] text-red-600" role="alert">
                    {createFolderError}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div
              className="chat-folder-rail-scroll"
              onDragOver={(e) => {
                if (!draggingFolderId && !draggingConvId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
              }}
              onDrop={(e) => {
                e.preventDefault();
                const convId = e.dataTransfer.getData(CONV_DND);
                if (convId) {
                  setDraggingConvId(null);
                  setConvDropTarget(null);
                  return;
                }
                const slotId = e.dataTransfer.getData(FOLDER_DND);
                if (!canManageFolders || !slotId) return;
                const target =
                  folderDropIndex ?? lastFolderDropRef.current ?? railOrder.length;
                commitRailReorder(String(slotId), target);
                setDraggingFolderId(null);
                setFolderDrop(null);
              }}
            >
              {railOrder.map((slotId, index) => {
                const showBefore =
                  folderChipsReorderable &&
                  draggingFolderId != null &&
                  folderDropIndex === index;
                const showAfter =
                  folderChipsReorderable &&
                  draggingFolderId != null &&
                  index === railOrder.length - 1 &&
                  folderDropIndex === railOrder.length;

                if (slotId === RAIL_ALL) {
                  return (
                    <div key={RAIL_ALL} className="flex items-center shrink-0">
                      <FolderDropIndicator active={showBefore} />
                      <div
                        className={
                          draggingFolderId === RAIL_ALL
                            ? 'opacity-30 scale-95 transition-transform duration-150'
                            : 'transition-transform duration-150'
                        }
                      >
                        <FolderDropChip
                          active={folderFilter === 'all'}
                          draggable={folderChipsReorderable}
                          onClick={() => {
                            if (suppressChipClickRef.current) {
                              suppressChipClickRef.current = false;
                              return;
                            }
                            setFolderChip('all');
                          }}
                          onDragStart={(e) => {
                            if (!folderChipsReorderable) return;
                            e.dataTransfer.setData(FOLDER_DND, RAIL_ALL);
                            e.dataTransfer.effectAllowed = 'move';
                            setDraggingFolderId(RAIL_ALL);
                            setFolderDrop(null);
                          }}
                          onDragEnd={() => {
                            setDraggingFolderId(null);
                            setFolderDrop(null);
                          }}
                          onDragOverFolder={(e) => {
                            if (!folderChipsReorderable || !draggingFolderId) {
                              return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = 'move';
                            const rect = (
                              e.currentTarget as HTMLElement
                            ).getBoundingClientRect();
                            const after =
                              e.clientX > rect.left + rect.width / 2;
                            setFolderDrop(after ? index + 1 : index);
                          }}
                          onDropConv={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const slotDrag = e.dataTransfer.getData(FOLDER_DND);
                            if (canManageFolders && slotDrag) {
                              const target =
                                folderDropIndex ??
                                lastFolderDropRef.current ??
                                index;
                              commitRailReorder(String(slotDrag), target);
                              setDraggingFolderId(null);
                              setFolderDrop(null);
                            }
                          }}
                        >
                          {folderChipsReorderable ? (
                            <GripVertical
                              className="w-3 h-3 opacity-50"
                              aria-hidden
                            />
                          ) : null}
                          Todas
                        </FolderDropChip>
                      </div>
                      <FolderDropIndicator active={showAfter} />
                    </div>
                  );
                }

                if (slotId === RAIL_NONE) {
                  return (
                    <div key={RAIL_NONE} className="flex items-center shrink-0">
                      <FolderDropIndicator active={showBefore} />
                      <div
                        className={
                          draggingFolderId === RAIL_NONE
                            ? 'opacity-30 scale-95 transition-transform duration-150'
                            : 'transition-transform duration-150'
                        }
                      >
                        <FolderDropChip
                          active={folderFilter === 'none'}
                          highlight={convDropTarget === 'none'}
                          dropFlash={dropFlash === 'none'}
                          receiveTick={dropFlash === 'none' ? receiveTick : 0}
                          dropReady={isDraggingConv}
                          draggable={folderChipsReorderable}
                          onClick={() => {
                            if (suppressChipClickRef.current) {
                              suppressChipClickRef.current = false;
                              return;
                            }
                            setFolderChip('none');
                          }}
                          onDragStart={(e) => {
                            if (!folderChipsReorderable) return;
                            e.dataTransfer.setData(FOLDER_DND, RAIL_NONE);
                            e.dataTransfer.effectAllowed = 'move';
                            setDraggingFolderId(RAIL_NONE);
                            setFolderDrop(null);
                          }}
                          onDragEnd={() => {
                            setDraggingFolderId(null);
                            setFolderDrop(null);
                          }}
                          onDragOverFolder={(e) => {
                            if (!folderChipsReorderable || !draggingFolderId) {
                              return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = 'move';
                            const rect = (
                              e.currentTarget as HTMLElement
                            ).getBoundingClientRect();
                            const after =
                              e.clientX > rect.left + rect.width / 2;
                            setFolderDrop(after ? index + 1 : index);
                          }}
                          onDragOverConv={(e) => {
                            if (!draggingConvId) return;
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = 'move';
                            setConvDropTarget('none');
                          }}
                          onDragLeaveConv={() => {
                            setConvDropTarget((cur) =>
                              cur === 'none' ? null : cur,
                            );
                          }}
                          onDropConv={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const convId = e.dataTransfer.getData(CONV_DND);
                            const slotDrag = e.dataTransfer.getData(FOLDER_DND);
                            setDraggingConvId(null);
                            setConvDropTarget(null);
                            if (convId) {
                              moveConversation(convId, null);
                              return;
                            }
                            if (canManageFolders && slotDrag) {
                              const target =
                                folderDropIndex ??
                                lastFolderDropRef.current ??
                                index;
                              commitRailReorder(String(slotDrag), target);
                              setDraggingFolderId(null);
                              setFolderDrop(null);
                            }
                          }}
                        >
                          {folderChipsReorderable ? (
                            <GripVertical
                              className="w-3 h-3 opacity-50"
                              aria-hidden
                            />
                          ) : (
                            <Folder className="w-3 h-3 opacity-70" aria-hidden />
                          )}
                          Sin carpeta{unfiled > 0 ? ` · ${unfiled}` : ''}
                        </FolderDropChip>
                      </div>
                      <FolderDropIndicator active={showAfter} />
                    </div>
                  );
                }

                const f = folders.find((x) => sameFolderId(x.id, slotId));
                if (!f) return null;
                const folderId = String(f.id);
                if (renamingFolderId === folderId) {
                  return (
                    <div key={folderId} className="flex items-center shrink-0">
                      <input
                        autoFocus
                        value={renameLabel}
                        onChange={(e) => setRenameLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitRename();
                          }
                          if (e.key === 'Escape') {
                            setRenamingFolderId(null);
                            setRenameLabel('');
                            setManageError(null);
                          }
                        }}
                        onBlur={() => commitRename()}
                        className="w-[9.5rem] rounded-full border border-primary/40 bg-surface px-3 py-1.5 text-xs text-text-main outline-none focus:ring-1 focus:ring-primary"
                        aria-label="Nuevo nombre de carpeta"
                      />
                    </div>
                  );
                }

                return (
                  <div key={folderId} className="flex items-center shrink-0">
                    <FolderDropIndicator active={showBefore} />
                    <div
                      className={
                        draggingFolderId === folderId
                          ? 'opacity-30 scale-95 transition-transform duration-150'
                          : 'transition-transform duration-150'
                      }
                    >
                      <FolderDropChip
                        active={folderFilter === folderId}
                        highlight={convDropTarget === folderId}
                        dropFlash={dropFlash === folderId}
                        receiveTick={
                          dropFlash === folderId ? receiveTick : 0
                        }
                        dropReady={isDraggingConv}
                        draggable={folderChipsReorderable}
                        onClick={() => {
                          if (suppressChipClickRef.current) {
                            suppressChipClickRef.current = false;
                            return;
                          }
                          setFolderChip(folderId);
                        }}
                        onContextMenu={
                          canManageFolders
                            ? (e) => {
                                e.preventDefault();
                                openFolderMenu(folderId, e.clientX, e.clientY);
                              }
                            : undefined
                        }
                        onLongPress={
                          canManageFolders
                            ? (point) =>
                                openFolderMenu(folderId, point.x, point.y)
                            : undefined
                        }
                        onDragStart={(e) => {
                          if (!folderChipsReorderable) return;
                          e.dataTransfer.setData(FOLDER_DND, folderId);
                          e.dataTransfer.effectAllowed = 'move';
                          setDraggingFolderId(folderId);
                          setFolderDrop(null);
                        }}
                        onDragEnd={() => {
                          setDraggingFolderId(null);
                          setFolderDrop(null);
                        }}
                        onDragOverFolder={(e) => {
                          if (!folderChipsReorderable || !draggingFolderId) {
                            return;
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = 'move';
                          const rect = (
                            e.currentTarget as HTMLElement
                          ).getBoundingClientRect();
                          const after =
                            e.clientX > rect.left + rect.width / 2;
                          setFolderDrop(after ? index + 1 : index);
                        }}
                        onDragOverConv={(e) => {
                          if (!draggingConvId) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = 'move';
                          setConvDropTarget(folderId);
                        }}
                        onDragLeaveConv={() => {
                          setConvDropTarget((cur) =>
                            cur === folderId ? null : cur,
                          );
                        }}
                        onDropConv={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const convId = e.dataTransfer.getData(CONV_DND);
                          const slotDrag = e.dataTransfer.getData(FOLDER_DND);
                          setDraggingConvId(null);
                          setConvDropTarget(null);
                          if (convId) {
                            moveConversation(convId, folderId);
                            return;
                          }
                          if (canManageFolders && slotDrag) {
                            const target =
                              folderDropIndex ??
                              lastFolderDropRef.current ??
                              index;
                            commitRailReorder(String(slotDrag), target);
                            setDraggingFolderId(null);
                            setFolderDrop(null);
                          }
                        }}
                      >
                        {folderChipsReorderable ? (
                          <GripVertical
                            className="w-3 h-3 opacity-50"
                            aria-hidden
                          />
                        ) : (
                          <Folder className="w-3 h-3 opacity-70" aria-hidden />
                        )}
                        {f.label}
                        {` · ${f.conversationCount ?? 0}`}
                      </FolderDropChip>
                    </div>
                    <FolderDropIndicator active={showAfter} />
                  </div>
                );
              })}
            </div>

            {folderMenu ? (
              <div
                role="menu"
                aria-label="Acciones de carpeta"
                className="fixed z-50 min-w-[10rem] rounded-lg border border-border-subtle bg-surface py-1 shadow-lg"
                style={{
                  left: Math.min(folderMenu.x, window.innerWidth - 180),
                  top: Math.min(folderMenu.y, window.innerHeight - 100),
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-xs font-semibold text-text-main hover:bg-surface-alt"
                  onClick={() => beginRename(folderMenu.folderId)}
                >
                  Renombrar
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-xs font-semibold text-red-600 hover:bg-red-50"
                  onClick={() => archiveFolder(folderMenu.folderId)}
                >
                  Eliminar
                </button>
              </div>
            ) : null}
          </div>
        )}
        {(moveError ||
          manageError ||
          (createFolderError && !creatingFolder)) && (
          <p className="mt-2 text-xs text-red-600" role="alert">
            {moveError ?? manageError ?? createFolderError}
          </p>
        )}
      </div>

      <div className="flex-grow overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="p-4 text-sm text-text-muted text-center">
            {hasActiveFilters ? 'Sin resultados' : 'No hay conversaciones.'}
          </div>
        ) : (
          filtered.map((c) => {
            const isActive = c.id === activeId;
            const isInactive =
              !c.needsHumanIntervention && !c.isHumanInTheLoop;
            const { title, subtitle } = getContactDisplay(c);
            const label = folderLabel(c.folderId);
            const isDragging = draggingConvId === c.id;
            return (
              <div
                key={c.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(CONV_DND, c.id);
                  e.dataTransfer.effectAllowed = 'move';
                  const ghost = dragGhostRef.current;
                  if (ghost) {
                    ghost.textContent = title;
                    ghost.style.display = 'inline-flex';
                    e.dataTransfer.setDragImage(ghost, 16, 16);
                    window.requestAnimationFrame(() => {
                      ghost.style.display = 'none';
                    });
                  }
                  setDraggingConvId(c.id);
                }}
                onDragEnd={() => {
                  setDraggingConvId(null);
                  setConvDropTarget(null);
                }}
                className={`relative border-b border-border-subtle ${
                  isDragging ? 'chat-conv-dragging' : ''
                } ${
                  isActive
                    ? 'bg-primary-soft/40'
                    : `hover:bg-surface-alt ${isInactive ? 'opacity-70' : ''}`
                }`}
              >
                <Link
                  href={`${CHAT_CONSOLE_BASE}/${c.id}`}
                  scroll={false}
                  className="p-5 flex gap-4 cursor-grab active:cursor-grabbing"
                >
                  <ChannelAvatar
                    channel={c.channel}
                    initials={getInitials(c)}
                    active={isActive}
                  />
                  <div className="flex-grow min-w-0">
                    <div className="flex justify-between items-start gap-2">
                      <h3 className="font-bold text-sm truncate pr-1 min-w-0 leading-tight">
                        {title}
                      </h3>
                      <span
                        className="text-[10px] text-text-muted font-semibold whitespace-nowrap shrink-0"
                        suppressHydrationWarning
                      >
                        {formatMessageClock(c.lastMessageDate)}
                      </span>
                    </div>
                    {subtitle ? (
                      <p className="text-[11px] text-text-muted truncate mt-0.5 leading-tight">
                        {subtitle}
                      </p>
                    ) : null}
                    <span
                      className="mt-1 flex items-center gap-px"
                      aria-label={
                        typeof c.rating === 'number'
                          ? `Calificación ${c.rating} de 5`
                          : 'Sin calificación'
                      }
                      title={
                        typeof c.rating === 'number'
                          ? `Calificación ${c.rating} de 5`
                          : 'Sin calificación'
                      }
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <svg
                          key={n}
                          className={`w-2.5 h-2.5 ${
                            typeof c.rating === 'number' && n <= c.rating
                              ? 'text-secondary'
                              : 'text-border-subtle'
                          }`}
                          fill="currentColor"
                          viewBox="0 0 24 24"
                          aria-hidden
                        >
                          <path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z" />
                        </svg>
                      ))}
                    </span>
                    <p className="text-[12px] text-text-muted truncate mt-1">
                      {c.lastMessagePreview ?? 'Sin mensajes'}
                    </p>
                    {label && (
                      <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-text-muted">
                        <Folder className="w-3 h-3" aria-hidden />
                        {label}
                      </p>
                    )}
                  </div>
                  {c.needsHumanIntervention && (
                    <span
                      className="w-2 h-2 rounded-full bg-secondary mt-2 shrink-0"
                      aria-label="Prioridad"
                      title="Prioridad"
                    />
                  )}
                </Link>
              </div>
            );
          })
        )}
      </div>
      <div
        ref={dragGhostRef}
        aria-hidden
        className="chat-drag-ghost"
      />
    </aside>
  );
}

function FolderDropIndicator({ active }: { active: boolean }) {
  return (
    <div
      aria-hidden
      className={`shrink-0 self-stretch my-0.5 transition-all duration-150 ease-out ${
        active
          ? 'w-1 bg-primary opacity-100 mx-0.5 rounded-full'
          : 'w-0 opacity-0'
      }`}
    />
  );
}

function FolderDropChip({
  active,
  highlight,
  dropReady,
  dropFlash,
  receiveTick = 0,
  draggable,
  onClick,
  children,
  onDragStart,
  onDragEnd,
  onDragOverFolder,
  onDragOverConv,
  onDragLeaveConv,
  onDropConv,
  onContextMenu,
  onLongPress,
}: {
  active: boolean;
  highlight?: boolean;
  dropReady?: boolean;
  dropFlash?: boolean;
  receiveTick?: number;
  draggable?: boolean;
  onClick: () => void;
  children: ReactNode;
  onDragStart?: (e: DragEvent<HTMLButtonElement>) => void;
  onDragEnd?: () => void;
  onDragOverFolder?: (e: DragEvent<HTMLButtonElement>) => void;
  onDragOverConv?: (e: DragEvent<HTMLButtonElement>) => void;
  onDragLeaveConv?: () => void;
  onDropConv?: (e: DragEvent<HTMLButtonElement>) => void;
  onContextMenu?: (e: MouseEvent<HTMLButtonElement>) => void;
  onLongPress?: (point: { x: number; y: number }) => void;
}) {
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);

  function clearLongPress() {
    if (longPressTimerRef.current != null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }

  useEffect(() => {
    const el = chipRef.current;
    if (!dropFlash || !el || receiveTick < 1) return;

    // Hard Sellium emerald — independent of CSS vars / Tailwind.
    const anim = el.animate(
      [
        {
          transform: 'scale(0.9)',
          backgroundColor: '#0E8A66',
          color: '#ffffff',
          borderColor: '#0A6B4F',
          boxShadow: '0 0 0 0 rgba(18,184,134,0)',
          offset: 0,
        },
        {
          transform: 'scale(1.14)',
          backgroundColor: '#12B886',
          color: '#ffffff',
          borderColor: '#0E8A66',
          boxShadow:
            '0 14px 30px -8px rgba(18,184,134,0.75), 0 0 0 7px rgba(18,184,134,0.35)',
          offset: 0.35,
        },
        {
          transform: 'scale(1.04)',
          backgroundColor: '#12B886',
          color: '#ffffff',
          borderColor: '#0E8A66',
          boxShadow: '0 6px 16px -8px rgba(18,184,134,0.45)',
          offset: 0.7,
        },
        {
          transform: 'scale(1)',
          backgroundColor: '#D1FAE5',
          color: '#0E8A66',
          borderColor: '#12B886',
          boxShadow: '0 0 0 0 rgba(18,184,134,0)',
          offset: 1,
        },
      ],
      {
        duration: DROP_RECEIVE_MS,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards',
      },
    );

    return () => {
      anim.cancel();
    };
  }, [dropFlash, receiveTick]);

  return (
    <button
      ref={chipRef}
      type="button"
      draggable={draggable}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onPointerDown={(e) => {
        if (!onLongPress) return;
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
        clearLongPress();
        const x = e.clientX;
        const y = e.clientY;
        longPressTimerRef.current = window.setTimeout(() => {
          longPressTimerRef.current = null;
          onLongPress({ x, y });
        }, LONG_PRESS_MS);
      }}
      onPointerUp={clearLongPress}
      onPointerCancel={clearLongPress}
      onPointerLeave={clearLongPress}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        onDragOverFolder?.(e);
        onDragOverConv?.(e);
      }}
      onDragLeave={onDragLeaveConv}
      onDrop={onDropConv}
      className={`chat-folder-chip shrink-0 inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold border ${
        dropFlash
          ? 'chat-folder-chip--received'
          : highlight
            ? 'chat-folder-chip--over'
            : dropReady
              ? 'chat-folder-chip--ready'
              : active
                ? 'bg-primary-soft text-primary border-primary/20'
                : 'text-text-muted hover:bg-surface-alt border-border-subtle bg-surface'
      } ${draggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      {children}
    </button>
  );
}
