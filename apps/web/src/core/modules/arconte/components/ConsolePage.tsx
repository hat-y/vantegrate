'use client';

/**
 * Consola de Arconte (T11, L11): the chat console limited to the conversations where documents
 * arrived. Left: Arconte views (Todas con documentos, Para revisar, Con error, Listas para
 * exportar, Mías, Exportadas), search, filters (canal, estado del documento, proveedor) and the
 * rows with the document chip ("ARC-000147 · En revisión"). Right: the thread, with an Arconte card
 * after each message that carried a document ("Enviado a Arconte · código · estado", proveedor,
 * total, "Abrir en Arconte"). Mirrors design/arconte-os/05-arconte-consola-whatsapp; Correo is a
 * future channel and is not offered. The thread is read-only here: a person answers from Sellium.
 */

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Filter, Info, Search } from 'lucide-react';
import StatusBadge from '@/core/components/ui/StatusBadge';
import ChannelAvatar from '@/core/modules/chat/components/ChannelAvatar';
import { arconteConsole } from '../lib/client';
import type { ArconteConversation, ArconteDocument, ChatMessageDto } from '../lib/contract';
import {
  CHANNEL_FILTERS,
  CONSOLE_STATUS_TONE,
  CONSOLE_VIEWS,
  NO_FILTERS,
  STATUS_FILTERS,
  activeFilterCount,
  chipText,
  consoleQuery,
  conversationTitle,
  statusLabel,
  threadEntries,
  viewCount,
  type ConsoleFilters,
} from '../lib/console';
import { formatDateTime, formatMoney } from '../lib/format';
import { documentHref } from './DocumentsTable';
import { FOCUS } from './ui';

const POLL_MS = 5000;

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
}

