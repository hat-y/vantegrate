'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { setupNavFor } from '../nav';
import { matchSetupQuickFind } from '../quickFind';
import { CompanySummary } from './home/CompanySummary';
import type { HomeProps } from './home/data';
import { useShownOnWide } from './home/useShownOnWide';
import { SetupSearchInput } from './SetupSearchInput';
import { SetupSearchResults } from './SetupSearchResults';
import { SetupSidebar } from './SetupSidebar';
import { SetupPageHeader } from './ui/SetupPageHeader';

function subscribeHash(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

/** The list of areas: the Setup home of a phone, with its own search. */
function AreaList({ sections }: Pick<HomeProps, 'sections'>) {
  const router = useRouter();
  const nav = useMemo(() => setupNavFor(sections), [sections]);
  const [query, setQuery] = useState('');
  // A back link names the area it comes from (`/setup#arconte`).
  const area = useSyncExternalStore(subscribeHash, () => window.location.hash.slice(1), () => '');
  const wanted = query.trim();
  const hits = useMemo(() => (wanted ? matchSetupQuickFind(nav, wanted).hits : []), [nav, wanted]);
  return (
    <div className="space-y-3">
      <SetupPageHeader crumbs={[{ label: 'Configuración' }]} title="Configuración" />
      <SetupSearchInput
        id="setup-list-search"
        label="Buscar un ajuste"
        hideLabel
        placeholder="Buscar un ajuste"
        value={query}
        onChange={setQuery}
        resultStatus={wanted ? (hits.length === 1 ? '1 resultado' : `${hits.length} resultados`) : ''}
        onSubmitSearch={() => {
          if (hits[0]) router.push(hits[0].href);
        }}
      />
      {wanted ? (
        <SetupSearchResults query={wanted} hits={hits} onClear={() => setQuery('')} />
      ) : (
        <SetupSidebar sections={nav} variant="list" initialOpen={area} />
      )}
    </div>
  );
}

/** The summary's title, panel and two rows of boxes, empty. */
function SummaryPlaceholder() {
  return (
    <div aria-hidden="true" className="space-y-4">
      <div className="h-8" />
      <div className="min-h-56 rounded-xl bg-surface-alt" />
      <div className="min-h-64 rounded-xl bg-surface-alt" />
      <div className="min-h-64 rounded-xl bg-surface-alt" />
    </div>
  );
}

/**
 * `/setup`: the summary of the company where the menu is showing, the list of areas where it is
 * not. CSS picks what is seen; the summary is mounted (and asks for data) only where it is seen.
 */
export function SetupHome(props: HomeProps) {
  const [wideRef, wide] = useShownOnWide();
  return (
    <>
      {wide === true ? null : (
        <div className="@[920px]/workspace:hidden">
          <AreaList sections={props.sections} />
        </div>
      )}
      <div ref={wideRef} className="hidden @[920px]/workspace:block">
        {/* Not measured yet (the server's paint): the room the summary takes. */}
        {wide ? <CompanySummary {...props} /> : <SummaryPlaceholder />}
      </div>
    </>
  );
}
