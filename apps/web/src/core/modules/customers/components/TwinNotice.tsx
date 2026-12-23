'use client';

/** «Posible duplicado» of a customer's record. A notice: nothing is refused. */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { customerTwinsAction, type CustomerTwinsResult } from '../actions';
import { sharedWith } from '../twinCopy';

const load = (recordId: string): Promise<CustomerTwinsResult> =>
  customerTwinsAction(recordId).catch(() => ({ kind: 'error' as const }));

/** `version` changes when the record does, so an edited value is compared again. */
export default function TwinNotice({ recordId, version }: { recordId: string; version?: string }) {
  const [result, setResult] = useState<CustomerTwinsResult | null>(null);

  useEffect(() => {
    let live = true;
    void load(recordId).then((next) => {
      if (live) setResult(next);
    });
    return () => {
      live = false;
    };
  }, [recordId, version]);

  const retry = useCallback(() => void load(recordId).then(setResult), [recordId]);

  if (result?.kind === 'error') {
    return (
      <p role="alert" className="text-sm text-status-danger">
        No se pudo revisar si este cliente está repetido.{' '}
        <button type="button" onClick={retry} className="min-h-11 font-semibold underline sm:min-h-0">
          Reintentar
        </button>
      </p>
    );
  }
  if (!result || result.items.length === 0) return null;
  return (
    <section
      aria-labelledby="customer-twin-title"
      className="rounded-xl border border-status-warning/40 bg-status-warning-soft px-4 py-3 text-sm text-text-main"
    >
      <h2 id="customer-twin-title" className="font-semibold">
        Posible duplicado
      </h2>
      <ul>
        {result.items.map((twin) => (
          <li key={twin.id} className="break-words">
            {'Se parece a '}
            <Link
              href={`/sellium/customers/${twin.id}`}
              className="inline-flex min-h-11 items-center font-semibold text-primary underline sm:min-h-0"
            >
              {twin.name ?? 'Ver cliente'}
            </Link>
            {`: ${sharedWith(twin.matches, twin.values)}.`}
          </li>
        ))}
      </ul>
    </section>
  );
}
