'use client';

/**
 * Setup → Sellium → Carpetas y reglas
 * Org-wide folder CRUD + simple auto-rules (core setup chrome). The chat console is one, the
 * Sellium one; Arconte lists it too, so nothing here is Arconte-specific. Writing needs
 * `tool.chat-folders:execute` besides `setup:manage`: without it (or while `/me` is unknown) the
 * page is read-only.
 */

import { LoadFailure } from './ui/LoadFailure';
import { userMessage } from '@/core/lib/errors/userError';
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
import {
  CellText,
  SetupPageHeader,
  SetupSection,
  setupBtn,
  setupBtnPrimary,
  setupIconBtn,
  setupInput,
  setupLabel,
} from './ui';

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
  return userMessage(body.message ?? body.error, fallback);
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

  /** A change that never reached the server says so; the form keeps what was typed. */
  function runChange(failure: string, work: () => Promise<void>) {
    startTransition(async () => {
      try {
        await work();
      } catch {
        toast({ title: failure, type: 'error' });
      }
    });
  }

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
    runChange('No se pudo crear la carpeta. Intentá de nuevo.', async () => {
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
    runChange('No se pudo actualizar la carpeta. Intentá de nuevo.', async () => {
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
    runChange('No se pudo renombrar la carpeta. Intentá de nuevo.', async () => {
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
    runChange('No se pudo reordenar. Intentá de nuevo.', async () => {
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

    runChange('No se pudo crear la regla. Intentá de nuevo.', async () => {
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
    runChange('No se pudo eliminar la regla. Intentá de nuevo.', async () => {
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
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Sellium' },
          { label: 'Carpetas y reglas' },
        ]}
        title="Carpetas y reglas"
        description={`Las conversaciones nuevas se acomodan solas según estas reglas, de arriba hacia abajo.${
          unfiledCount > 0 ? ` Hoy hay ${unfiledCount} sin carpeta.` : ''
        } Valen para la consola de chat, que es una sola: Sellium y Arconte muestran la misma.`}
      />
      {initialError ? (
        <LoadFailure
          message={userMessage(initialError, 'No se pudieron cargar las carpetas y reglas.')}
          onRetry={() => window.location.reload()}
        />
      ) : null}
      {canWrite ? null : (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border border-status-info/30 bg-status-info-soft p-3 text-sm text-status-info"
        >
          <Info className="mt-0.5 size-4 flex-none" aria-hidden="true" />
          {permissionsError ? (
            <span>
              Solo lectura por ahora: no pudimos comprobar qué podés cambiar.{' '}
              <button type="button" className="underline underline-offset-4" onClick={() => window.location.reload()}>
                Reintentar
              </button>
            </span>
          ) : (
            <span>
              Solo lectura. Podés ver las carpetas y las reglas; cambiarlas lo hace quien administra
              las carpetas del chat.
            </span>
          )}
        </div>
      )}

      {initialError ? null : (
        <>
      <SetupSection
        id="carpetas"
        title="Carpetas"
        hint="Colas de toda la organización (Ventas, Soporte, VIP…). Quien atiende filtra y mueve conversaciones; las reglas acomodan al coincidir."
      >
        {canWrite ? (
          <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <label className={setupLabel}>
              Nombre
              <input
                value={newLabel}
                onChange={(e) => {
                  setNewLabel(e.target.value);
                  if (!newKey) setNewKey(slugifyKey(e.target.value));
                }}
                className={setupInput}
                placeholder="Ventas"
              />
            </label>
            <label className={setupLabel}>
              Clave
              <input
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                className={`${setupInput} font-mono`}
                placeholder="ventas"
              />
            </label>
            <button
              type="button"
              disabled={pending}
              onClick={createFolder}
              className={setupBtnPrimary}
            >
              Crear carpeta
            </button>
          </div>
        ) : null}

        <ul className="divide-y divide-border-subtle border-t border-border-subtle">
          {folders.length === 0 ? (
            <li className="pt-4 text-sm text-text-muted">
              {canWrite ? 'Todavía no hay carpetas. Creá la primera arriba.' : 'Todavía no hay carpetas.'}
            </li>
          ) : (
            [...folders]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((f, index, sorted) => (
              <li
                key={f.id}
                aria-label={`Carpeta ${f.label}`}
                className={`flex flex-wrap items-center justify-between gap-3 py-3 ${
                  f.archivedAt ? 'opacity-60' : ''
                }`}
              >
                <div className="min-w-56 flex-1">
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
                        className={`${setupInput} min-w-48 flex-1`}
                        aria-label="Nuevo nombre de carpeta"
                        autoFocus
                      />
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => saveRename(f.id)}
                        className={setupBtnPrimary}
                      >
                        Guardar
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={cancelEdit}
                        className={setupBtn}
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <>
                      <CellText text={f.label} className="text-sm font-semibold text-text-main" />
                      <p className="text-sm text-text-muted">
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
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={pending || index === 0}
                      onClick={() => moveFolder(f.id, 'up')}
                      className={setupIconBtn}
                      title="Subir"
                      aria-label={`Subir ${f.label}`}
                    >
                      <ChevronUp className="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={pending || index === sorted.length - 1}
                      onClick={() => moveFolder(f.id, 'down')}
                      className={setupIconBtn}
                      title="Bajar"
                      aria-label={`Bajar ${f.label}`}
                    >
                      <ChevronDown className="size-4" aria-hidden="true" />
                    </button>
                    {editingId !== f.id && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => startEdit(f)}
                        className={setupBtn}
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
                      className={setupBtn}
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
              <label className={setupLabel}>
                Nombre de la regla
                <input
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  className={setupInput}
                  placeholder="WhatsApp → Soporte"
                />
              </label>
              <label className={setupLabel}>
                Carpeta destino
                <select
                  value={ruleFolderId}
                  onChange={(e) => setRuleFolderId(e.target.value)}
                  className={setupInput}
                >
                  <option value="">Elegir…</option>
                  {activeFolders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={setupLabel}>
                Canal
                <select
                  value={ruleChannel}
                  onChange={(e) => setRuleChannel(e.target.value)}
                  className={setupInput}
                >
                  <option value="">Cualquiera</option>
                  <option value="Whatsapp">WhatsApp</option>
                  <option value="Instagram">Instagram</option>
                  <option value="TikTok">TikTok</option>
                  <option value="Web">Web</option>
                  <option value="Email">Correo</option>
                </select>
              </label>
              <label className={setupLabel}>
                Pide una persona
                <select
                  value={ruleNeedsHuman}
                  onChange={(e) => setRuleNeedsHuman(e.target.value)}
                  className={setupInput}
                >
                  <option value="">Cualquiera</option>
                  <option value="true">Sí</option>
                  <option value="false">No</option>
                </select>
              </label>
              <label className={setupLabel}>
                Una persona tomó el control
                <select
                  value={ruleHitl}
                  onChange={(e) => setRuleHitl(e.target.value)}
                  className={setupInput}
                >
                  <option value="">Cualquiera</option>
                  <option value="true">Sí</option>
                  <option value="false">No</option>
                </select>
              </label>
              <label className={setupLabel}>
                Cerrada
                <select
                  value={ruleClosed}
                  onChange={(e) => setRuleClosed(e.target.value)}
                  className={setupInput}
                >
                  <option value="">Cualquiera</option>
                  <option value="true">Sí</option>
                  <option value="false">No</option>
                </select>
              </label>
              <label className={setupLabel}>
                Prioridad (número)
                <input
                  value={rulePriority}
                  onChange={(e) => setRulePriority(e.target.value)}
                  className={setupInput}
                  type="number"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={pending}
              onClick={createRule}
              className={setupBtnPrimary}
            >
              Crear regla
            </button>
          </>
        ) : null}

        <ul className="divide-y divide-border-subtle border-t border-border-subtle">
          {rules.length === 0 ? (
            <li className="pt-4 text-sm text-text-muted">
              Todavía no hay reglas. Sin reglas, las conversaciones quedan en «Sin carpeta» hasta que
              alguien las mueva.
            </li>
          ) : (
            rules.map((r) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-3 py-3"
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
                    className={`${setupBtn} text-status-danger`}
                  >
                    Eliminar
                  </button>
                ) : null}
              </li>
            ))
          )}
        </ul>
      </SetupSection>
        </>
      )}
      {dialog}
    </div>
  );
}
