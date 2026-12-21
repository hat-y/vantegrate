'use client';

/**
 * Setup → Sellium → Carpetas y reglas
 * Org-wide folder CRUD + simple auto-rules (core setup chrome). The chat console is one, the
 * Sellium one; Arconte lists it too, so nothing here is Arconte-specific. Writing needs
 * `tool.chat-folders:execute` besides `setup:manage`: without it (or while `/me` is unknown) the
 * page is read-only.
 */

import { useMemo, useState, useTransition } from 'react';
import { ChevronDown, ChevronUp, Info } from 'lucide-react';
import type {
  ChatFolderAdminDto as ChatFolder,
  ChatFolderRuleDto as ChatFolderRule,
} from '@vantegrate/api-types';
import { useToast } from '@/core/components/ui/Toast';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_FOLDERS_GRANT } from '@/core/setup/permissions/featureCatalog';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { CellText, SetupPageHeader, SetupSection } from './ui';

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
  const { showConfirm, dialog } = useConfirm();
  const [folders, setFolders] = useState(initialFolders);
  const [rules, setRules] = useState(initialRules);
  const [pending, startTransition] = useTransition();
  const { permissions, error: permissionsError } = useEffectivePermissions();
  const canWrite = !permissionsError && permissions.has(CHAT_FOLDERS_GRANT);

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

  async function askArchiveFolder(folder: ChatFolder) {
    const ok = await showConfirm({
      title: `Archivar la carpeta «${folder.label}»`,
      description: 'Las conversaciones de la carpeta pasan a «Sin carpeta».',
      message:
        'Las conversaciones de esta carpeta pasan a «Sin carpeta». Podés restaurar la carpeta después, pero las conversaciones no vuelven solas.',
      confirmLabel: 'Sí, archivar',
      cancelLabel: 'Cancelar',
      destructive: true,
    });
    if (ok) archiveFolder(folder.id, true);
  }

  async function askDeleteRule(rule: ChatFolderRule) {
    const ok = await showConfirm({
      title: `Eliminar la regla «${rule.name}»`,
      description: 'La regla deja de acomodar conversaciones nuevas.',
      message:
        'La regla deja de acomodar conversaciones nuevas. Las que ya están en una carpeta se quedan donde están.',
      confirmLabel: 'Sí, eliminar',
      cancelLabel: 'Cancelar',
      destructive: true,
    });
    if (ok) deleteRule(rule.id);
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
        toast({
          title: await problemText(res, 'No se pudo eliminar la regla'),
          type: 'error',
        });
        return;
      }
      setRules((prev) => prev.filter((r) => r.id !== id));
      toast({ title: 'Regla eliminada', type: 'success' });
    });
  }

  function folderName(id: string) {
    return folders.find((f) => f.id === id)?.label ?? id;
  }

  const CHANNEL_NAMES: Record<string, string> = {
    Whatsapp: 'WhatsApp',
    Instagram: 'Instagram',
    TikTok: 'TikTok',
    Web: 'la web',
    Email: 'Correo',
  };

  /** «Cuando viene por WhatsApp y pide una persona.» */
  function describeRule(rule: ChatFolderRule): string {
    const parts: string[] = [];
    if (rule.matchChannel) {
      parts.push(`viene por ${CHANNEL_NAMES[rule.matchChannel] ?? rule.matchChannel}`);
    }
    if (rule.matchNeedsHuman != null) {
      parts.push(rule.matchNeedsHuman ? 'pide una persona' : 'no pide una persona');
    }
    if (rule.matchIsHitl != null) {
      parts.push(
        rule.matchIsHitl
          ? 'una persona tomó el control'
          : 'responde el asistente del chat',
      );
    }
    if (rule.matchIsClosed != null) {
      parts.push(rule.matchIsClosed ? 'está cerrada' : 'está abierta');
    }
    if (parts.length === 0) return 'Sin criterios.';
    const head = parts.slice(0, -1);
    const sentence = head.length
      ? `${head.join(', ')} y ${parts[parts.length - 1]}`
      : parts[0];
    return `Cuando ${sentence}.`;
  }

  function rulesOf(folderId: string): ChatFolderRule[] {
    return rules.filter((r) => r.folderId === folderId);
  }

  return (
    <div className="space-y-6 max-w-3xl" data-accent="sellium">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Sellium' },
          { label: 'Carpetas y reglas' },
        ]}
        title="Carpetas y reglas"
        description={`Las conversaciones nuevas se acomodan solas según estas reglas, de arriba hacia abajo.${
          unfiledCount > 0 ? ` Hoy hay ${unfiledCount} sin carpeta.` : ''
        }`}
      />
      <p className="max-w-[65ch] text-sm text-text-muted">
        La consola de chat es una sola: es la de Sellium, y Arconte la lista también porque una
        factura puede entrar por ese chat. Las carpetas y las reglas valen para las dos.
      </p>
      {initialError && (
        <p className="text-sm text-status-danger" role="alert">
          {initialError}
        </p>
      )}
      {canWrite ? null : (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border border-status-info/30 bg-status-info-soft p-3 text-sm text-status-info"
        >
          <Info className="mt-0.5 size-4 flex-none" aria-hidden="true" />
          <span>
            Solo lectura. Podés ver las carpetas y las reglas; cambiarlas lo hace quien administra
            las carpetas del chat.
          </span>
        </div>
      )}

      <SetupSection
        id="carpetas"
        title="Carpetas"
        hint="Colas de toda la organización (Ventas, Soporte, VIP…). Quien atiende filtra y mueve conversaciones; las reglas acomodan al coincidir."
      >
        {canWrite ? (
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
        ) : null}

        <ul className="divide-y divide-border-subtle border border-border-subtle rounded-xl bg-surface">
          {folders.length === 0 ? (
            <li className="p-4 text-sm text-text-muted">
              {canWrite ? 'Todavía no hay carpetas. Creá la primera arriba.' : 'Todavía no hay carpetas.'}
            </li>
          ) : (
            [...folders]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((f, index, sorted) => (
              <li
                key={f.id}
                aria-label={`Carpeta ${f.label}`}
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
                      <CellText text={f.label} className="text-sm font-semibold text-text-main" />
                      <p className="text-xs text-text-muted">
                        {typeof f.conversationCount === 'number'
                          ? `${f.conversationCount} conversaciones`
                          : ''}
                        {f.archivedAt ? ' · archivada' : ''}
                      </p>
                      {rulesOf(f.id).length === 0 ? (
                        <p className="text-sm text-text-muted">
                          Sin reglas: solo entran las conversaciones que se mueven a mano.
                        </p>
                      ) : (
                        rulesOf(f.id).map((r) => (
                          <p key={r.id} className="text-sm text-text-main">
                            {describeRule(r)}
                          </p>
                        ))
                      )}
                    </>
                  )}
                </div>
                {canWrite ? (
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
                      onClick={() =>
                        f.archivedAt ? archiveFolder(f.id, false) : void askArchiveFolder(f)
                      }
                      aria-label={`${f.archivedAt ? 'Restaurar' : 'Archivar'} carpeta ${f.label}`}
                      className="text-xs font-semibold text-text-muted hover:text-primary"
                    >
                      {f.archivedAt ? 'Restaurar' : 'Archivar'}
                    </button>
                  </div>
                ) : null}
              </li>
            ))
          )}
        </ul>
      </SetupSection>

      <SetupSection
        id="reglas"
        title="Reglas automáticas"
        hint="Cada regla necesita al menos un criterio. Si dos coinciden, gana la de prioridad más alta. Si movés una conversación a mano, se queda ahí hasta que otra regla vuelva a coincidir."
      >

        {canWrite ? (
          <>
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
                  <option value="Email">Correo</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-text-muted">
                Pide una persona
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
                Una persona tomó el control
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
                Prioridad (número)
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
          </>
        ) : null}

        <ul className="divide-y divide-border-subtle border border-border-subtle rounded-xl bg-surface">
          {rules.length === 0 ? (
            <li className="p-4 text-sm text-text-muted">
              Todavía no hay reglas. Sin reglas, las conversaciones quedan en «Sin carpeta» hasta que
              alguien las mueva.
            </li>
          ) : (
            rules.map((r) => (
              <li
                key={r.id}
                className="flex items-start justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1 break-words">
                  <p className="text-sm font-semibold text-text-main">
                    {r.name}{' '}
                    <span className="font-normal text-text-muted">
                      → {folderName(r.folderId)}
                    </span>
                  </p>
                  <p className="text-sm text-text-muted">
                    {describeRule(r)} Prioridad {r.priority}
                    {!r.enabled ? ' · desactivada' : ''}
                  </p>
                </div>
                {canWrite ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => void askDeleteRule(r)}
                    aria-label={`Eliminar regla ${r.name}`}
                    className="text-xs font-semibold text-text-muted hover:text-status-danger"
                  >
                    Eliminar
                  </button>
                ) : null}
              </li>
            ))
          )}
        </ul>
      </SetupSection>
      {dialog}
    </div>
  );
}
