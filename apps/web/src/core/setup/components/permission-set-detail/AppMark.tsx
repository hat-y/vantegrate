import React from 'react';
import { Settings } from 'lucide-react';
import { AppMark as KnownAppMark, type SetupAppId } from '../home/icons';
import { SETUP_APP } from './catalogue';

const KNOWN: readonly string[] = ['sellium', 'arconte', 'vantios'] satisfies SetupAppId[];

/** What identifies an app: its own mark, a gear for «Configuración» or its initial. */
export function AppMark({ id, label }: { id: string; label: string }) {
  if (KNOWN.includes(id)) {
    return (
      <span className="grid size-8 shrink-0 place-items-center">
        <KnownAppMark app={id as SetupAppId} size={28} />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-sm font-bold text-primary">
      {id === SETUP_APP ? <Settings className="size-4" /> : label.charAt(0).toLocaleUpperCase('es')}
    </span>
  );
}
