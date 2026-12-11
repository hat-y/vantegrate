'use client';

/**
 * ChatInboxSidebar — conversation list with HITL chips + org folders +
 * Salesforce-like FilterPanel (AND-only). On the console, criteria the list
 * route understands are written to the URL and applied to the whole table.
 *
 * Lives in src/core — shared console chrome (folder rail + DnD).
 * Folder manage matches back `requireAdmin` (no seeded manage_folders grant).
 */

import Link from 'next/link';
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useLocalStorage } from '@/core/hooks/useLocalStorage';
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
import { formatMessageClock } from '@/core/modules/chat/lib/chatInterventionWindow';
import { getInitials, getContactDisplay } from '@/core/lib/format';
import ChannelAvatar from '@/core/modules/chat/components/ChannelAvatar';
import ChatBlockedContacts from '@/core/modules/chat/components/ChatBlockedContacts';
import ChatFilterPanelTrigger from '@/core/modules/chat/components/ChatFilterPanelTrigger';
import { useChatConsoleChrome } from '@/core/modules/chat/components/ChatConsoleChrome';
import ChatViewBar from '@/core/modules/chat/components/ChatViewBar';
import { ChatViewsContext } from '@/core/modules/chat/components/ChatViewsContext';
import {
  availableViews,
  chatConsoleBase,
  conversationExtras,
  type ChatViewKey,
} from '@/core/modules/chat/components/chatConsoleModel';
import type { FilterCriterion } from '@/core/lib/filterOperators';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import {
  type FolderFilter,
  conversationMatchesCriteria,
  criteriaFromChipChange,
  criteriaFromListFilter,
  chipsFromCriteria,
  splitListCriteria,
} from '@/core/modules/chat/lib/conversationFilterMatch';

import './chatFolderDnD.css';

const FOLDER_DND = 'application/x-vantegrate-folder-id';
const CONV_DND = 'application/x-vantegrate-conversation-id';
const ROW_PX = 57;
const LIST_OVERSCAN = 8;

