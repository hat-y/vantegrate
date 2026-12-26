/** Where the person is in bringing a file in: what is done has a tick (designs 03 and 04). */

import { Check } from 'lucide-react';

const STEPS = ['Archivo', 'Columnas', 'Revisar', 'Listo'];

export default function Steps({ current }: { current: number }) {
  return (
    <ol aria-label="Pasos de la carga" className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-semibold">
      {STEPS.map((name, i) => (
        <li
          key={name}
          aria-current={i === current ? 'step' : undefined}
          className={`flex items-center gap-1.5 ${i === current ? 'text-primary' : 'text-text-muted'}`}
        >
          <span
            aria-hidden="true"
            className={`flex size-6 items-center justify-center rounded-full tabular-nums ${
              i < current
                ? 'bg-primary-soft text-primary'
                : i === current
                  ? 'bg-primary text-white'
                  : 'border border-border-strong'
            }`}
          >
            {i < current ? <Check className="size-3.5" /> : i + 1}
          </span>
          {name}
          {i < current ? <span className="sr-only"> (hecho)</span> : null}
        </li>
      ))}
    </ol>
  );
}
