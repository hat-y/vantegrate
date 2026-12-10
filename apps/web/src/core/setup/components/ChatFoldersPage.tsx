'use client';

/**
 * Setup → Consola de chat → Carpetas
 * Org-wide folder CRUD + simple auto-rules (core setup chrome).
 */

import { useMemo, useState, useTransition } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type {
  ChatFolderAdminDto as ChatFolder,
  ChatFolderRuleDto as ChatFolderRule,
} from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';

function slugifyKey(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
}

/**
 * Rust problem adaptation puts the detail in `message` and the title in
 * `error`; the human text is `message ?? error`.
 */
async function problemText(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    message?: string;
    error?: string;
  };
  return body.message ?? body.error ?? fallback;
}

export interface ChatFoldersPageProps {
  initialFolders: ChatFolder[];
  initialRules: ChatFolderRule[];
  unfiledCount?: number;
  initialError?: string | null;
}

export function ChatFoldersPage({
  initialFolders,
  initialRules,
  unfiledCount = 0,
  initialError = null,
}: ChatFoldersPageProps) {
  const { toast } = useToast();
  const [folders, setFolders] = useState(initialFolders);
  const [rules, setRules] = useState(initialRules);
  const [pending, startTransition] = useTransition();

  const [newLabel, setNewLabel] = useState('');
  const [newKey, setNewKey] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');

  const [ruleName, setRuleName] = useState('');
  const [ruleFolderId, setRuleFolderId] = useState('');
  const [ruleChannel, setRuleChannel] = useState<string>('');
  const [ruleNeedsHuman, setRuleNeedsHuman] = useState<string>('');
  const [ruleHitl, setRuleHitl] = useState<string>('');
  const [ruleClosed, setRuleClosed] = useState<string>('');
  const [rulePriority, setRulePriority] = useState('0');

  const activeFolders = useMemo(
    () => folders.filter((f) => !f.archivedAt),
    [folders],
  );

  function createFolder() {
    const label = newLabel.trim();
    if (!label) {
      toast({ title: 'Ingresá un nombre de carpeta', type: 'error' });
      return;
    }
    const key = (newKey.trim() || slugifyKey(label)).slice(0, 64);
    startTransition(async () => {
      const res = await fetch('/api/setup/chat-folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, label }),
      });
      if (!res.ok) {
        toast({
          title: await problemText(res, 'No se pudo crear la carpeta'),
          type: 'error',
        });
        return;
      }
      const folder = (await res.json()) as ChatFolder;
      setFolders((prev) => [...prev, folder].sort((a, b) => a.sortOrder - b.sortOrder));
      setNewLabel('');
      setNewKey('');
      toast({ title: 'Carpeta creada', type: 'success' });
    });
  }

  function archiveFolder(id: string, archived: boolean) {
    startTransition(async () => {
      const res = await fetch(`/api/setup/chat-folders/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived }),
      });
      if (!res.ok) {
        toast({
          title: await problemText(res, 'No se pudo actualizar la carpeta'),
          type: 'error',
        });
        return;
      }
      const folder = (await res.json()) as ChatFolder;
      setFolders((prev) => prev.map((f) => (f.id === id ? folder : f)));
      toast({
        title: archived
          ? 'Carpeta archivada · chats en Sin carpeta'
          : 'Carpeta restaurada',
        type: 'success',
      });
    });
  }

  function startEdit(folder: ChatFolder) {
    setEditingId(folder.id);
    setEditLabel(folder.label);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditLabel('');
  }

  function saveRename(id: string) {
    const label = editLabel.trim();
    if (!label) {
      toast({ title: 'El nombre no puede estar vacío', type: 'error' });
      return;
    }
    startTransition(async () => {
      const res = await fetch(`/api/setup/chat-folders/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label }),
      });
      if (!res.ok) {
        toast({
          title: await problemText(res, 'No se pudo renombrar la carpeta'),
          type: 'error',
        });
        return;
      }
      const folder = (await res.json()) as ChatFolder;
      setFolders((prev) => prev.map((f) => (f.id === id ? folder : f)));
      setEditingId(null);
      setEditLabel('');
      toast({ title: 'Carpeta actualizada', type: 'success' });
    });
  }

  function moveFolder(id: string, direction: 'up' | 'down') {
    const sorted = [...folders].sort((a, b) => a.sortOrder - b.sortOrder);
    const index = sorted.findIndex((f) => f.id === id);
    if (index < 0) return;
    const swapWith = direction === 'up' ? index - 1 : index + 1;
    if (swapWith < 0 || swapWith >= sorted.length) return;

    const a = sorted[index];
    const b = sorted[swapWith];
    startTransition(async () => {
      const [resA, resB] = await Promise.all([
        fetch(`/api/setup/chat-folders/${a.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sortOrder: b.sortOrder }),
        }),
        fetch(`/api/setup/chat-folders/${b.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sortOrder: a.sortOrder }),
        }),
      ]);
      if (!resA.ok || !resB.ok) {
        toast({ title: 'No se pudo reordenar', type: 'error' });
        return;
      }
      const folderA = (await resA.json()) as ChatFolder;
      const folderB = (await resB.json()) as ChatFolder;
      setFolders((prev) =>
        prev
          .map((f) => {
            if (f.id === folderA.id) return folderA;
            if (f.id === folderB.id) return folderB;
            return f;
          })
          .sort((x, y) => x.sortOrder - y.sortOrder),
      );
    });
  }

  function createRule() {
    if (!ruleName.trim() || !ruleFolderId) {
      toast({
        title: 'Nombre y carpeta destino son obligatorios',
        type: 'error',
      });
      return;
    }
    const body: Record<string, unknown> = {
      name: ruleName.trim(),
      folderId: ruleFolderId,
      priority: Number(rulePriority) || 0,
    };
    if (ruleChannel) body.matchChannel = ruleChannel;
    if (ruleNeedsHuman === 'true') body.matchNeedsHuman = true;
    if (ruleNeedsHuman === 'false') body.matchNeedsHuman = false;
    if (ruleHitl === 'true') body.matchIsHitl = true;
    if (ruleHitl === 'false') body.matchIsHitl = false;
    if (ruleClosed === 'true') body.matchIsClosed = true;
    if (ruleClosed === 'false') body.matchIsClosed = false;

    startTransition(async () => {
      const res = await fetch('/api/setup/chat-folder-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        toast({
          title: await problemText(res, 'No se pudo crear la regla'),
          type: 'error',
        });
        return;
      }
      const rule = (await res.json()) as ChatFolderRule;
      setRules((prev) => [rule, ...prev]);
      setRuleName('');
      setRuleChannel('');
      setRuleNeedsHuman('');
      setRuleHitl('');
      setRuleClosed('');
      setRulePriority('0');
      toast({ title: 'Regla creada', type: 'success' });
    });
  }

  function deleteRule(id: string) {
    startTransition(async () => {
      const res = await fetch(`/api/setup/chat-folder-rules/${id}`, {
        method: 'DELETE',
      });
      if (!res.ok && res.status !== 204) {
        toast({ title: 'No se pudo eliminar la regla', type: 'error' });
        return;
      }
      setRules((prev) => prev.filter((r) => r.id !== id));
      toast({ title: 'Regla eliminada', type: 'success' });
    });
  }

  function folderName(id: string) {
    return folders.find((f) => f.id === id)?.label ?? id;
  }

  function describeRule(rule: ChatFolderRule): string {
    const parts: string[] = [];
    if (rule.matchChannel) parts.push(`canal=${rule.matchChannel}`);
    if (rule.matchNeedsHuman != null) {
      parts.push(`prioridad=${rule.matchNeedsHuman ? 'sí' : 'no'}`);
    }
    if (rule.matchIsHitl != null) {
      parts.push(`HITL=${rule.matchIsHitl ? 'sí' : 'no'}`);
    }
    if (rule.matchIsClosed != null) {
      parts.push(`cerrada=${rule.matchIsClosed ? 'sí' : 'no'}`);
    }
    return parts.length ? parts.join(' · ') : 'sin criterios';
  }

  return (
    <div className="space-y-10 max-w-3xl" data-accent="sellium">
      <header>
        <h1 className="font-display text-2xl font-semibold text-text-main">
          Carpetas de la consola de chat
        </h1>
        <p className="mt-2 text-sm text-text-muted">
          Definí colas org-wide (Ventas, Soporte, VIP…). Los operadores filtran y
          mueven conversaciones; las reglas automáticas asignan al coincidir.
          {unfiledCount > 0 ? ` Hoy hay ${unfiledCount} sin carpeta.` : ''}
        </p>
        {initialError && (
          <p className="mt-3 text-sm text-red-600" role="alert">
            {initialError}
          </p>
        )}
      </header>

      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold text-text-main">
          Carpetas
        </h2>
        <div className="flex flex-wrap gap-2 items-end">
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Nombre
            <input
              value={newLabel}
              onChange={(e) => {
                setNewLabel(e.target.value);
                if (!newKey) setNewKey(slugifyKey(e.target.value));
              }}
              className="min-w-[12rem] rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
              placeholder="Ventas"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Clave
            <input
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              className="min-w-[10rem] rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main font-mono"
              placeholder="ventas"
            />
          </label>
          <button
            type="button"
            disabled={pending}
            onClick={createFolder}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            Crear carpeta
          </button>
        </div>

        <ul className="divide-y divide-border-subtle border border-border-subtle rounded-xl bg-surface">
          {folders.length === 0 ? (
            <li className="p-4 text-sm text-text-muted">
              Todavía no hay carpetas. Creá la primera arriba.
            </li>
          ) : (
            [...folders]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((f, index, sorted) => (
              <li
                key={f.id}
                className={`flex items-center justify-between gap-3 px-4 py-3 ${
                  f.archivedAt ? 'opacity-60' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  {editingId === f.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={editLabel}
                        onChange={(e) => setEditLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            saveRename(f.id);
                          }
                          if (e.key === 'Escape') cancelEdit();
                        }}
                        className="min-w-[12rem] flex-1 rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-sm text-text-main"
                        aria-label="Nuevo nombre de carpeta"
                        autoFocus
                      />
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => saveRename(f.id)}
                        className="text-xs font-semibold text-primary hover:underline disabled:opacity-50"
                      >
                        Guardar
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={cancelEdit}
                        className="text-xs font-semibold text-text-muted hover:text-text-main"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="text-sm font-semibold text-text-main">{f.label}</p>
                      <p className="text-[11px] text-text-muted font-mono">
                        {f.key}
                        {typeof f.conversationCount === 'number'
                          ? ` · ${f.conversationCount} chats`
                          : ''}
                        {f.archivedAt ? ' · archivada' : ''}
                      </p>
                    </>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={pending || index === 0}
                    onClick={() => moveFolder(f.id, 'up')}
                    className="p-1 text-text-muted hover:text-primary disabled:opacity-30"
                    title="Subir"
                    aria-label={`Subir ${f.label}`}
                  >
                    <ChevronUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={pending || index === sorted.length - 1}
                    onClick={() => moveFolder(f.id, 'down')}
                    className="p-1 text-text-muted hover:text-primary disabled:opacity-30"
                    title="Bajar"
                    aria-label={`Bajar ${f.label}`}
                  >
                    <ChevronDown className="w-4 h-4" />
                  </button>
                  {editingId !== f.id && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => startEdit(f)}
                      className="text-xs font-semibold text-text-muted hover:text-primary"
                    >
                      Renombrar
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => archiveFolder(f.id, !f.archivedAt)}
                    className="text-xs font-semibold text-text-muted hover:text-primary"
                  >
                    {f.archivedAt ? 'Restaurar' : 'Archivar'}
                  </button>
                </div>
              </li>
            ))
          )}
        </ul>
      </section>

      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold text-text-main">
          Reglas automáticas
        </h2>
        <p className="text-sm text-text-muted">
          Al menos un criterio. Prioridad más alta gana. Un movimiento manual
          prevalece hasta que otra evaluación coincida (last-write wins).
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Nombre de la regla
            <input
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
              placeholder="WhatsApp → Soporte"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Carpeta destino
            <select
              value={ruleFolderId}
              onChange={(e) => setRuleFolderId(e.target.value)}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
            >
              <option value="">Elegir…</option>
              {activeFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Canal
            <select
              value={ruleChannel}
              onChange={(e) => setRuleChannel(e.target.value)}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
            >
              <option value="">Cualquiera</option>
              <option value="Whatsapp">WhatsApp</option>
              <option value="Instagram">Instagram</option>
              <option value="TikTok">TikTok</option>
              <option value="Web">Web</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Prioridad (needs human)
            <select
              value={ruleNeedsHuman}
              onChange={(e) => setRuleNeedsHuman(e.target.value)}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
            >
              <option value="">Cualquiera</option>
              <option value="true">Sí</option>
              <option value="false">No</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            HITL
            <select
              value={ruleHitl}
              onChange={(e) => setRuleHitl(e.target.value)}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
            >
              <option value="">Cualquiera</option>
              <option value="true">Sí</option>
              <option value="false">No</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Cerrada
            <select
              value={ruleClosed}
              onChange={(e) => setRuleClosed(e.target.value)}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
            >
              <option value="">Cualquiera</option>
              <option value="true">Sí</option>
              <option value="false">No</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
            Prioridad de regla (número)
            <input
              value={rulePriority}
              onChange={(e) => setRulePriority(e.target.value)}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
              type="number"
            />
          </label>
        </div>
        <button
          type="button"
          disabled={pending}
          onClick={createRule}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
        >
          Crear regla
        </button>

        <ul className="divide-y divide-border-subtle border border-border-subtle rounded-xl bg-surface">
          {rules.length === 0 ? (
            <li className="p-4 text-sm text-text-muted">Sin reglas todavía.</li>
          ) : (
            rules.map((r) => (
              <li
                key={r.id}
                className="flex items-start justify-between gap-3 px-4 py-3"
              >
                <div>
                  <p className="text-sm font-semibold text-text-main">
                    {r.name}{' '}
                    <span className="font-normal text-text-muted">
                      → {folderName(r.folderId)}
                    </span>
                  </p>
                  <p className="text-[11px] text-text-muted">
                    prio {r.priority} · {describeRule(r)}
                    {!r.enabled ? ' · deshabilitada' : ''}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => deleteRule(r.id)}
                  className="text-xs font-semibold text-text-muted hover:text-red-600"
                >
                  Eliminar
                </button>
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  );
}
