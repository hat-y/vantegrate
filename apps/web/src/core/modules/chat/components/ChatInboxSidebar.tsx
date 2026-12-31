'use client';

/**
 * ChatInboxSidebar — conversation list with HITL chips + org folders +
 * Salesforce-like FilterPanel (AND-only; asked to the server when wired to it).
 *
 * Lives in src/core — shared console chrome (folder rail + DnD).
 * Folder manage matches back `requireAdmin` (no seeded manage_folders grant).
 */

import { CONSOLE_CHOSEN, CONSOLE_HOVER } from './chatConsoleModel';
import Link from 'next/link';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import dynamic from 'next/dynamic';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalStorage } from '@/core/hooks/useLocalStorage';
import { useMounted } from '@/core/modules/chat/lib/useMounted';
import { usePathname, useRouter } from 'next/navigation';
import {
  Folder,
  GripVertical,
  Plus,
  RefreshCw,
  Search,
  TriangleAlert,
  UserRound,
  X,
} from 'lucide-react';
import type { ChatFolder, Conversation } from '@/core/modules/chat/lib/chatClient';
import { formatListStamp } from '@/core/modules/chat/lib/chatInterventionWindow';
import { getInitials, getContactDisplay } from '@/core/lib/format';
import ChannelAvatar from '@/core/modules/chat/components/ChannelAvatar';
import { Avatar } from '@/core/components/ui/Avatar';
import ChatFilterPanelTrigger from '@/core/modules/chat/components/ChatFilterPanelTrigger';
import { useChatConsoleChrome } from '@/core/modules/chat/components/ChatConsoleChrome';
import ChatViewBar from '@/core/modules/chat/components/ChatViewBar';
import { chatKeys, fileCachedConversation, useOperatorsQuery } from '@/core/modules/chat/lib/chatConsoleQueries';
import { getConversation } from '@/core/modules/chat/lib/chatApi';

import ChatFolderPicker from '@/core/modules/chat/components/ChatFolderPicker';

const ChatBlockedContacts = dynamic(() => import('@/core/modules/chat/components/ChatBlockedContacts'));
import { useChatConsoleMode } from '@/core/modules/chat/components/ChatConsoleMode';
import ConsoleFilters from '@/core/modules/arconte/components/ConsoleFilters';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { CONSOLE_STATUS_TONE, chipText } from '@/core/modules/arconte/lib/console';
import { ChatViewsContext } from '@/core/modules/chat/components/ChatViewsContext';
import { fileErrorMessage, folderErrorMessage } from '@/core/modules/chat/lib/chatMessages';
import { ChatApiError } from '@/core/modules/chat/lib/chatApi';
import {
  availableViews,
  conversationExtras,
  withListContext,
  type ChatViewKey,
} from '@/core/modules/chat/components/chatConsoleModel';
import type { FilterCriterion } from '@/core/lib/filterOperators';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL } from '@/core/modules/chat/lib/chatToolGate';
import { CHAT_FOLDERS_GRANT } from '@/core/setup/permissions/featureCatalog';
import {
  type FolderFilter,
  conversationMatchesCriteria,
  criteriaFromChipChange,
  chipsFromCriteria,
  splitListCriteria,
} from '@/core/modules/chat/lib/conversationFilterMatch';

import './chatFolderDnD.css';

const FOLDER_DND = 'application/x-vantegrate-folder-id';
const CONV_DND = 'application/x-vantegrate-conversation-id';
const DROP_RECEIVE_MS = 720;
const RAIL_ORDER_KEY = 'vantegrate.chat.folderRailOrder';
const RAIL_ALL = 'all';
const RAIL_NONE = 'none';
const LONG_PRESS_MS = 480;

type RailSlotId = typeof RAIL_ALL | typeof RAIL_NONE | string;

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
    /\/(?:sellium\/chat-console|arconte\/consola|chat\/inbox)\/([^/?#]+)/,
  );
  return match?.[1];
}

