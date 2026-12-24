'use client';

import React from 'react';
import { Bot, Folder, Sparkles } from 'lucide-react';
import type { ChatFoldersAdminDto, SelliumChatMonthDto, SelliumPanelDto } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import { DailyChart } from '@/core/components/ui/DailyChart';
import { monthName } from '@/core/modules/vantios/setup/usageMath';
import { durationText, monthDays } from '@/core/setup/components/home/figures';
import { HomeBox, HomeFailure } from '@/core/setup/components/home/HomeBox';
import { AppMark } from '@/core/setup/components/home/icons';
import { useOnceReady, useSource, type Source } from '@/core/setup/components/home/source';
import {
  CHAT_READ_PERMISSION,
  chatFoldersQuery,
  meQuery,
  selliumChatMonthQuery,
  selliumPanelQuery,
} from '@/core/setup/queryKeys';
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

const nf = new Intl.NumberFormat('es-AR');
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

interface Figure {
  label: string;
  value: string;
  hint?: string;
  /** Percent drawn as a bar. */
  bar?: number;
}

/** The figures the panel read brought; what the caller may not read is simply not there. */
function figuresOf({ chat, ordersToConfirm, customersTotal, productsActive, lowStockProducts }: SelliumPanelDto) {
  const counts: [label: string, value: number][] = [];
  if (chat) counts.push(['Esperan a una persona', chat.needsHuman], ['Con el asistente', chat.withAgent]);
  if (ordersToConfirm != null) counts.push(['Pedidos sin confirmar', ordersToConfirm]);
  if (customersTotal != null) counts.push(['Clientes', customersTotal]);
  if (productsActive != null) counts.push(['Productos activos', productsActive]);
  if (lowStockProducts) counts.push(['Con poco stock', lowStockProducts.count]);
  const stats: Figure[] = chat
    ? [{ label: 'Chats abiertos', value: nf.format(chat.open), hint: `${nf.format(chat.unread)} sin leer` }]
    : counts.map(([label, value]) => ({ label, value: nf.format(value) }));
  return { stats, facts: chat ? counts.map(([label, value]) => [label, nf.format(value)] as const) : [] };
}

/** The figures of the month that have at least one case, each saying what it is counted over. */
function monthFigures({ firstResponse, closing }: SelliumChatMonthDto) {
  const stats: Figure[] = [];
  if (firstResponse?.medianSeconds != null) {
    const { answered, unanswered } = firstResponse;
    const over =
      answered === 1 ? 'Es 1 chat nuevo con respuesta' : `La mitad esperó menos. Sobre ${nf.format(answered)} chats nuevos con respuesta`;
    stats.push({
      label: 'Primera respuesta',
      value: durationText(firstResponse.medianSeconds),
      hint: unanswered > 0 ? `${over}; ${nf.format(unanswered)} sin responder.` : `${over}.`,
    });
  }
  if (closing) {
    const { timed, withoutPerson } = closing;
    stats.push({
      label: 'Tiempo hasta cerrar',
      value: durationText(closing.medianSeconds),
      hint: `Desde que el cliente escribe hasta el cierre. ${
        timed === 1 ? 'Es 1 chat.' : `La mitad de ${nf.format(timed)} chats tardó menos.`
      }`,
    });
    const percent = Math.round((withoutPerson * 100) / timed);
    stats.push({
      label: 'Cerrados sin que responda una persona',
      value: withoutPerson > 0 && percent === 0 ? 'menos de 1 %' : `${percent} %`,
      bar: percent,
      hint: `${nf.format(withoutPerson)} de ${nf.format(timed)} ${timed === 1 ? 'cerrado' : 'cerrados'}: ${
        withoutPerson === 1 ? 'lo' : 'los'
      } contestó solo el asistente.`,
    });
  }
  return stats;
}

function MonthChart({ month }: { month: SelliumChatMonthDto }) {
  const { activity, firstResponse } = month;
  const name = monthName(month.monthStart);
  return (
    <div className="mt-5 space-y-3 border-t border-panel-line pt-5">
      {firstResponse && firstResponse.medianSeconds == null ? (
        <p className="text-sm">
          Todavía no hay primera respuesta para medir: {nf.format(firstResponse.unanswered)}{' '}
          {plural(firstResponse.unanswered, 'chat nuevo', 'chats nuevos')} sin responder.
        </p>
      ) : null}
      {activity ? (
        <>
          <h3 className="text-base font-semibold">Chats por día</h3>
          <DailyChart
            tone="panel"
            whole
            days={monthDays(month, activity.byDay)}
            today={Number(month.today.slice(8, 10))}
            title={`Chats por día de ${name}: ${nf.format(activity.conversations)} en el mes`}
            caption="Chats por día"
            valueHeader="Chats"
            formatValue={(n) => nf.format(n)}
            formatDay={String}
          />
          <p className="max-w-[65ch] text-sm text-panel-muted">Cada día cuenta los chats en los que escribió un cliente.</p>
        </>
      ) : (
        <p className="text-sm">Todavía no escribió ningún cliente este mes.</p>
      )}
    </div>
  );
}

