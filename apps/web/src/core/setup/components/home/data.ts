'use client';

import type {
  VantiosModelCatalogDto,
  VantiosSettingsDto,
} from '@vantegrate/api-types';
import { arconteDocuments } from '@/core/modules/arconte/lib/client';
import {
  MODELS_KEY,
  SETTINGS_KEY,
  USAGE_KEY,
  conversationMonthQuery,
  vantiosAdmin,
} from '@/core/modules/vantios/setup/adminClient';
import { COMPANY_USAGE_PAGE, aiUsage, aiUsageKey, hasAiLicence } from '@/core/modules/vantios/setup/aiUsage';
import { durationText, monthDays } from './figures';
import { COMPANY_PROFILE_QUERY_KEY, fetchCompanyProfile } from '../../company/client';
import { EMAIL_MAILBOXES_QUERY_KEY, fetchEmailMailboxes } from '../../emailMailboxes/client';
import { setupNavFor } from '../../nav';
import {
  ARCONTE_SETTINGS_KEY,
  arconteInsightsKey,
  CHAT_READ_PERMISSION,
  CONVERSATIONS_PERMISSION,
  chatFoldersQuery,
  selliumChatMonthQuery,
  selliumPanelQuery,
  usersQuery,
} from '../../queryKeys';
import { SELLIUM_MODULE_KEYS } from '../../selliumSection';
import type { SetupSection } from '../../types';
import { VANTIOS_MODELS_PERMISSION } from '../../vantiosSection';
import { userPageHref } from '../ui';
import type { SetupAppId } from './icons';
import { useSource, type Source } from './source';

export interface HomeProps {
  /** Registry sections the caller may see (`setupSectionsFor`). */
  sections: SetupSection[];
  /** Licences and grants of `/me`. */
  modules: string[];
  permissions: string[];
}

export const HREF = {
  company: '/setup/administracion/empresa',
  users: '/setup/administracion/users',
  folders: '/setup/administracion/carpetas',
  mail: '/setup/administracion/correo',
  usage: COMPANY_USAGE_PAGE,
  apps: '/setup/aplicaciones',
  documents: '/arconte/mesa-de-entrada',
};

/** What the caller may open, from the same navigation the menu shows. */
export function accessOf({ sections, modules, permissions }: HomeProps) {
  const nav = setupNavFor(sections);
  const pages = new Map(
    nav
      .flatMap((s) => [
        ...s.items.map((item) => ({ item, area: s.LABEL, areaId: s.ID })),
        ...(s.groups ?? []).flatMap((g) => g.items.map((item) => ({ item, area: g.LABEL, areaId: s.ID }))),
      ])
      .filter(({ item }) => item.HREF)
      .map((entry) => [entry.item.HREF as string, entry]),
  );
  const firstPage = (app: SetupAppId) =>
    nav
      .find((s) => s.ID === 'aplicaciones')
      ?.groups?.find((g) => g.ID === app)
      ?.items.find((i) => i.HREF)?.HREF;
  return {
    pages,
    firstPage,
    sellium: SELLIUM_MODULE_KEYS.some((key) => modules.includes(key)),
    chat: modules.includes('sellium-chat'),
    orders: modules.includes('sellium-orders'),
    arconte: modules.includes('arconte'),
    vantios: modules.includes('vantios'),
    ai: hasAiLicence(modules),
    models: modules.includes('vantios') && permissions.includes(VANTIOS_MODELS_PERMISSION),
    chatRead: modules.includes('sellium-chat') && permissions.includes(CHAT_READ_PERMISSION),
    conversations: modules.includes('vantios') && permissions.includes(CONVERSATIONS_PERMISSION),
  };
}
export type Access = ReturnType<typeof accessOf>;

export const useCompany = () => useSource(COMPANY_PROFILE_QUERY_KEY, fetchCompanyProfile);
export const useUsers = () => useSource(usersQuery.queryKey, usersQuery.queryFn);
export const useUsage = (access: Access) => useSource(USAGE_KEY, vantiosAdmin.getUsage, access.vantios);
/** The company's AI spend of the month, the same figures as «Consumo y topes». */
export const useAiUsage = (access: Access) => useSource(aiUsageKey(), () => aiUsage.get(), access.ai);

export interface Signal {
  key: string;
  count: number;
  title: string;
  detail: string;
  href: string;
}

