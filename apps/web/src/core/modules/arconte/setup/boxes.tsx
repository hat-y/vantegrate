'use client';

import React from 'react';
import { AlertTriangle, Mail, MessageCircle, Upload } from 'lucide-react';
import { BarList, type BarItem } from '@/core/components/ui/BarList';
import { HomeBox, HomeFailure, HomeNote, HomeSkeleton } from '@/core/setup/components/home/HomeBox';
import type { Source } from '@/core/setup/components/home/source';
import { SetupRow, SetupRows } from '@/core/setup/components/ui';
import { DOCUMENT_TYPE_LABEL, type ArconteDocument, type DocumentSource } from '../lib/contract';
import { DAYS, arrivedAt, channelName, sourceBars, useInsights, useLatest } from './data';

/** A box fed by one read: its own placeholder and failure; without access there is no box. */
export function SourceBox<T>({
  id,
  title,
  link,
  source,
  failure,
  children,
}: {
  id: string;
  title: string;
  link?: { href: string; label: string };
  source: Source<T>;
  failure: string;
  children: (data: T) => React.ReactNode;
}) {
  if (source.state === 'denied') return null;
  return (
    <HomeBox id={id} title={title} link={link}>
      {source.state === 'loading' ? (
        <HomeSkeleton />
      ) : source.data === undefined ? (
        <HomeFailure message={failure} busy={source.busy} onRetry={source.retry} />
      ) : (
        children(source.data)
      )}
    </HomeBox>
  );
}

const NOTHING_ARRIVED = `No llegó ningún documento en los últimos ${DAYS} días.`;

export function Bars({ bars, label, max }: { bars: BarItem[]; label: string; max: number }) {
  if (max === 0) return <HomeNote>{NOTHING_ARRIVED}</HomeNote>;
  return <BarList bars={bars} label={label} max={max} layout="above" />;
}

const SOURCE_ICON = { email: Mail, whatsapp: MessageCircle, upload: Upload };

/** The type and number printed on a document; its internal code when they cannot be read. */
function documentName(d: ArconteDocument): string {
  const number = [d.pointOfSale, d.documentNumber].filter(Boolean).join('-');
  if (!number) return d.code;
  const type = d.documentType ? (DOCUMENT_TYPE_LABEL[d.documentType] ?? d.documentType) : 'Documento';
  return [type, d.letter, number].filter(Boolean).join(' ');
}

function Lead({ icon: Icon }: { icon: typeof Mail }) {
  return (
    <span className="grid size-8 place-items-center rounded-lg bg-primary-soft text-primary">
      <Icon className="size-4" aria-hidden="true" />
    </span>
  );
}

export function CanalesAside() {
  const insights = useInsights();
  const latest = useLatest(false);
  return (
    <>
      <SourceBox
        id="arrived"
        title={`Llegaron en los últimos ${DAYS} días`}
        source={insights}
        failure="No pudimos contar lo que llegó."
      >
        {(data) => <Bars bars={sourceBars(data)} label="Documentos por canal de ingreso" max={data.received} />}
      </SourceBox>
      <SourceBox id="latest" title="Lo último que entró" source={latest} failure="No pudimos ver lo último que entró.">
        {({ documents }) =>
          documents.length === 0 ? (
            <HomeNote>{NOTHING_ARRIVED}</HomeNote>
          ) : (
            <SetupRows>
              {documents.map((d) => (
                <SetupRow
                  key={d.id}
                  lead={<Lead icon={SOURCE_ICON[d.source as DocumentSource] ?? Upload} />}
                  title={documentName(d)}
                  detail={channelName(d.source)}
                  aside={arrivedAt(d.createdAt)}
                />
              ))}
            </SetupRows>
          )
        }
      </SourceBox>
    </>
  );
}

export function LecturaAside() {
  const insights = useInsights();
  return (
    <SourceBox
      id="reading"
      title={`Últimos ${DAYS} días`}
      link={{ href: '/setup/arconte/resumen', label: 'Ver resumen' }}
      source={insights}
      failure="No pudimos ver cómo viene la lectura."
    >
      {(data) => {
        const approved = data.byStatus
          .filter((slice) => ['approved', 'exported'].includes(slice.key))
          .reduce((sum, slice) => sum + slice.total, 0);
        const bars = [
          ['untouched', 'Aprobados sin tocar', data.untouched],
          ['touched', 'Aprobados con una persona', Math.max(0, approved - data.untouched)],
          ['waiting', 'Esperan a una persona', data.waiting],
        ] as const;
        return (
          <Bars
            label="Cómo terminaron los documentos"
            max={data.received}
            bars={bars.map(([key, label, value]) => ({ key, label, value, amount: String(value) }))}
          />
        );
      }}
    </SourceBox>
  );
}

export function AlertasAside() {
  const latest = useLatest(true);
  return (
    <SourceBox id="alerts" title="Últimas alertas" source={latest} failure="No pudimos ver las últimas alertas.">
      {({ documents }) =>
        documents.length === 0 ? (
          <HomeNote>No hubo alertas en los últimos {DAYS} días.</HomeNote>
        ) : (
          <SetupRows>
            {documents.map((d) => (
              <SetupRow
                key={d.id}
                lead={<Lead icon={AlertTriangle} />}
                title={d.alerts[0]?.label ?? 'Documento con alertas'}
                detail={d.supplierName || documentName(d)}
                aside={arrivedAt(d.createdAt)}
              />
            ))}
          </SetupRows>
        )
      }
    </SourceBox>
  );
}
