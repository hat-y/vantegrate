'use client';

import React from 'react';
import { Bot, Folder, Sparkles } from 'lucide-react';
import type { ChatFoldersAdminDto, SelliumPanelDto } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import { HomeBox, HomeFailure, HomeSkeleton } from '@/core/setup/components/home/HomeBox';
import { AppMark } from '@/core/setup/components/home/icons';
import { getJson, useSource, type Source } from '@/core/setup/components/home/source';
import {
  SetupBoxRow,
  SetupPageHeader,
  SetupPanel,
  SetupPanelFacts,
  SetupPanelStat,
  SetupPanelStats,
  SetupRow,
  SetupRows,
  setupPanelBtn,
} from '@/core/setup/components/ui';
import { VANTIOS_MODELS_PERMISSION } from '@/core/setup/vantiosSection';

const FOLDERS_HREF = '/setup/administracion/carpetas';
const ASSISTANT_HREF = '/setup/agentes/general';
const MODEL_HREF = '/setup/sellium/modelo-ia';

interface Me {
  modules?: string[];
  user?: { permissions?: string[] };
}

const nf = new Intl.NumberFormat('es-AR');
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

interface Figure {
  label: string;
  value: number;
  hint?: string;
  /** Total the value is a part of: draws a bar. */
  of?: number;
}

/** The figures the panel read brought; what the caller may not read is simply not there. */
function figuresOf({ chat, ordersToConfirm, customersTotal, productsActive, lowStockProducts }: SelliumPanelDto) {
  const stats: Figure[] = chat
    ? [
        { label: 'Chats abiertos', value: chat.open, hint: `${nf.format(chat.unread)} sin leer` },
        { label: 'Esperan a una persona', value: chat.needsHuman },
        { label: 'Con el asistente', value: chat.withAgent, of: chat.open, hint: `De ${nf.format(chat.open)} abiertos` },
      ]
    : [];
  if (ordersToConfirm != null) stats.push({ label: 'Pedidos sin confirmar', value: ordersToConfirm });
  const catalog: Figure[] = [];
  if (customersTotal != null) catalog.push({ label: 'Clientes', value: customersTotal });
  if (productsActive != null) catalog.push({ label: 'Productos activos', value: productsActive });
  if (lowStockProducts) catalog.push({ label: 'Con poco stock', value: lowStockProducts.count });
  return chat ? { stats, facts: catalog } : { stats: [...stats, ...catalog], facts: [] };
}

function SelliumPanel({ panel, subtitle }: { panel: Source<SelliumPanelDto>; subtitle: string }) {
  if (panel.state === 'denied') return null;
  const figures = panel.data ? figuresOf(panel.data) : null;
  if (figures && figures.stats.length + figures.facts.length === 0) return null;
  return (
    <SetupPanel id="sellium" title="Sellium" subtitle={subtitle} icon={<AppMark app="sellium" size={36} />}>
      {panel.state === 'failed' ? (
        <div className="mt-5 min-h-96 space-y-2 border-t border-panel-line pt-5 @[720px]/workspace:min-h-52">
          <p role="alert" className="text-sm">
            No pudimos cargar estos números.
          </p>
          <button type="button" className={setupPanelBtn} disabled={panel.busy} onClick={panel.retry}>
            Reintentar
          </button>
        </div>
      ) : !figures ? (
        // Keys: reusing the pulsing node for the figures counts as a layout shift.
        <div key="loading" aria-busy="true" className="mt-5 min-h-96 animate-pulse rounded-lg bg-panel-line @[720px]/workspace:min-h-52">
          <span className="sr-only">Cargando…</span>
        </div>
      ) : (
        <div key="ready">
          <SetupPanelStats>
            {figures.stats.map((figure) => (
              <SetupPanelStat key={figure.label} label={figure.label} value={nf.format(figure.value)} hint={figure.hint}>
                {figure.of ? (
                  <span aria-hidden="true" className="my-1 block h-2 overflow-hidden rounded-full bg-panel-line">
                    <i
                      className="block h-full rounded-full bg-panel-accent"
                      style={{ width: `${Math.min(100, (figure.value / figure.of) * 100)}%` }}
                    />
                  </span>
                ) : null}
              </SetupPanelStat>
            ))}
          </SetupPanelStats>
          {figures.facts.length > 0 ? (
            <SetupPanelFacts facts={figures.facts.map((f) => [f.label, nf.format(f.value)] as const)} />
          ) : null}
        </div>
      )}
    </SetupPanel>
  );
}

/** Two bars high, the same while it loads. */
function BoxBars({ children }: { children?: React.ReactNode }) {
  if (children) return <div className="min-h-24">{children}</div>;
  return (
    <div aria-busy="true" className="h-24 animate-pulse rounded-lg bg-surface-alt">
      <span className="sr-only">Cargando…</span>
    </div>
  );
}