export interface Review {
  state: 'loading' | 'denied' | 'ok';
  signals: Signal[];
  failed: boolean;
  busy: boolean;
  retry: () => void;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

const COMPANY_FIELDS: [key: 'legalName' | 'taxId' | 'supportEmail' | 'website', label: string][] = [
  ['legalName', 'razón social'],
  ['taxId', 'CUIT'],
  ['supportEmail', 'correo de soporte'],
  ['website', 'sitio web'],
];

const joined = (names: string[]) => {
  const text = names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : (names[0] ?? '');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** What is waiting for someone, from the reads the screens that solve it already make. */
export function useReview(access: Access, scope: 'company' | 'apps'): Review {
  const company = useSource(COMPANY_PROFILE_QUERY_KEY, fetchCompanyProfile, scope === 'company');
  const documents = useSource(
    ['setup', 'home', 'arconte-documents'],
    () => arconteDocuments.list({ days: 30, pageSize: 1 }),
    access.arconte,
  );
  const folders = useSource(
    chatFoldersQuery.queryKey,
    chatFoldersQuery.queryFn,
    access.chat && access.pages.has(HREF.folders),
  );
  const mail = useSource(
    EMAIL_MAILBOXES_QUERY_KEY,
    fetchEmailMailboxes,
    scope === 'company' && access.pages.has(HREF.mail),
  );
  const users = useSource(
    usersQuery.queryKey,
    usersQuery.queryFn,
    scope === 'company' && access.pages.has(HREF.users),
  );

  const signals: Signal[] = [];
  const add = (key: string, count: number, one: string, many: string, detail: string, href: string) => {
    if (count > 0) signals.push({ key, count, title: plural(count, one, many), detail, href });
  };
  add(
    'documents',
    documents.data?.summary?.toReview ?? 0,
    'Documento espera a una persona',
    'Documentos esperan a una persona',
    'Arconte',
    HREF.documents,
  );
  if (company.data) {
    const missing = COMPANY_FIELDS.filter(([key]) => !company.data?.[key]).map(([, label]) => label);
    add(
      'company',
      missing.length,
      'Dato de la empresa sin cargar',
      'Datos de la empresa sin cargar',
      joined(missing),
      HREF.company,
    );
  }
  add('folders', folders.data?.unfiledCount ?? 0, 'Chat sin carpeta', 'Chats sin carpeta', 'Sellium', HREF.folders);
  add(
    'mail',
    mail.data?.mailboxes.filter((m) => m.imap?.enabled && m.imap.lastError).length ?? 0,
    'Casilla que no pudo leer el correo',
    'Casillas que no pudieron leer el correo',
    'Correo',
    HREF.mail,
  );

  const never = (users.data ?? []).filter((u) => u.isActive && u.lastLoginAt === null);
  add(
    'never',
    never.length,
    'Persona que nunca entró',
    'Personas que nunca entraron',
    never.length === 1 ? never[0].displayName : 'Usuarios',
    never.length === 1 ? userPageHref(never[0].id) : HREF.users,
  );

  const sources: Source<unknown>[] = [company, documents, folders, mail];
  const asked = sources.filter((s) => s.state !== 'denied');
  const failed = [...asked, users].filter((s) => s.state === 'failed');
  // The people hold nothing back once there is something to show, but «nada pendiente» needs them.
  const loading = asked.some((s) => s.state === 'loading') || (!signals.length && users.state === 'loading');
  return {
    state: asked.length === 0 ? 'denied' : loading ? 'loading' : 'ok',
    signals,
    failed: failed.length > 0,
    busy: failed.some((s) => s.busy),
    retry: () => failed.forEach((s) => s.retry()),
  };
}

export interface AppState {
  app: SetupAppId;
  name: string;
  detail: string;
  status: string;
  href?: string;
}

const NAMES: Record<SetupAppId, string> = { sellium: 'Sellium', arconte: 'Arconte', vantios: 'VantiOS' };

/** Each licensed app the caller may see and what the platform knows about it today. */
export function useAppStates(access: Access) {
  const arconte = useSource(
    ARCONTE_SETTINGS_KEY,
    () => arconteDocuments.settings(),
    access.arconte,
  );
  const vantios = useSource<VantiosSettingsDto>(SETTINGS_KEY, vantiosAdmin.getSettings, access.vantios);
  // Only names the model: without it the row is just shorter.
  const models = useSource<VantiosModelCatalogDto>(MODELS_KEY, vantiosAdmin.getModels, access.models);

  const apps: AppState[] = [];
  const push = (app: SetupAppId, detail: string, status: string) =>
    apps.push({ app, name: NAMES[app], detail, status, href: access.firstPage(app) });
  if (access.sellium) {
    push('sellium', access.chat && access.orders ? 'Chat y pedidos' : access.chat ? 'Chat' : 'Pedidos', 'Activa');
  }
  if (arconte.data) {
    const channels = [
      arconte.data.features?.EmailIntake ? 'correo' : null,
      arconte.data.features?.WhatsAppIntake ? 'WhatsApp' : null,
    ].filter((c): c is string => c !== null);
    push('arconte', channels.length ? joined(channels) : 'Subida manual', 'Activa');
  }
  if (vantios.data) {
    const model = models.data?.models?.find((m) => m.id === vantios.data?.standardModel)?.name;
    push('vantios', model ?? 'Asistente', vantios.data.enabled ? 'Encendido' : 'Apagado');
  }
  const failed = [arconte, vantios].filter((s) => s.state === 'failed');
  return {
    loading: arconte.state === 'loading' || vantios.state === 'loading',
    failed: failed.length > 0,
    busy: failed.some((s) => s.busy),
    retry: () => failed.forEach((s) => s.retry()),
    apps,
  };
}

export interface AppFigure {
  app: SetupAppId;
  name: string;
  state: 'loading' | 'failed' | 'ok';
  busy: boolean;
  retry: () => void;
  value?: string;
  label?: string;
  /** One value per day, oldest first, with the title and value name of its chart. */
  daily?: {
    title: string;
    valueHeader: string;
    points: { day: number; label: string; value: number }[];
    money?: boolean;
  };
  note?: { strong: string; text: string };
}

const nf = new Intl.NumberFormat('es-AR');
const dayOf = (iso: string) => Number(iso.slice(8, 10));
const shortDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** The days of the month until today, for the bars of a column. */
const dailyPoints = (
  month: { monthStart: string; today: string; daysInMonth: number },
  byDay: ReadonlyArray<{ day: string; conversations: number }>,
) =>
  monthDays(month, byDay)
    .filter((d) => !d.future)
    .map((d) => ({ day: d.day, value: d.value, label: shortDay(`${month.monthStart.slice(0, 8)}${String(d.day).padStart(2, '0')}`) }));

/** One column per licensed app, only with figures the API returns today. */
export function useAppFigures(access: Access, usage: ReturnType<typeof useUsage>): AppFigure[] {
  const panel = useSource(selliumPanelQuery.queryKey, selliumPanelQuery.queryFn, access.sellium);
  const insights = useSource(
    arconteInsightsKey(30),
    () => arconteDocuments.insights(30),
    access.arconte,
  );
  const users = useUsers();
  const chatMonth = useSource(selliumChatMonthQuery.queryKey, selliumChatMonthQuery.queryFn, access.chatRead);
  const conversations = useSource(
    conversationMonthQuery.queryKey,
    conversationMonthQuery.queryFn,
    access.conversations,
  );
  // VantiOS's own spend per day, as its page shows it (the VantiOS usage is the whole company's).
  const vantiosSpend = useSource(
    aiUsageKey('vantios'),
    () => aiUsage.get('vantios'),
    access.vantios && !access.conversations,
  );
  const figures: AppFigure[] = [];
  /** `month` is the app's figures of the month: the column waits for them and tells their failure. */
  const column = <T,>(
    app: SetupAppId,
    source: Source<T>,
    fill: (data: T) => Partial<AppFigure> | null,
    month?: { source: Source<unknown>; figures: Partial<AppFigure> | null },
  ) => {
    const reads: Source<unknown>[] = month && month.source.state !== 'denied' ? [month.source] : [];
    if (source.state !== 'denied') reads.push(source);
    else if (!month?.figures) return;
    const failed = reads.filter((s) => s.state === 'failed' && (s !== source || !month?.figures));
    const loading = reads.some((s) => s.state === 'loading');
    const filled = loading || failed.length > 0 ? {} : (month?.figures ?? (source.data !== undefined ? fill(source.data) : {}));
    if (!filled) return;
    figures.push({
      app,
      name: NAMES[app],
      state: loading ? 'loading' : failed.length > 0 ? 'failed' : 'ok',
      busy: failed.some((s) => s.busy),
      retry: () => failed.forEach((s) => s.retry()),
      ...filled,
    });
  };

  const chats = chatMonth.data?.activity;
  const firstAnswer = chatMonth.data?.firstResponse?.medianSeconds;
  const chatsFigures: Partial<AppFigure> | null =
    chatMonth.data && chats
      ? {
          value: nf.format(chats.conversations),
          label: plural(chats.conversations, 'chat este mes', 'chats este mes'),
          daily: {
            title: 'Chats por día',
            valueHeader: 'Chats',
            points: dailyPoints(chatMonth.data, chats.byDay),
          },
          note: firstAnswer == null ? undefined : { strong: durationText(firstAnswer), text: 'primera respuesta' },
        }
      : null;

  const monthly = conversations.data?.month;
  // Counted as on the VantiOS summary: active people, and who of them spent this month.
  const spenders = new Set(usage.data?.users.filter((u) => u.tokens > 0 || u.costMicroUsd > 0).map((u) => u.userId));
  const active = users.data?.filter((u) => u.isActive);
  const used = active?.filter((u) => spenders.has(u.id)).length ?? 0;
  const conversationsFigures: Partial<AppFigure> | null = monthly
    ? {
        value: nf.format(monthly.conversations),
        label: plural(monthly.conversations, 'conversación este mes', 'conversaciones este mes'),
        daily: {
          title: 'Conversaciones por día',
          valueHeader: 'Conversaciones',
          points: dailyPoints(monthly, monthly.byDay),
        },
        note:
          usage.data && active?.length
            ? { strong: `${used} de ${active.length}`, text: plural(active.length, 'persona lo usó', 'personas lo usaron') }
            : undefined,
      }
    : null;

  column('sellium', panel, ({ chat, ordersToConfirm }) => {
    if (chat) {
      return {
        value: nf.format(chat.open),
        label: plural(chat.open, 'chat abierto', 'chats abiertos'),
        note: {
          strong: nf.format(chat.needsHuman),
          text: plural(chat.needsHuman, 'espera a una persona', 'esperan a una persona'),
        },
      };
    }
    if (ordersToConfirm === undefined || ordersToConfirm === null) return null;
    return {
      value: nf.format(ordersToConfirm),
      label: plural(ordersToConfirm, 'pedido sin confirmar', 'pedidos sin confirmar'),
    };
  }, { source: chatMonth, figures: chatsFigures });
  column('arconte', insights, (data) => ({
    value: nf.format(data.received),
    label: plural(data.received, 'documento en los últimos 30 días', 'documentos en los últimos 30 días'),
    daily:
      data.granularity !== 'week' && data.series?.length
        ? {
            title: 'Documentos por día, últimos 30 días',
            valueHeader: 'Documentos',
            points: data.series.map((s) => ({ day: dayOf(s.key), label: shortDay(s.key), value: s.total })),
          }
        : undefined,
    note: data.read
      ? { strong: `${Math.floor((data.untouched * 100) / data.read)} %`, text: 'leídos sin tocar' }
      : undefined,
  }));
  column('vantios', usage, (data) => {
    const used = data.users.filter((u) => u.tokens > 0 || u.costMicroUsd > 0).length;
    const total = users.data?.length;
    const spendByDay = vantiosSpend.data?.byDay;
    return {
      value: total !== undefined && total >= used ? `${used} de ${total}` : nf.format(used),
      label: plural(used, 'persona lo usó este mes', 'personas lo usaron este mes'),
      daily: spendByDay?.length
        ? {
            title: 'Gasto de VantiOS por día',
            valueHeader: 'Gasto',
            money: true,
            points: Array.from({ length: dayOf(data.today) }, (_, i) => ({
              day: i + 1,
              label: shortDay(`${data.today.slice(0, 8)}${String(i + 1).padStart(2, '0')}`),
              value: spendByDay.find((d) => dayOf(d.day) === i + 1)?.costMicroUsd ?? 0,
            })),
          }
        : undefined,
      // The bars are money while the number above them is people: say so.
      note: spendByDay?.length ? { strong: 'Gasto', text: 'de cada día en las barras' } : undefined,
    };
  }, { source: conversations, figures: conversationsFigures });
  return figures;
}