/** Stable default: a fresh `[]` per render would re-sync the folders state forever. */
const NO_FOLDERS: ChatFolder[] = [];

interface ChatInboxSidebarProps {
  conversations: Conversation[];
  folders?: ChatFolder[];
  unfiledCount?: number;
  activeConversationId?: string;
  /** Extra icon actions in the inbox header (e.g. agent personality gear). */
  headerActions?: ReactNode;
  /** View selected on mount (deep link from the Sellium Panel). */
  initialView?: ChatViewKey;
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
  folders: foldersProp = NO_FOLDERS,
  unfiledCount = 0,
  activeConversationId,
  headerActions,
  initialView = 'all',
}: ChatInboxSidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { mode, basePath } = useChatConsoleMode();
  const arconte = mode === 'arconte';
  const activeId =
    activeConversationId ?? conversationIdFromPath(pathname);
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  // Rust folder admin requires `setup:manage` and its own grant (not a role key); hidden until
  // /me resolves and when it failed (permissions stay empty then).
  const mounted = useMounted();
  // The permissions may already be cached when this part hydrates; the server never has them.
  const canManageFolders =
    mounted &&
    !permsLoading && permissions.has('setup:manage') && permissions.has(CHAT_FOLDERS_GRANT);
  // Filing a conversation into a folder asks the grant to send.
  const canMove = mounted && !permsLoading && permissions.has(CHAT_TOOL.send);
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
  // Another set of counts (new answer, or another view) replaces the local adjustment, even when
  // its unfiled number is the one the previous set had.
  const [prevCounted, setPrevCounted] = useState({ foldersProp, unfiledCount });
  if (prevCounted.foldersProp !== foldersProp || prevCounted.unfiledCount !== unfiledCount) {
    setPrevCounted({ foldersProp, unfiledCount });
    setUnfiled(unfiledCount);
  }

  // Wired to the API (compact console): the search box and the paging belong to
  // the server list. Standalone, the loaded rows are searched locally.
  const server = useContext(ChatViewsContext);
  const [localSearch, setLocalSearch] = useState('');
  const searchQuery = server ? server.search : localSearch;
  const setSearchQuery = server ? server.setSearch : setLocalSearch;
  const [localView, setLocalView] = useState<ChatViewKey>(initialView);
  const view = server?.view ?? localView;
  const { breakpoint, listWidth } = useChatConsoleChrome();
  const phone = breakpoint === 'phone';
  const [folderFilter, setFolderFilter] = useState<FolderFilter>('all');
  const [localCriteria, setLocalCriteria] = useState<FilterCriterion[]>([]);
  const appliedCriteria = server?.criteria ?? localCriteria;
  const setAppliedCriteria = server?.setCriteria ?? setLocalCriteria;
  const [moveError, setMoveError] = useState<string | null>(null);
  // Moves the server has not confirmed: shown at once, dropped if they fail.
  const [moving, setMoving] = useState<ReadonlyMap<string, string | null>>(new Map());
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
  // Saved rail order lives in localStorage (external store). The effective
  // order is derived: saved order merged with the current folder ids.
  const [savedRailOrder, setSavedRailOrder] = useLocalStorage<unknown>(
    RAIL_ORDER_KEY,
    null,
  );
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
  const railOrder = useMemo(() => {
    const folderIds = folderIdsKey ? folderIdsKey.split(',') : [];
    const saved = Array.isArray(savedRailOrder)
      ? savedRailOrder.filter((id): id is string => typeof id === 'string')
      : null;
    return mergeRailOrder(saved, folderIds);
  }, [folderIdsKey, savedRailOrder]);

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

  const setFolderDrop = (index: number | null) => {
    lastFolderDropRef.current = index;
    setFolderDropIndex(index);
  };

  const views = useMemo(() => availableViews(undefined, mode), [mode]);
  const rows = useMemo(
    () =>
      moving.size === 0
        ? conversations
        : conversations.map((c) => (moving.has(c.id) ? { ...c, folderId: moving.get(c.id) ?? null } : c)),
    [conversations, moving],
  );
  const filtered = useMemo(() => {
    // The server answers most conditions. Here the rows only have to still meet what they came
    // for, so a chat just moved, closed or taken leaves at once; rows held from the previous
    // question are not filtered by the next one.
    const criteria = server ? [...server.answered, ...server.local] : appliedCriteria;
    const q = searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return rows.filter((c) => {
      if (!conversationMatchesCriteria(c, criteria)) return false;
      // A search looks in every loaded conversation; the view only applies without one.
      const viewDef = views.find((v) => v.key === view);
      // While the new page is in flight the rows are the previous view. Dropping
      // them here empties the list for a moment.
      if (!q && viewDef && !server?.holdingPrevious && !viewDef.match(c)) return false;
      if (q && !server) {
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
  }, [rows, searchQuery, appliedCriteria, view, views, server]);

  const queryClient = useQueryClient();
  // Only asked when a row has someone: their photo comes with the operators of the chat.
  const operators = useOperatorsQuery(conversations.some((c) => conversationExtras(c).assigneeName));
  const operatorPhotos = new Map(operators.data?.operators?.map((o) => [o.id, o.photoUrl]));
  const listRef = useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = useState(0);
  const rowHeight = arconte ? 76 : 56;
  useLayoutEffect(() => {
    setListHeight(listRef.current?.clientHeight ?? 0);
  }, [filtered.length, rowHeight]);
  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
  });
  const windowed = listHeight > 0;
  const painted = windowed
    ? virtualizer.getVirtualItems()
    : filtered.map((_, index) => ({ index, start: 0, key: index }));

  function warmConversation(id: string) {
    void queryClient.prefetchQuery({
      queryKey: chatKeys.conversation(id),
      queryFn: ({ signal }) => getConversation(id, signal),
    });
    if (typeof router.prefetch === 'function') router.prefetch(threadHref(id));
  }

  function threadHref(id: string) {
    return withListContext(`${basePath}/${id}`, view, searchQuery);
  }

  /** Every cached set of folder counts is stale after a change: the server counts again. */
  function refreshFolders() {
    void queryClient.invalidateQueries({ queryKey: ['chat-console', 'folders'] });
  }

  function setFolderChip(value: FolderFilter) {
    setFolderFilter(value);
    server?.setFolder(value);
    setAppliedCriteria((prev) =>
      criteriaFromChipChange(prev, { kind: 'folder', value }),
    );
  }

  function applyPanelCriteria(next: FilterCriterion[]) {
    setAppliedCriteria(next);
    // The chosen chip is one of the conditions: without a folder in them there is none.
    const chips = chipsFromCriteria(next, { status: 'all', folder: 'all' });
    setFolderFilter(chips.folder);
    server?.setFolder(chips.folder);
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
          setManageError(folderErrorMessage(res.status, 'rename'));
          return;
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
        refreshFolders();
      } catch {
        setManageError(folderErrorMessage(0, 'rename'));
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
          setManageError(folderErrorMessage(res.status, 'archive'));
          return;
        }
        const cleared = conversations.filter((c) =>
          sameFolderId(c.folderId, folderId),
        ).length;
        setFolders((prev) => prev.filter((f) => !sameFolderId(f.id, folderId)));
        setSavedRailOrder(railOrder.filter((id) => id !== folderId));
        setConversations((prev) =>
          prev.map((c) =>
            sameFolderId(c.folderId, folderId) ? { ...c, folderId: null } : c,
          ),
        );
        if (cleared > 0) setUnfiled((u) => u + cleared);
        void queryClient.invalidateQueries({ queryKey: ['chat-console', 'conversations'] });
        if (folderFilter === folderId) setFolderChip('all');
        if (renamingFolderId === folderId) {
          setRenamingFolderId(null);
          setRenameLabel('');
        }
        refreshFolders();
      } catch {
        setManageError(folderErrorMessage(0, 'archive'));
      }
    });
  }

  const refreshButton = (
    <button
      type="button"
      title="Refrescar"
      aria-label="Refrescar lista"
      disabled={refreshing || pending}
      onClick={refreshInbox}
      className={`inline-flex shrink-0 items-center justify-center rounded-lg border border-border-strong text-text-muted hover:bg-surface-alt disabled:opacity-60 ${
        phone ? 'h-11 w-11' : 'h-8 w-8'
      }`}
    >
      <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
    </button>
  );

  const searching = searchQuery.trim() !== '';
  const viewItems = views.map((v) => ({
    key: v.key,
    label: v.label,
    count: conversations.filter(v.match).length,
  }));

  function refreshInbox() {
    if (refreshing) return;
    setRefreshing(true);
    startTransition(() => {
      // The console re-queries the API (react-query polls it too); standalone
      // the page's server data is refreshed.
      if (server) server.refresh();
      else router.refresh();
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
      rows.find((c) => c.id === conversationId)?.folderId ?? null;
    const previousNormalized =
      previousFolderId == null ? null : String(previousFolderId);
    if (sameFolderId(previousNormalized, nextFolderId)) {
      // Still play catch feedback — drop was acknowledged even if membership unchanged.
      playFolderReceive(nextFolderId ?? 'none');
      return;
    }

    playFolderReceive(nextFolderId ?? 'none');

    setMoving((prev) => new Map(prev).set(conversationId, nextFolderId));
    const settle = () =>
      setMoving((prev) => {
        const next = new Map(prev);
        next.delete(conversationId);
        return next;
      });

    startTransition(async () => {
      try {
        const res = await fetch(`/api/chat/folder/${conversationId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderId: nextFolderId }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { code?: string };
          setMoveError(
            fileErrorMessage(new ChatApiError(res.status, body.code ?? null, '')),
          );
          settle();
          return;
        }
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId ? { ...c, folderId: nextFolderId } : c,
          ),
        );
        fileCachedConversation(queryClient, conversationId, nextFolderId);
        // The lists are asked again: the chat joins its new folder. Shown as moved until then.
        void queryClient
          .invalidateQueries({ queryKey: ['chat-console', 'conversations'] })
          .finally(settle);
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
        refreshFolders();
      } catch {
        setDropFlash(null);
        setMoveError(fileErrorMessage(new ChatApiError(0, null, '')));
        settle();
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
          setCreateFolderError(folderErrorMessage(res.status, 'create'));
          return;
        }
        const folder = (await res.json()) as ChatFolder;
        const folderId = String(folder.id);
        setFolders((prev) => sortFolders([...prev, folder]));
        setSavedRailOrder(
          railOrder.includes(folderId) ? railOrder : [...railOrder, folderId],
        );
        setNewFolderLabel('');
        setCreatingFolder(false);
        setFolderChip(folderId);
        refreshFolders();
      } catch {
        setCreateFolderError(folderErrorMessage(0, 'create'));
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
    setSavedRailOrder(next);
    const rollback = () => {
      setSavedRailOrder(railOrder);
      setFolders(sortFolders(foldersProp));
      setMoveError('No se pudo reordenar las carpetas.');
    };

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
        if (results.some((r) => !r.ok)) rollback();
        else refreshFolders();
      } catch {
        rollback();
      }
    });
  }

  const hasActiveFilters =
    searching || appliedCriteria.length > 0 || folderFilter !== 'all' || view !== 'all';

  // Several folders, or any of them, come only from the panel: «Todas» is not what is asked.
  const saidFolders = splitListCriteria(appliedCriteria).filter.folder;
  const shownFolder = saidFolders ?? folderFilter;
  const folderChosen = (value: FolderFilter) => shownFolder.split(',').includes(value);

  // With the server, the folder it is asked for; alone, the chosen chip.
  const countedFolder = server ? server.folder : folderFilter;
  const oneFolder = folders.find((f) => sameFolderId(f.id, countedFolder));
  const resultsIn =
    countedFolder === 'all'
      ? 'en todas'
      : countedFolder === 'none'
        ? 'sin carpeta'
        : oneFolder
          ? 'en la carpeta'
          : 'en las carpetas elegidas';
  // The search looks where the list does.
  const searchLabel = arconte
    ? 'Buscar proveedor, comprobante o código'
    : countedFolder === 'all'
      ? 'Buscar en todas las conversaciones'
      : `Buscar en ${countedFolder === 'none' ? 'Sin carpeta' : (oneFolder?.label ?? 'las carpetas elegidas')}`;
  // The rows on screen are of another folder: their number would not be true.
  const countUnknown = server?.loadFailed || server?.stale;
  const loadingList =
    server != null && (server.holdingPrevious || (server.narrowed && server.listPending));
  // Some condition only filtered the loaded rows: their number is not a total.
  const partial = (server?.local.length ?? 0) > 0;

  // A phone has one control for the folders (ChatFolderPicker) instead of the row of chips.
  const showFolderRail = !phone;
  const moveFolder = (folderId: string, step: -1 | 1) => {
    const ids = railOrder.filter((id) => folders.some((f) => sameFolderId(f.id, id)));
    const neighbour = ids[ids.indexOf(folderId) + step];
    if (neighbour === undefined) return;
    commitRailReorder(folderId, railOrder.indexOf(neighbour) + (step > 0 ? 1 : 0));
  };
  const isDraggingConv = draggingConvId != null;
  /** While filing a chat, chips must not be reorder-draggable or drops fight the drag source. */
  const folderChipsReorderable = canManageFolders && !isDraggingConv;

  return (
    <aside
      aria-label="Bandeja de conversaciones"
      className={`flex h-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-card ${
        phone ? 'w-full flex-col' : ''
      }`}
    >
      <ChatViewBar
        views={viewItems}
        current={searching ? null : view}
        onSelect={(key) => {
          if (server) server.select(key);
          else setLocalView(key);
          setSearchQuery('');
        }}
      />
      <section
        aria-label="Lista de conversaciones"
        style={phone ? undefined : { width: `var(--chat-list-width, ${listWidth}px)` }}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
      <div className="border-b border-border-subtle p-2">
        <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
            aria-hidden
          />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault();
                setSearchQuery('');
              }
            }}
            className={`w-full rounded-lg border border-border-subtle bg-surface pl-9 pr-9 text-text-main outline-none placeholder:text-text-placeholder focus:border-primary focus:ring-1 focus:ring-primary ${
              phone ? 'h-11 text-base' : 'h-8 text-sm'
            }`}
            placeholder={searchLabel}
            type="search"
            data-search="list"
            aria-label={searchLabel}
          />
          {searching ? (
            <button
              type="button"
              aria-label="Borrar búsqueda"
              onClick={() => setSearchQuery('')}
              className={`absolute right-0.5 top-1/2 inline-flex -translate-y-1/2 items-center justify-center rounded text-text-muted hover:bg-surface-alt ${
                phone ? 'h-11 w-11' : 'h-6 w-6'
              }`}
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          ) : null}
        </div>
        {phone ? refreshButton : null}
        </div>
        <div className="mt-2 flex items-center gap-2 text-xs text-text-muted">
          <ChatFilterPanelTrigger
            folders={folders}
            criteria={appliedCriteria}
            onApply={applyPanelCriteria}
          />
          {phone && (folders.length > 0 || canManageFolders) ? (
            <ChatFolderPicker
              folders={railOrder.flatMap((id) => folders.filter((f) => sameFolderId(f.id, id)))}
              unfiled={unfiled}
              countsUnknown={server?.foldersFailed}
              current={shownFolder}
              canManage={canManageFolders}
              pending={pending}
              error={manageError ?? createFolderError}
              newLabel={newFolderLabel}
              creating={creatingFolder}
              renamingId={renamingFolderId}
              renameLabel={renameLabel}
              onSelect={setFolderChip}
              onCreating={(on) => {
                setCreatingFolder(on);
                setNewFolderLabel('');
                setCreateFolderError(null);
              }}
              onNewLabel={setNewFolderLabel}
              onCreate={createFolderFromRail}
              onRenaming={(id) => {
                if (id) return beginRename(id);
                setRenamingFolderId(null);
                setRenameLabel('');
                setManageError(null);
              }}
              onRenameLabel={setRenameLabel}
              onRename={commitRename}
              onDelete={archiveFolder}
              onMove={moveFolder}
            />
          ) : null}
          <span className={phone ? 'shrink-0' : 'min-w-0 flex-1 truncate'} role="status">
            {countUnknown
              ? '— conversaciones'
              : partial
              ? `${filtered.length} entre las cargadas`
              : searching
              ? `${filtered.length}${server?.hasMore ? '+' : ''} ${filtered.length === 1 ? 'resultado' : 'resultados'} ${resultsIn}`
              : `${filtered.length}${server?.hasMore ? '+' : ''} ${filtered.length === 1 ? 'conversación' : 'conversaciones'}`}
          </span>
          {headerActions}
          {server ? <ChatBlockedContacts phone={phone} /> : null}
          {phone ? null : refreshButton}
        </div>

        {arconte && server?.arconte ? (
          <ConsoleFilters filters={server.arconte.filters} onChange={server.arconte.setFilters} />
        ) : null}

        {showFolderRail && (
          <div
            className={`-mx-2 mt-2 pt-2 border-t transition-colors ${
              isDraggingConv
                ? 'chat-folder-rail--active border-primary/30'
                : 'border-border-subtle'
            }`}
            role="group"
            aria-label="Carpetas"
          >
            <div className="px-2 mb-2 flex items-center justify-between gap-2 min-h-[1.5rem]">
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
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-primary hover:bg-primary-soft transition-colors ${
                    phone ? 'min-h-11' : ''
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden />
                  Nueva carpeta
                </button>
              ) : null}
            </div>

            {creatingFolder && canManageFolders ? (
              <div className="px-2 mb-2 flex flex-col gap-1.5">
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
                    className="flex-1 min-w-0 rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-xs max-md:min-h-11 text-text-main outline-none focus:ring-1 focus:ring-primary"
                  />
                  <button
                    type="button"
                    disabled={pending}
                    onClick={createFolderFromRail}
                    className="shrink-0 rounded-lg bg-primary px-2.5 py-1.5 max-md:min-h-11 text-[11px] font-semibold text-white disabled:opacity-50"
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
                    className="shrink-0 rounded-lg border border-border-subtle px-2 py-1.5 max-md:min-h-11 text-[11px] font-semibold text-text-muted hover:bg-surface-alt"
                  >
                    Cancelar
                  </button>
                </div>
                {createFolderError ? (
                  <p className="text-[10px] text-status-danger" role="alert">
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
                          active={folderChosen('all')}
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
                          active={folderChosen('none')}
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
                          Sin carpeta{server?.foldersFailed ? ' · —' : unfiled > 0 ? ` · ${unfiled}` : ''}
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
                        className="w-[9.5rem] max-md:min-h-11 rounded-full border border-primary/40 bg-surface px-3 py-1.5 text-xs text-text-main outline-none focus:ring-1 focus:ring-primary"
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
                        active={folderChosen(folderId)}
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
                        {` · ${server?.foldersFailed ? '—' : (f.conversationCount ?? 0)}`}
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
                  className="w-full px-3 py-2 max-md:min-h-11 text-left text-xs font-semibold text-text-main hover:bg-surface-alt"
                  onClick={() => beginRename(folderMenu.folderId)}
                >
                  Renombrar
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 max-md:min-h-11 text-left text-xs font-semibold text-status-danger hover:bg-red-50"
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
          <p className="mt-2 text-xs text-status-danger" role="alert">
            {moveError ?? manageError ?? createFolderError}
          </p>
        )}
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="chat-list-scroll">
        {server?.loadFailed ? (
          <div className="p-4 text-center text-sm text-status-danger">
            <p role="alert">No se pudo cargar la lista de conversaciones.</p>
            <button
              type="button"
              onClick={server.refresh}
              className="mt-3 inline-flex h-8 max-md:h-11 items-center rounded-lg border border-border-strong px-3 text-sm font-semibold text-text-main hover:bg-surface-alt"
            >
              Reintentar
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-4 text-center text-sm text-text-muted">
            {loadingList
              ? 'Cargando conversaciones…'
              : hasActiveFilters
              ? 'Sin resultados'
              : arconte
                ? 'No hay conversaciones con documentos para este filtro.'
                : 'No hay conversaciones.'}
          </div>
        ) : (
          <div style={windowed ? { height: virtualizer.getTotalSize(), position: 'relative' } : undefined}>
          {painted.map((virtualRow) => {
            const c = filtered[virtualRow.index];
            const isActive = c.id === activeId;
            const { title } = getContactDisplay(c);
            const label = folderLabel(c.folderId);
            const extras = conversationExtras(c);
            const isDragging = draggingConvId === c.id;
            return (
              <div
                key={c.id}
                style={
                  windowed
                    ? {
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${virtualRow.start}px)`,
                      }
                    : undefined
                }
                draggable={canMove}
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
                } ${isActive ? CONSOLE_CHOSEN : CONSOLE_HOVER}`}
              >
                <Link
                  href={threadHref(c.id)}
                  scroll={false}
                  onClick={server?.commitSearch}
                  onMouseEnter={() => warmConversation(c.id)}
                  onFocus={() => warmConversation(c.id)}
                  aria-current={isActive ? 'true' : undefined}
                  className={`grid cursor-grab grid-cols-[28px_1fr] items-center gap-2 pl-2.5 pr-2 active:cursor-grabbing ${
                    arconte ? 'min-h-[4.75rem] py-1.5' : 'h-14'
                  }`}
                >
                  <ChannelAvatar channel={c.channel} initials={getInitials(c)} size="sm" active={isActive} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate text-sm leading-5 ${extras.isUnread ? 'font-bold' : 'font-medium'}`}>
                        {title}
                      </span>
                      <time className="shrink-0 text-xs tabular-nums text-text-muted" suppressHydrationWarning>
                        {formatListStamp(c.lastMessageDate)}
                      </time>
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs leading-4 text-text-muted">
                        {c.lastMessagePreview ?? 'Sin mensajes'}
                      </span>

                      <span className="ml-1 inline-flex shrink-0 items-center gap-2">
                        {label ? (
                          <span role="img" aria-label={`Carpeta ${label}`} title={`Carpeta ${label}`}>
                            <Folder className="h-4 w-4 text-text-muted" aria-hidden />
                          </span>
                        ) : null}
                        {c.needsHumanIntervention && !c.isClosed ? (
                          <span role="img" aria-label="Necesita una persona" title="Necesita una persona">
                            <TriangleAlert className="h-4 w-4 text-status-warning" aria-hidden />
                          </span>
                        ) : null}
                        {c.isHumanInTheLoop && !c.isClosed ? (
                          <span role="img" aria-label="Atiende una persona (HITL)" title="Atiende una persona (HITL)">
                            <UserRound className="h-4 w-4 text-text-main" aria-hidden />
                          </span>
                        ) : null}
                        {extras.isUnread ? (
                          <span role="img" aria-label="No leída" title="No leída" className="h-2 w-2 rounded-full bg-status-info" />
                        ) : null}
                        {extras.assigneeName ? (
                          <Avatar
                            name={extras.assigneeName}
                            photoUrl={operatorPhotos.get(extras.assigneeId ?? '')}
                            size="sm"
                            className="border border-primary"
                            label={`Asignada a ${extras.assigneeName}`}
                          />
                        ) : null}
                      </span>
                    </span>
                    {arconte && extras.latestDocument ? (
                      <span className="flex min-w-0 items-center gap-1">
                        <StatusBadge status={CONSOLE_STATUS_TONE[extras.latestDocument.status] ?? 'neutral'}>
                          {chipText(extras.latestDocument)}
                        </StatusBadge>
                        {(extras.documentCount ?? 0) > 1 ? (
                          <span className="text-xs text-text-muted">+{(extras.documentCount ?? 1) - 1}</span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                </Link>
              </div>
            );
          })}
          </div>
        )}
        {server?.hasMore ? (
          <div className="flex flex-col items-center gap-1 p-3">
            {server.loadMoreFailed ? (
              <p className="text-xs text-status-danger" role="alert">
                No se pudieron cargar más conversaciones.
              </p>
            ) : null}
            <button
              type="button"
              disabled={server.loadingMore}
              onClick={server.loadMore}
              className={`inline-flex items-center justify-center rounded-lg border border-border-strong px-3 text-sm font-semibold text-text-main hover:bg-surface-alt disabled:opacity-60 ${
                phone ? 'h-11' : 'h-8'
              }`}
            >
              {server.loadingMore ? 'Cargando…' : server.loadMoreFailed ? 'Reintentar' : 'Cargar más'}
            </button>
          </div>
        ) : null}
      </div>
      <div
        ref={dragGhostRef}
        aria-hidden
        className="chat-drag-ghost"
      />
      </section>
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

    // The navy of the tokens: a keyframe reads its variables like any style.
    const anim = el.animate(
      [
        {
          transform: 'scale(0.9)',
          backgroundColor: 'var(--color-primary)',
          color: '#ffffff',
          borderColor: 'var(--color-primary-strong)',
          boxShadow: '0 0 0 0 transparent',
          offset: 0,
        },
        {
          transform: 'scale(1.14)',
          backgroundColor: 'var(--color-primary)',
          color: '#ffffff',
          borderColor: 'var(--color-primary)',
          boxShadow:
            '0 14px 30px -8px color-mix(in srgb, var(--color-primary) 55%, transparent), 0 0 0 7px color-mix(in srgb, var(--color-primary) 25%, transparent)',
          offset: 0.35,
        },
        {
          transform: 'scale(1.04)',
          backgroundColor: 'var(--color-primary)',
          color: '#ffffff',
          borderColor: 'var(--color-primary)',
          boxShadow: '0 6px 16px -8px color-mix(in srgb, var(--color-primary) 35%, transparent)',
          offset: 0.7,
        },
        {
          transform: 'scale(1)',
          backgroundColor: 'var(--color-primary-soft)',
          color: 'var(--color-primary)',
          borderColor: 'var(--color-primary)',
          boxShadow: '0 0 0 0 transparent',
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
      aria-pressed={active}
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
      className={`chat-folder-chip max-md:min-h-11 shrink-0 inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold border ${
        dropFlash
          ? 'chat-folder-chip--received'
          : highlight
            ? 'chat-folder-chip--over'
            : dropReady
              ? 'chat-folder-chip--ready'
              : active
                ? `${CONSOLE_CHOSEN} border-primary/25`
                : `text-text-muted border-border-subtle bg-surface ${CONSOLE_HOVER}`
      } ${draggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      {children}
    </button>
  );
}
