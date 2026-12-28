'use client';

import React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Bot } from 'lucide-react';
import type { LabAgentDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { AppMark, type SetupAppId } from '@/core/setup/components/home/icons';
import { SetupEmpty, SetupList, SetupPageHeader, SetupRowCard, setupBtn } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { useLabGrants } from './grants';
import { LABORATORY_SETUP_SECTION, TRY_ARCONTE, tryHref } from './section';

const [PAGE] = LABORATORY_SETUP_SECTION.items;

const AGENTS: Record<`${LabAgentDto['key']}`, { name: string; app: SetupAppId; appName: string }> = {
  vantios: { name: 'VantiOS', app: 'vantios', appName: 'VantiOS' },
  'arconte-reading': { name: 'Lectura de facturas', app: 'arconte', appName: 'Arconte' },
  'chat-summary': { name: 'Resumen de conversaciones', app: 'sellium', appName: 'Sellium' },
};

const APP_NAMES: Record<string, string> = { arconte: 'Arconte', sellium: 'Sellium' };

/** One line per model: with its app when it is not the same everywhere. */
function modelLines({ models }: LabAgentDto): string[] {
  if (models.length === 0) return ['Sin modelo configurado'];
  return models.map(({ app, model }) => (app ? `En ${APP_NAMES[app] ?? app}: ${model}` : model));
}

const known = (agent: LabAgentDto) => agent.key in AGENTS;

/** Only the reading of invoices can be tried so far. */
function TryLink({ agent }: { agent: LabAgentDto['key'] }) {
  const { run, loading } = useLabGrants();
  if (agent !== TRY_ARCONTE || loading) return null;
  const { name } = AGENTS[agent];
  return (
    <Link href={tryHref(agent)} aria-label={run ? `Probar ${name}` : `Ver casos de ${name}`} className={setupBtn}>
      {run ? 'Probar' : 'Casos'}
    </Link>
  );
}

const COLUMNS: DataTableColumn<LabAgentDto>[] = [
  {
    key: 'agent',
    header: 'Agente',
    minWidth: 220,
    rowHeader: true,
    cell: (agent) => (
      <span className="flex min-w-0 items-center gap-3 font-semibold">
        <AppMark app={AGENTS[agent.key].app} />
        {AGENTS[agent.key].name}
      </span>
    ),
  },
  { key: 'app', header: 'Aplicación', width: 180, cell: (agent) => AGENTS[agent.key].appName },
  { key: 'model', header: 'Modelo en uso', minWidth: 240,
    cell: (agent) => modelLines(agent).map((line) => <span key={line} className="block">{line}</span>),
  },
  { key: 'try', header: 'Abrir', width: 120, align: 'right', cell: ({ key }) => <TryLink agent={key} /> },
];

export const AGENTS_QUERY_KEY = ['setup', 'lab', 'agents'] as const;

export async function fetchAgents(): Promise<LabAgentDto[]> {
  const res = await fetch('/api/setup/lab/agents', { cache: 'no-store' });
  if (!res.ok) throw new Error(`lab agents: ${res.status}`);
  // An agent this version of the web has no name for is left out: the API deploys first.
  return ((await res.json()) as LabAgentDto[]).filter(known);
}

export function LabAgentsPage() {
  const agents = useQuery({ queryKey: AGENTS_QUERY_KEY, queryFn: fetchAgents, retry: false });
  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: LABORATORY_SETUP_SECTION.LABEL },
          { label: PAGE.LABEL },
        ]}
        title={PAGE.LABEL}
        description={PAGE.DESCRIPTION}
      />
      {agents.data ? (
        agents.data.length > 0 ? (
          <SetupList label="Agentes de la empresa">
            <DataTable
              rows={agents.data}
              columns={COLUMNS}
              rowKey={(agent) => agent.key}
              ariaLabel="Agentes"
              renderMobileCard={(agent) => (
                <SetupRowCard
                  dense
                  leading={<AppMark app={AGENTS[agent.key].app} size={40} />}
                  title={AGENTS[agent.key].name}
                  lines={[AGENTS[agent.key].appName, ...modelLines(agent)]}
                  aside={<TryLink agent={agent.key} />}
                />
              )}
            />
          </SetupList>
        ) : (
          <SetupEmpty
            icon={Bot}
            title="Esta empresa todavía no tiene agentes"
            description="Aparecen solos cuando la empresa contrata VantiOS, Arconte o el chat de Sellium."
          />
        )
      ) : agents.isError ? (
        <LoadFailure
          message="No se pudieron cargar los agentes."
          busy={agents.isFetching}
          onRetry={() => void agents.refetch()}
        />
      ) : (
        <div aria-busy="true" className="min-h-60 rounded-xl bg-surface-alt p-5">
          <p className="text-sm text-text-muted">Cargando agentes…</p>
        </div>
      )}
    </div>
  );
}