/** Rows inside the scrollport. A list with no measured height (jsdom) paints every row. */
function rowWindowFor(count: number, el: HTMLElement | null, dragAt: number) {
  if (!el || el.clientHeight <= 0 || count === 0) return { start: 0, end: count };
  let start = Math.max(0, Math.floor(el.scrollTop / ROW_PX) - LIST_OVERSCAN);
  let end = Math.min(
    count,
    Math.ceil((el.scrollTop + el.clientHeight) / ROW_PX) + LIST_OVERSCAN,
  );
  if (dragAt >= 0) {
    start = Math.min(start, dragAt);
    end = Math.max(end, dragAt + 1);
  }
  return { start, end };
}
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
    /\/(?:sellium\/chat-console|arconte\/chat-console|chat\/inbox)\/([^/?#]+)/,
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
  const consoleBase = chatConsoleBase(pathname);
  const router = useRouter();
  const activeId =
    activeConversationId ?? conversationIdFromPath(pathname);
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  // Rust folder admin requires `setup:manage` (not a role key); hidden until
  // /me resolves and when it failed (permissions stay empty then).
  const canManageFolders = !permsLoading && permissions.has('setup:manage');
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

  // Wired to the API (compact console): the search box and the paging belong to
  // the server list. Standalone, the loaded rows are searched locally.
  const server = useContext(ChatViewsContext);
  const [localSearch, setLocalSearch] = useState('');
  const searchQuery = server ? server.search : localSearch;
  const setSearchQuery = server ? server.setSearch : setLocalSearch;
  const [localView, setLocalView] = useState<ChatViewKey>(initialView);
  // Wired to the API, the URL owns the view. Standalone, the bar owns it.
  const view = server ? server.view : localView;
  const { breakpoint, listWidth } = useChatConsoleChrome();
  const phone = breakpoint === 'phone';
  const [localFolder, setLocalFolder] = useState<FolderFilter>('all');
  // With a server list, this holds only the criteria the API cannot apply.
  // Standalone, it holds every criterion.
  const [heldCriteria, setHeldCriteria] = useState<FilterCriterion[]>([]);
  const shownCriteria = server
    ? [...criteriaFromListFilter(server.listFilter), ...heldCriteria]
    : heldCriteria;
  const folderFilter: FolderFilter = server
    ? server.listFilter.folder === 'none'
      ? 'none'
      : (server.listFilter.folder ?? 'all')
    : localFolder;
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

  const views = useMemo(() => availableViews(), []);
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return conversations.filter((c) => {
      if (!conversationMatchesCriteria(c, heldCriteria)) return false;
      // The API already applied the view. Filtering here would hide the previous
      // page while the next view is still in flight.
      const viewDef = views.find((v) => v.key === view);
      if (!server && !q && viewDef && !viewDef.match(c)) return false;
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
  }, [conversations, searchQuery, heldCriteria, view, views, server]);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const [rowWindow, setRowWindow] = useState<{ start: number; end: number } | null>(null);
  useEffect(() => {
    const el = listScrollRef.current;
    const measure = () => {
      const dragAt = draggingConvId
        ? filtered.findIndex((c) => c.id === draggingConvId)
        : -1;
      const next = rowWindowFor(filtered.length, el, dragAt);
      setRowWindow((prev) =>
        prev && prev.start === next.start && prev.end === next.end ? prev : next,
      );
    };
    measure();
    if (!el) return;
    el.addEventListener('scroll', measure, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [filtered, draggingConvId]);
  const rowStart = rowWindow?.start ?? 0;
  const rowEnd = rowWindow?.end ?? filtered.length;

  function setFolderChip(value: FolderFilter) {
    if (server) {
      server.setListFilter({
        ...server.listFilter,
        folder: value === 'all' ? undefined : value,
      });
      setHeldCriteria((prev) => prev.filter((c) => c.field !== 'folderId'));
      return;
    }
    setLocalFolder(value);
    setHeldCriteria((prev) =>
      criteriaFromChipChange(prev, { kind: 'folder', value }),
    );
  }

  function applyPanelCriteria(next: FilterCriterion[]) {
    if (server) {
      const split = splitListCriteria(next);
      server.setListFilter(split.filter);
      setHeldCriteria(split.extra);
      return;
    }
    setHeldCriteria(next);
    const chips = chipsFromCriteria(next, {
      status: 'all',
      folder: folderFilter,
    });
    setLocalFolder(chips.folder);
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
          // Rust problem: detail in `message`, title in `error`.
          const body = (await res.json().catch(() => ({}))) as {
            message?: string;
            error?: string;
          };
          throw new Error(body.message ?? body.error ?? `Error ${res.status}`);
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
          // Rust problem: detail in `message`, title in `error`.
          const body = (await res.json().catch(() => ({}))) as {
            message?: string;
            error?: string;
          };
          throw new Error(body.message ?? body.error ?? `Error ${res.status}`);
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
          // Rust problem: detail in `message`, title in `error`.
          const body = (await res.json().catch(() => ({}))) as {
            message?: string;
            error?: string;
          };
          throw new Error(body.message ?? body.error ?? `Error ${res.status}`);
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
          // Rust problem: detail in `message`, title in `error`.
          const body = (await res.json().catch(() => ({}))) as {
            message?: string;
            error?: string;
          };
          throw new Error(body.message ?? body.error ?? `Error ${res.status}`);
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
    setSavedRailOrder(next);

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
    searching || shownCriteria.length > 0 || folderFilter !== 'all' || view !== 'all';

  const showFolderRail = true;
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
          setSearchQuery('');
          if (server) server.select(key);
          else setLocalView(key);
        }}
      />
      <section
        aria-label="Lista de conversaciones"
        style={phone ? undefined : { width: listWidth }}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
      <div className="border-b border-border-subtle p-2">
        <div className="relative">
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
            placeholder="Buscar en todas las conversaciones"
            type="search"
            aria-label="Buscar en todas las conversaciones"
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
        <div className="mt-2 flex h-8 items-center gap-2 text-xs text-text-muted">
          <span className="min-w-0 flex-1 truncate" role="status">
            {searching
              ? `${filtered.length}${server?.hasMore ? '+' : ''} ${filtered.length === 1 ? 'resultado' : 'resultados'} en todas`
              : `${filtered.length}${server?.hasMore ? '+' : ''} ${filtered.length === 1 ? 'conversación' : 'conversaciones'}`}
          </span>
          {headerActions}
          {server ? <ChatBlockedContacts phone={phone} /> : null}
          <button
            type="button"
            title="Refrescar"
            aria-label="Refrescar lista"
            disabled={refreshing || pending}
            onClick={refreshInbox}
            className={`inline-flex items-center justify-center rounded-lg border border-border-strong text-text-muted hover:bg-surface-alt disabled:opacity-60 ${
              phone ? 'h-11 w-11' : 'h-8 w-8'
            }`}
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <div className="mt-2 flex h-9 items-center">
          <ChatFilterPanelTrigger
            folders={folders}
            criteria={shownCriteria}
            onApply={applyPanelCriteria}
          />
        </div>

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
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-primary hover:bg-primary-soft transition-colors"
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
                  className="w-full px-3 py-2 text-left text-xs font-semibold text-status-danger hover:bg-red-50"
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

      <div
        ref={listScrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        data-testid="chat-list-scroll"
      >
        {server?.failed && filtered.length > 0 ? (
          <p role="alert" className="px-3 py-2 text-xs text-status-danger">
            No se pudo cargar la lista de conversaciones.
          </p>
        ) : null}
        {filtered.length === 0 ? (
          <div
            role={server?.failed ? 'alert' : undefined}
            className={`p-4 text-center text-sm ${server?.failed ? 'text-status-danger' : 'text-text-muted'}`}
          >
            {server?.failed
              ? 'No se pudo cargar la lista de conversaciones.'
              : server?.pending
                ? 'Cargando conversaciones…'
                : hasActiveFilters
                  ? 'Sin resultados'
                  : 'No hay conversaciones.'}
          </div>
        ) : (
          <>
            {rowStart > 0 ? <div aria-hidden style={{ height: rowStart * ROW_PX }} /> : null}
            {filtered.slice(rowStart, rowEnd).map((c) => {
            const isActive = c.id === activeId;
            const { title } = getContactDisplay(c);
            const label = folderLabel(c.folderId);
            const extras = conversationExtras(c);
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
                className={`relative border-b border-border-subtle [content-visibility:auto] [contain-intrinsic-size:auto_3.5rem] ${
                  isDragging ? 'chat-conv-dragging' : ''
                } ${isActive ? 'bg-primary-soft shadow-inset-primary' : 'hover:bg-surface-alt'}`}
              >
                <Link
                  href={
                    view === 'all' ? `${consoleBase}/${c.id}` : `${consoleBase}/${c.id}?view=${view}`
                  }
                  scroll={false}
                  aria-current={isActive ? 'true' : undefined}
                  className="grid h-14 cursor-grab grid-cols-[28px_1fr] items-center gap-2 pl-2.5 pr-2 active:cursor-grabbing"
                >
                  <ChannelAvatar channel={c.channel} initials={getInitials(c)} size="sm" active={isActive} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate text-sm leading-5 ${extras.isUnread ? 'font-bold' : 'font-medium'}`}>
                        {title}
                      </span>
                      <time className="shrink-0 text-xs tabular-nums text-text-muted" suppressHydrationWarning>
                        {formatMessageClock(c.lastMessageDate)}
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
                        {extras.assigneeInitials ? (
                          <span
                            role="img"
                            aria-label={`Asignada a ${extras.assigneeName ?? extras.assigneeInitials}`}
                            title={`Asignada a ${extras.assigneeName ?? extras.assigneeInitials}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-primary bg-primary-soft text-xs font-semibold"
                          >
                            {extras.assigneeInitials}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </span>
                </Link>
              </div>
            );
          })}
            {rowEnd < filtered.length ? (
              <div aria-hidden style={{ height: (filtered.length - rowEnd) * ROW_PX }} />
            ) : null}
          </>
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