function SelliumPanel({
  panel,
  month,
  waiting,
  expectsMonth,
  subtitle,
}: {
  panel: Source<SelliumPanelDto>;
  month: Source<SelliumChatMonthDto>;
  /** The month is still on its way: the whole panel waits, so nothing moves when it lands. */
  waiting: boolean;
  /** The panel will hold the month too: room for it from the skeleton on, whatever comes. */
  expectsMonth: boolean;
  subtitle: string;
}) {
  if (panel.state === 'denied') return null;
  const figures = panel.data && !waiting ? figuresOf(panel.data) : null;
  if (figures && figures.stats.length + figures.facts.length === 0) return null;
  const stats = figures ? [...figures.stats, ...(month.data ? monthFigures(month.data) : [])] : [];
  const name = month.data ? ` · ${monthName(month.data.monthStart)}` : '';
  return (
    <SetupPanel id="sellium" title="Sellium" subtitle={`${subtitle}${name}`} icon={<AppMark app="sellium" size={36} />}>
      <div
        data-reserved=""
        className={
          expectsMonth ? 'min-h-[60rem] @[720px]/workspace:min-h-[44rem]' : 'min-h-96 @[720px]/workspace:min-h-52'
        }
      >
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
        <div
          key="loading"
          aria-busy="true"
          className={`mt-5 animate-pulse rounded-lg bg-panel-line ${
            expectsMonth ? 'min-h-[58rem] @[720px]/workspace:min-h-[42rem]' : 'min-h-80 @[720px]/workspace:min-h-40'
          }`}
        >
          <span className="sr-only">Cargando…</span>
        </div>
      ) : (
        <div key="ready">
          <SetupPanelStats>
            {stats.map((figure) => (
              <SetupPanelStat key={figure.label} label={figure.label} value={figure.value} hint={figure.hint}>
                {figure.bar !== undefined ? (
                  <span aria-hidden="true" className="my-1 block h-2 overflow-hidden rounded-full bg-panel-line">
                    <i className="block h-full rounded-full bg-panel-accent" style={{ width: `${Math.min(100, figure.bar)}%` }} />
                  </span>
                ) : null}
              </SetupPanelStat>
            ))}
          </SetupPanelStats>
          {month.data ? <MonthChart month={month.data} /> : null}
          {month.state === 'failed' ? (
            <div className="mt-5 space-y-2 border-t border-panel-line pt-5">
              <p role="alert" className="text-sm">
                No pudimos cargar los números del mes.
              </p>
              <button type="button" className={setupPanelBtn} disabled={month.busy} onClick={month.retry}>
                Reintentar
              </button>
            </div>
          ) : null}
          {figures.facts.length > 0 ? <SetupPanelFacts facts={figures.facts} /> : null}
        </div>
      )}
      </div>
    </SetupPanel>
  );
}

const CHANNELS: Record<string, string> = { Whatsapp: 'WhatsApp', Email: 'Correo' };

/** Left out when refused or when nobody wrote; the panel tells a failed read. */
function ChannelsBox({ channels }: { channels: { channel: string; conversations: number }[] }) {
  return (
    <HomeBox id="channels" title="Por dónde escriben este mes">
        <BoxBars>
          <BarList
            label="Chats del mes por canal"
            layout="above"
            bars={channels.map((c) => ({
              key: c.channel,
              label: CHANNELS[c.channel] ?? c.channel,
              value: c.conversations,
              amount: nf.format(c.conversations),
            }))}
          />
        </BoxBars>
    </HomeBox>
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
  const me = useSource(meQuery.queryKey, meQuery.queryFn);
  const modules = Array.isArray(me.data?.modules) ? me.data.modules : [];
  const permissions = Array.isArray(me.data?.user?.permissions) ? me.data.user.permissions : [];
  const chat = modules.includes('sellium-chat');
  const models = modules.includes('vantios') && permissions.includes(VANTIOS_MODELS_PERMISSION);
  const panel = useSource(selliumPanelQuery.queryKey, selliumPanelQuery.queryFn);
  const folders = useSource(chatFoldersQuery.queryKey, chatFoldersQuery.queryFn, chat);
  // What the page already knows it may not read is not asked nor given room.
  const readsChats = chat && permissions.includes(CHAT_READ_PERMISSION);
  const month = useSource(selliumChatMonthQuery.queryKey, selliumChatMonthQuery.queryFn, readsChats);
  const waiting = me.state === 'loading' || month.state === 'loading';
  const active = folders.data?.folders.filter((f) => !f.archivedAt).length;
  const channels = month.data?.activity?.byChannel;
  // Under the panel only once it has its final height.
  const settled = useOnceReady(!waiting && panel.state !== 'loading' && folders.state !== 'loading');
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
      <SelliumPanel
        panel={panel}
        month={month}
        waiting={waiting}
        expectsMonth={me.state === 'loading' || readsChats}
        subtitle={subtitle}
      />
      {settled && chat ? (
        <>
          {/* Two boxes share the first row, whether or not there are channels to show. */}
          <SetupBoxRow>
            {channels ? <ChannelsBox channels={channels} /> : <OpenChatsBox panel={panel} />}
            <FolderChatsBox folders={folders} />
          </SetupBoxRow>
          {channels ? <OpenChatsBox panel={panel} /> : null}
        </>
      ) : null}
      {settled && (me.state === 'failed' || hasSettings) ? (
        <HomeBox id="settings" title="Ajustes de Sellium">
          {me.state === 'failed' ? (
            <HomeFailure message="No pudimos cargar los ajustes." busy={me.busy} onRetry={me.retry} />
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
