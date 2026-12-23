import React from 'react';
import { GripHorizontal } from 'lucide-react';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { AppIcon } from '@/core/components/AppIcon';
import '@/core/components/icons';
import { AppMark } from '../home/icons';

export function CompanyAppMark({ slug, label }: { slug: string; label: string }) {
  if (slug === 'sellium' || slug === 'arconte') return <AppMark app={slug} size={24} />;
  if (slug === 'revio') {
    return (
      <span aria-hidden="true" data-mark="revio" className="grid size-6 shrink-0 place-items-center">
        <AppIcon name="revio" size={24} />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-md bg-primary-soft text-xs font-semibold text-primary">
      {label.charAt(0).toUpperCase()}
    </span>
  );
}

/** Says a row can be dragged; the keyboard orders from its «···». */
export function DragHandle() {
  return <GripHorizontal aria-hidden="true" className="size-4 shrink-0 cursor-grab text-text-muted" />;
}

export function HiddenBadge() {
  return (
    <StatusBadge status="warning" className="shrink-0">
      Oculta
    </StatusBadge>
  );
}

export function ContractBadge({ licensed }: { licensed: boolean }) {
  return (
    <StatusBadge status={licensed ? 'primary' : 'neutral'} className="whitespace-nowrap">
      {licensed ? 'Contratada' : 'No contratada'}
    </StatusBadge>
  );
}