function OpenChatsBox({ panel }: { panel: Source<SelliumPanelDto> }) {
  const chat = panel.data?.chat;
  // A failed or refused read is told once, by the panel.
  if (panel.state !== 'loading' && !chat) return null;
  return (
    <HomeBox id="open-chats" title="Chats abiertos">
      {chat ? (
        <BoxBars>
          <BarList
            label="Chats abiertos según quién los tiene"
            layout="above"
            max={chat.open}
            bars={[
              { key: 'assigned', label: 'Con una persona asignada', value: chat.assigned, amount: nf.format(chat.assigned) },
              { key: 'unassigned', label: 'Sin asignar', value: chat.unassigned, amount: nf.format(chat.unassigned) },
            ]}
          />
        </BoxBars>
      ) : (
        <BoxBars />
      )}
    </HomeBox>
  );
}

function FolderChatsBox({ folders }: { folders: Source<ChatFoldersAdminDto> }) {
  if (folders.state === 'denied') return null;
  const data = folders.data;
  const rows = data
    ? [
        ...data.folders
          .filter((f) => !f.archivedAt)
          .map((f) => ({ key: f.id, label: f.label, value: f.conversationCount ?? 0 })),
        { key: 'unfiled', label: 'Sin carpeta', value: data.unfiledCount },
      ]
    : [];
  return (
    <HomeBox id="folder-chats" title="Chats por carpeta" link={{ href: FOLDERS_HREF, label: 'Ver carpetas' }}>
      {folders.state === 'failed' ? (
        <HomeFailure message="No pudimos cargar las carpetas." busy={folders.busy} onRetry={folders.retry} />
      ) : !data ? (
        <BoxBars />
      ) : (
        <BoxBars>
          <BarList
            label="Chats en cada carpeta"
            layout="above"
            bars={rows.map((row) => ({ ...row, amount: nf.format(row.value) }))}
          />
        </BoxBars>
      )}
    </HomeBox>
  );
}

/**
 * Setup → Sellium → Resumen: only figures the platform returns today, for a tenant with the chat
 * licence, the orders one, or both.
 */
export function SelliumSummaryPage() {
  const me = useSource(['setup', 'sellium', 'me'], () => getJson<Me>('/api/auth/me'));
  const modules = me.data?.modules ?? [];
  const chat = modules.includes('sellium-chat');
  const models = modules.includes('vantios') && (me.data?.user?.permissions ?? []).includes(VANTIOS_MODELS_PERMISSION);
  const panel = useSource(['setup', 'sellium', 'panel'], () => getJson<SelliumPanelDto>('/api/sellium/panel'));
  const folders = useSource(
    ['setup', 'sellium', 'chat-folders'],
    () => getJson<ChatFoldersAdminDto>('/api/setup/chat-folders'),
    chat,
  );
  const active = folders.data?.folders.filter((f) => !f.archivedAt).length;
  const subtitle = !me.data
    ? '\u00a0'
    : chat
      ? modules.includes('sellium-orders')
        ? 'Chat, clientes y pedidos'
        : 'Chat'
      : 'Clientes y pedidos';
  const hasSettings = chat || models;

  return (
    <div className="space-y-4">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Sellium' }, { label: 'Resumen de Sellium' }]}
        title="Resumen de Sellium"
      />
      <SelliumPanel panel={panel} subtitle={subtitle} />
      {chat || me.state === 'loading' ? (
        <SetupBoxRow>
          <OpenChatsBox panel={panel} />
          <FolderChatsBox folders={folders} />
        </SetupBoxRow>
      ) : null}
      {me.state === 'loading' || me.state === 'failed' || hasSettings ? (
        <HomeBox id="settings" title="Ajustes de Sellium">
          {me.state === 'failed' ? (
            <HomeFailure message="No pudimos cargar los ajustes." busy={me.busy} onRetry={me.retry} />
          ) : me.state === 'loading' ? (
            <HomeSkeleton />
          ) : (
            <SetupRows>
              {chat ? (
                <>
                  <SetupRow
                    href={FOLDERS_HREF}
                    lead={<Folder className="size-5 text-primary" aria-hidden="true" />}
                    title="Carpetas y reglas"
                    detail="Dónde va cada conversación."
                    aside={active === undefined ? undefined : `${active} ${plural(active, 'carpeta', 'carpetas')}`}
                  />
                  <SetupRow
                    href={ASSISTANT_HREF}
                    lead={<Bot className="size-5 text-primary" aria-hidden="true" />}
                    title="Asistente del chat"
                    detail="Responde primero en el chat."
                  />
                </>
              ) : null}
              {models ? (
                <SetupRow
                  href={MODEL_HREF}
                  lead={<Sparkles className="size-5 text-primary" aria-hidden="true" />}
                  title="Modelo de IA"
                  detail="Con qué responde VantiOS en esta app."
                />
              ) : null}
            </SetupRows>
          )}
        </HomeBox>
      ) : null}
    </div>
  );
}
