import type { VantiosCardDto, VantiosCardLineDto } from '@vantegrate/api-types';
import { TriangleAlert } from 'lucide-react';
import Link from 'next/link';

const CHANGES: Record<string, string> = {
  added: 'Se agrega',
  changed: 'Cambia',
  removed: 'Se quita',
};

/** An amount never wraps between its sign and its figure. */
export const keepAmounts = (text: string) => text.replace(/\$ (?=-?\d)/g, '$\u00a0');

function Line({ line }: { line: VantiosCardLineDto }) {
  return (
    <li data-change={line.change}>
      <div>
        {line.change ? <span className="vantios-card-change">{CHANGES[line.change]}</span> : null}
        <span className="vantios-card-product">
          {line.quantity} × {line.name}
        </span>
        {line.unitPrice ? <small>{keepAmounts(line.unitPrice)} c/u</small> : null}
        {line.was === undefined ? null : <small>antes {line.was}</small>}
      </div>
      {line.subtotal ? (
        <span className="vantios-card-amount">{keepAmounts(line.subtotal)}</span>
      ) : null}
    </li>
  );
}

/** A proposal in parts, to be read at a glance: who, what, how much, what is short and the rest. */
export function ProposalCard({ card, linkLabel }: { card: VantiosCardDto; linkLabel?: string }) {
  return (
    <div className="vantios-card">
      {card.subject ? <p className="vantios-card-subject">{card.subject}</p> : null}
      {card.client ? (
        <dl className="vantios-card-client">
          <dt>Cliente</dt>
          <dd>{card.client}</dd>
        </dl>
      ) : null}
      {card.lines?.length ? (
        <ul className="vantios-card-lines" aria-label="Productos">
          {card.lines.map((line, i) => (
            <Line key={i} line={line} />
          ))}
        </ul>
      ) : null}
      {card.total ? (
        <dl className="vantios-card-total">
          <dt>Total</dt>
          <dd>
            {card.totalBefore ? <small>antes {keepAmounts(card.totalBefore)}</small> : null}
            <strong>{keepAmounts(card.total)}</strong>
          </dd>
        </dl>
      ) : null}
      {card.notices?.map((notice) => (
        <p key={notice} className="vantios-card-notice" role="note">
          <TriangleAlert size={16} aria-hidden="true" />
          {notice}
        </p>
      ))}
      {card.fields?.length ? (
        <dl className="vantios-card-fields">
          {card.fields.map((field) => (
            <div key={field.name}>
              <dt>{field.name}</dt>
              <dd>
                {field.before === undefined ? null : (
                  <>
                    <span className="vantios-card-before">{keepAmounts(field.before)}</span> →{' '}
                  </>
                )}
                {keepAmounts(field.value)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {card.link ? (
        <Link href={card.link.href} className="vantios-card-link">
          {linkLabel ?? card.link.label}
        </Link>
      ) : null}
    </div>
  );
}