export default function ConsolePage() {
  const [filters, setFilters] = useState<ConsoleFilters>(NO_FILTERS);
  const [search, setSearch] = useState('');
  const [panel, setPanel] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  // The search goes out after the person stops typing.
  useEffect(() => {
    const timer = setTimeout(() => setFilters((f) => (f.search === search ? f : { ...f, search })), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const query = useMemo(() => consoleQuery(filters), [filters]);
  const list = useQuery({
    queryKey: ['arconte-console', query],
    queryFn: () => arconteConsole.list(query),
    refetchInterval: POLL_MS,
  });
  const conversations = list.data?.conversations ?? [];
  const counts = list.data?.counts;
  const current = conversations.find((c) => c.conversation.id === selected) ?? null;

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-tight text-text-main">Consola</h1>
        <p className="text-sm text-text-muted">
          Las conversaciones donde llegaron documentos, con el estado de cada uno en Arconte.
        </p>
      </header>
      <div className="grid min-h-[560px] grid-cols-1 gap-4 lg:grid-cols-[380px_1fr]">
        <section aria-label="Conversaciones" className="flex flex-col rounded-xl border border-border-subtle bg-surface shadow-card">
          <nav aria-label="Vistas de Arconte" className="flex flex-wrap gap-1.5 border-b border-border-subtle p-3">
            {CONSOLE_VIEWS.map((view) => {
              const on = filters.view === view.key;
              return (
                <button
                  key={view.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilters((f) => ({ ...f, view: view.key }))}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${FOCUS} ${
                    on ? 'border-primary bg-primary-soft text-primary' : 'border-border-subtle text-text-main hover:border-primary/40'
                  }`}
                >
                  {view.label} <span className="tabular-nums text-text-muted">{counts ? viewCount(view.key, counts) : 0}</span>
                </button>
              );
            })}
          </nav>
          <div className="flex items-center gap-2 border-b border-border-subtle p-3">
            <label className="relative flex-1">
              <span className="sr-only">Buscar proveedor, comprobante o código</span>
              <Search className="absolute left-2.5 top-2.5 size-4 text-text-muted" aria-hidden />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar proveedor, comprobante o código"
                className={`h-9 w-full rounded-lg border border-border-subtle bg-surface pl-8 pr-2 text-sm ${FOCUS}`}
              />
            </label>
            <button
              type="button"
              aria-expanded={panel}
              onClick={() => setPanel((p) => !p)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border border-border-subtle px-3 text-sm ${FOCUS}`}
            >
              <Filter className="size-4" aria-hidden /> Filtros
              {activeFilterCount(filters) > 0 ? (
                <span className="rounded bg-primary px-1.5 text-xs text-white">{activeFilterCount(filters)}</span>
              ) : null}
            </button>
          </div>
          {panel ? <FilterPanel filters={filters} onChange={setFilters} /> : null}
          <ul className="flex-1 divide-y divide-border-subtle overflow-y-auto" aria-label="Lista de conversaciones">
            {list.isError ? (
              <li className="p-4 text-sm text-status-danger" role="alert">No se pudo cargar la consola. Intentá de nuevo.</li>
            ) : list.isLoading ? (
              <li className="p-4 text-sm text-text-muted">Cargando…</li>
            ) : conversations.length === 0 ? (
              <li className="p-4 text-sm text-text-muted">No hay conversaciones con documentos para este filtro.</li>
            ) : (
              conversations.map((c) => (
                <ConversationRow
                  key={c.conversation.id}
                  item={c}
                  active={c.conversation.id === selected}
                  onSelect={() => setSelected(c.conversation.id)}
                />
              ))
            )}
          </ul>
        </section>
        <section aria-label="Conversación" className="flex min-w-0 flex-col rounded-xl border border-border-subtle bg-surface shadow-card">
          {current ? (
            <Thread item={current} />
          ) : (
            <p className="m-auto p-6 text-center text-sm text-text-muted">Elegí una conversación para ver sus documentos.</p>
          )}
        </section>
      </div>
      <p role="note" className="flex items-start gap-2 text-xs text-text-muted">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          <b className="text-text-main">Queda en las dos.</b> Si la empresa también tiene Sellium, esta misma
          conversación se ve en su consola. Si solo tiene Arconte, se ve acá.
        </span>
      </p>
    </div>
  );
}

function FilterPanel({ filters, onChange }: { filters: ConsoleFilters; onChange: (f: ConsoleFilters) => void }) {
  const field = 'h-9 rounded-lg border border-border-subtle bg-surface px-2 text-sm';
  return (
    <div className="grid grid-cols-1 gap-3 border-b border-border-subtle p-3 sm:grid-cols-3">
      <label className="flex flex-col gap-1 text-xs text-text-muted">
        Canal
        <select className={`${field} ${FOCUS}`} value={filters.canal} onChange={(e) => onChange({ ...filters, canal: e.target.value })}>
          <option value="">Todos</option>
          {CHANNEL_FILTERS.map((c) => (
            <option key={c.value} value={c.value}>{c.label}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-text-muted">
        Estado del documento
        <select className={`${field} ${FOCUS}`} value={filters.estado} onChange={(e) => onChange({ ...filters, estado: e.target.value })}>
          <option value="">Todos</option>
          {STATUS_FILTERS.map((s) => (
            <option key={s} value={s}>{statusLabel(s)}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-text-muted">
        Proveedor
        <input
          className={`${field} ${FOCUS}`}
          value={filters.proveedor}
          onChange={(e) => onChange({ ...filters, proveedor: e.target.value })}
          placeholder="Nombre del proveedor"
        />
      </label>
    </div>
  );
}

function ConversationRow({ item, active, onSelect }: { item: ArconteConversation; active: boolean; onSelect: () => void }) {
  const c = item.conversation;
  const title = conversationTitle(item);
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'true' : undefined}
        data-testid={`console-row-${c.id}`}
        className={`flex w-full items-start gap-3 p-3 text-left ${FOCUS} ${active ? 'bg-primary-soft' : 'hover:bg-surface-alt'}`}
      >
        <ChannelAvatar channel={c.channel} initials={initialsOf(title)} active={active} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={`truncate text-sm ${c.isUnread ? 'font-bold' : 'font-semibold'} text-text-main`}>{title}</span>
            <time className="shrink-0 text-xs tabular-nums text-text-muted" suppressHydrationWarning>
              {formatDateTime(c.lastMessageDate)}
            </time>
          </span>
          <span className="block truncate text-xs text-text-muted">{c.lastMessagePreview ?? ''}</span>
          <span className="mt-1 flex items-center gap-1.5">
            <StatusBadge status={CONSOLE_STATUS_TONE[item.latestDocument.status] ?? 'neutral'}>
              {chipText(item.latestDocument)}
            </StatusBadge>
            {item.documentCount > 1 ? (
              <span className="text-xs text-text-muted">+{item.documentCount - 1}</span>
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}

function Thread({ item }: { item: ArconteConversation }) {
  const id = item.conversation.id;
  const messages = useQuery({
    queryKey: ['arconte-console-messages', id],
    queryFn: () => arconteConsole.messages(id),
    refetchInterval: POLL_MS,
  });
  const documents = useQuery({
    queryKey: ['arconte-console-documents', id],
    queryFn: () => arconteConsole.documents(id),
    refetchInterval: POLL_MS,
  });
  const entries = threadEntries(messages.data?.messages ?? [], documents.data?.documents ?? []);
  const title = conversationTitle(item);
  return (
    <>
      <header className="flex items-center gap-3 border-b border-border-subtle p-3">
        <ChannelAvatar channel={item.conversation.channel} initials={initialsOf(title)} />
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-text-main">{title}</h2>
          <p className="text-xs text-text-muted">
            {item.documentCount === 1 ? '1 documento' : `${item.documentCount} documentos`} en esta conversación
          </p>
        </div>
      </header>
      <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4" aria-label="Mensajes">
        {messages.isError || documents.isError ? (
          <p role="alert" className="text-sm text-status-danger">No se pudo cargar la conversación. Intentá de nuevo.</p>
        ) : null}
        {entries.map((e) =>
          e.kind === 'card' ? (
            <ArconteCard key={`d-${e.document.id}`} doc={e.document} />
          ) : (
            <Message key={e.message.id} m={e.message} />
          ),
        )}
      </div>
    </>
  );
}

function Message({ m }: { m: ChatMessageDto }) {
  const own = !m.isInbound;
  const arconte = m.source === 'arconte';
  const who = arconte ? 'Arconte' : own ? m.displayName?.trim() || 'Persona' : m.displayName?.trim() || 'Cliente';
  const role = arconte ? 'Respuesta automática' : own ? (m.source === 'bot' ? 'Agente' : 'Persona') : 'Cliente';
  return (
    <div data-testid="console-message" data-source={m.source} className={`flex max-w-[78%] flex-col gap-0.5 ${own ? 'items-end self-end' : 'items-start self-start'}`}>
      <div className="flex items-center gap-2 px-1 text-xs text-text-muted">
        <span className="font-semibold text-text-main">{who}</span>
        <span aria-hidden>·</span>
        <span>{role}</span>
        <span aria-hidden>·</span>
        <time className="tabular-nums" suppressHydrationWarning>{formatDateTime(m.sentDate)}</time>
      </div>
      <div
        className={`rounded-xl px-2.5 py-1.5 text-sm [overflow-wrap:anywhere] ${
          arconte ? 'border border-primary bg-primary-soft text-text-main' : own ? 'bg-text-main text-surface' : 'border border-border-subtle bg-surface text-text-main'
        }`}
      >
        {m.text}
      </div>
    </div>
  );
}

function ArconteCard({ doc }: { doc: ArconteDocument }) {
  const total = formatMoney(doc.totalAmount, doc.currency);
  return (
    <article
      aria-label={`Documento enviado a Arconte ${doc.code}`}
      className="max-w-[78%] self-start rounded-xl border border-border-subtle bg-surface-alt p-3"
    >
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <b className="text-text-main">Enviado a Arconte</b>
        <span aria-hidden>·</span>
        <span className="font-mono text-xs text-text-main">{doc.code}</span>
        <span aria-hidden>·</span>
        <StatusBadge status={CONSOLE_STATUS_TONE[doc.status] ?? 'neutral'}>{statusLabel(doc.status)}</StatusBadge>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-text-muted">Proveedor</dt>
        <dd className="text-text-main">{doc.supplierName || '—'}</dd>
        <dt className="text-text-muted">Total</dt>
        <dd className="tabular-nums text-text-main">{total || '—'}</dd>
      </dl>
      {doc.status === 'error' && doc.errorMessage ? (
        <p className="mt-2 text-xs text-status-danger">{doc.errorMessage}</p>
      ) : null}
      <Link href={documentHref(doc.id)} className={`mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline ${FOCUS}`}>
        Abrir en Arconte <ExternalLink className="size-3" aria-hidden />
      </Link>
    </article>
  );
}
