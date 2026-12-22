'use client';

import React from 'react';
import { SetupRow, SetupRows } from '../ui';
import { AppMark } from './icons';
import { HomeBox, HomeFailure, HomeNote, HomeSkeleton } from './HomeBox';
import { HREF, type useAppStates, type Review } from './data';

/** «Para revisar»: only what is waiting, never a row with a zero. */
export function ReviewBox({ review }: { review: Review }) {
  if (review.state === 'denied') return null;
  return (
    <HomeBox id="review" title="Para revisar">
      {review.state === 'loading' ? (
        <HomeSkeleton />
      ) : (
        <>
          {review.signals.length > 0 ? (
            <SetupRows>
              {review.signals.map((signal) => (
                <SetupRow
                  key={signal.key}
                  href={signal.href}
                  lead={
                    <span className="grid size-8 place-items-center rounded-lg bg-status-warning-soft font-bold tabular-nums text-status-warning">
                      {signal.count}
                    </span>
                  }
                  title={signal.title}
                  detail={signal.detail}
                />
              ))}
            </SetupRows>
          ) : review.failed ? null : (
            <HomeNote>No hay nada pendiente.</HomeNote>
          )}
          {review.failed ? (
            <HomeFailure message="No pudimos revisar todo." busy={review.busy} onRetry={review.retry} />
          ) : null}
        </>
      )}
    </HomeBox>
  );
}

/** Each licensed app and its state, as a box of either summary. */
export function AppStatesBox({
  states,
  title,
  link,
}: {
  states: ReturnType<typeof useAppStates>;
  title: string;
  link?: boolean;
}) {
  if (!states.loading && !states.failed && states.apps.length === 0) return null;
  return (
    <HomeBox id="apps" title={title} link={link ? { href: HREF.apps, label: 'Ver resumen' } : undefined}>
      {states.loading ? (
        <HomeSkeleton />
      ) : (
        <>
          <SetupRows>
            {states.apps.map((app) => (
              <SetupRow
                key={app.app}
                href={app.href}
                lead={<AppMark app={app.app} size={28} />}
                title={app.name}
                detail={app.detail}
                aside={app.status}
              />
            ))}
          </SetupRows>
          {states.failed ? (
            <HomeFailure message="No pudimos ver el estado de todas." busy={states.busy} onRetry={states.retry} />
          ) : null}
        </>
      )}
    </HomeBox>
  );
}
