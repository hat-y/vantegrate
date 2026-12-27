'use client';

import React, { useId, useState } from 'react';
import { Check, Copy, MessageCircle, Minus, Trash2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import Modal from '@/core/components/ui/Modal';
import { textOn } from '@/core/modules/web-chat/color';
import { SetupField, SetupRow, SetupRows, setupBtn, setupIconBtn, setupInput } from '@/core/setup/components/ui';
import { channelSitesQueryKey, replaceChannelSites } from '@/core/setup/channels/client';
import { MAX_SITES, parseSite, readableSite } from '@/core/setup/channels/sites';
import { ChannelForm } from './ChannelWindows';
import { chatSnippet, type Channel } from './model';
import { useCopy } from './useCopy';

export function DomainsModal({
  channel,
  saved,
  onClose,
}: {
  channel: Channel;
  saved: string[];
  onClose: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [sites, setSites] = useState(saved);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | undefined>();
  /** What was last sent: the server names a rejected site by its place in it. */
  const [sent, setSent] = useState<string[]>([]);

  /** The list with what is in the field, or `null` when that cannot go in it. */
  const withTyped = (): string[] | null => {
    if (!typed.trim()) return sites;
    const host = parseSite(typed);
    const full = Boolean(host) && !sites.includes(host!) && sites.length >= MAX_SITES;
    if (!host || full) {
      setError(full ? `Hasta ${MAX_SITES} sitios.` : 'No es una dirección de sitio válida.');
      return null;
    }
    return sites.includes(host) ? sites : [...sites, host];
  };
  const take = () => {
    const next = withTyped();
    if (!next) return null;
    setSites(next);
    setTyped('');
    setError(undefined);
    return next;
  };

  const rejected = (errors: Record<string, string>) => {
    const found = Object.entries(errors).find(([pointer]) => pointer === '/sites' || pointer.startsWith('/sites/'));
    if (!found) return undefined;
    const host = sent[Number(found[0].slice('/sites/'.length) || Number.NaN)];
    return host ? `${readableSite(host)}: ${found[1]}` : found[1];
  };

  return (
    <ChannelForm<string[]>
      channelId={channel.id}
      send={async (next) => {
        const answer = await replaceChannelSites(channel.id, next);
        client.setQueryData(channelSitesQueryKey(channel.id), answer);
        return answer.line;
      }}
      title="Sitios autorizados"
      description="El chat solo aparece en estos sitios."
      dirty={Boolean(typed) || sites.join() !== saved.join()}
      onClose={onClose}
      changes={() => {
        const next = take();
        if (next) setSent(next);
        return next;
      }}
    >
      {(errors) => (
        <>
          {sites.length > 0 ? (
            <ul className="divide-y divide-border-subtle">
              {sites.map((site) => (
                <li key={site} className="flex min-h-14 items-center justify-between gap-3 py-2">
                  <span className="min-w-0 text-sm text-text-main [overflow-wrap:anywhere]">{readableSite(site)}</span>
                  <button
                    type="button"
                    className={setupIconBtn}
                    aria-label={`Quitar ${readableSite(site)}`}
                    onClick={() => {
                      setSites(sites.filter((s) => s !== site));
                      setError(undefined);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-text-muted">Todavía no hay sitios.</p>
          )}
          <SetupField
            id={id}
            label="Agregar un sitio"
            hint="Por ejemplo www.tuempresa.com."
            error={error ?? rejected(errors)}
          >
            {(aria) => (
              <div className="flex gap-2">
                <input
                  {...aria}
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={2048}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    take();
                  }}
                  className={setupInput}
                />
                <button type="button" className={setupBtn} onClick={take}>
                  Agregar
                </button>
              </div>
            )}
          </SetupField>
        </>
      )}
    </ChannelForm>
  );
}

/** The code a company pastes in its site, ready to copy. */
export function Snippet({ channel }: { channel: Channel }) {
  const copy = useCopy();
  const code = chatSnippet(channel);
  return (
    <div className="space-y-3 py-4">
      <code className="block rounded-lg border border-border-subtle bg-surface-alt px-3 py-2.5 font-mono text-xs text-text-main [overflow-wrap:anywhere]">
        {code}
      </code>
      <button type="button" className={setupBtn} onClick={() => void copy(code, 'Código copiado.')}>
        <Copy className="size-4" aria-hidden="true" />
        Copiar código
      </button>
    </div>
  );
}

const installSteps = (): [string, string][] => [
  ['Autorizá tu sitio.', 'En «Sitios autorizados».'],
  ['Copiá el código.', 'En «Código para tu sitio».'],
  [
    'Pegalo en tu sitio.',
    `Antes del final de la página. Si tu sitio tiene una política de seguridad estricta, permití ${window.location.origin} para scripts y marcos.`,
  ],
  ['Probalo.', 'Abrí tu sitio y escribí en el chat.'],
];

/** What is sent to whoever looks after the site: it cannot open this screen. */
const instructions = (channel: Channel) =>
  [
    'Cómo instalar el chat',
    '',
    ...[
      'El sitio tiene que estar en la lista de sitios autorizados del chat.',
      `Pegá este código: ${chatSnippet(channel)}`,
      installSteps()[2]![1],
      installSteps()[3]![1],
    ].map((line, i) => `${i + 1}. ${line}`),
  ].join('\n');

export function InstallModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const copy = useCopy();
  return (
    <Modal
      open
      onClose={onClose}
      title="Cómo instalar el chat"
      description="Se hace una sola vez en cada sitio."
      size="sm"
      mobileSheet
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={setupBtn}
            onClick={() => void copy(instructions(channel), 'Instrucciones copiadas.')}
          >
            <Copy className="size-4" aria-hidden="true" />
            Copiar instrucciones
          </button>
          <button type="button" className={setupBtn} onClick={onClose}>
            Listo
          </button>
        </div>
      }
    >
      <ol className="space-y-3 py-1 text-sm text-text-main [overflow-wrap:anywhere]">
        {installSteps().map(([title, detail], i) => (
          <li key={title}>
            <b>{`${i + 1}. ${title}`}</b>
            <p className="text-text-muted">{detail}</p>
          </li>
        ))}
      </ol>
    </Modal>
  );
}

const COLOR = /^#[0-9a-f]{6}$/;

/** The platform's colour as the native picker needs it; empty when the token is not written so. */
function platformColor() {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim().toLowerCase();
  return COLOR.test(value) ? value : undefined;
}

export function ColorModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const id = useId();
  const saved = channel.accentColor ?? '';
  const [typed, setTyped] = useState(saved);
  const [showError, setShowError] = useState(false);
  const written = typed.trim().toLowerCase();
  const value = written && !written.startsWith('#') ? `#${written}` : written;
  const chosen = COLOR.test(value) ? value : null;
  // The same colours the bubble of the site paints with.
  const paint = {
    '--vg-accent': chosen ?? 'var(--color-primary)',
    '--vg-on-accent': chosen ? textOn(chosen) : 'var(--color-surface)',
  } as React.CSSProperties;

  return (
    <ChannelForm
      channelId={channel.id}
      title="Color del chat"
      description="El color del botón y del chat en tu sitio."
      dirty={value !== saved}
      onClose={onClose}
      changes={() => {
        if (value && !chosen) {
          setShowError(true);
          return null;
        }
        return { accentColor: chosen };
      }}
    >
      {(errors) => (
        <>
          <div className="flex items-start gap-3">
            <div>
              <label htmlFor={`${id}-pick`} className="mb-1 block text-sm font-semibold text-text-main">
                Color
              </label>
              <input
                id={`${id}-pick`}
                type="color"
                value={chosen ?? platformColor() ?? ''}
                onChange={(e) => setTyped(e.target.value)}
                className="h-11 w-14 cursor-pointer rounded-lg border border-border-subtle bg-surface p-1"
              />
            </div>
            <div className="min-w-0 flex-1">
              <SetupField
                id={`${id}-hex`}
                label="Código del color"
                hint="Sin escribir ninguno se usa el de Vantegrate."
                error={
                  errors['/accentColor'] ??
                  (showError && value && !chosen ? 'El color se escribe como # y seis letras o números.' : undefined)
                }
              >
                {(aria) => (
                  <input
                    {...aria}
                    type="text"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={7}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    className={`${setupInput} tabular-nums`}
                  />
                )}
              </SetupField>
            </div>
          </div>
          <div
            data-testid="bubble-sample"
            style={paint}
            aria-label="Así se ve en tu sitio"
            role="img"
            className="flex items-center justify-end gap-3 rounded-lg border border-border-subtle bg-surface-alt p-4"
          >
            <span className="rounded-lg bg-[var(--vg-accent)] px-3 py-2 text-sm text-[var(--vg-on-accent)]">
              Hola, ¿en qué te ayudamos?
            </span>
            <span className="grid size-14 shrink-0 place-items-center rounded-full border border-[color-mix(in_srgb,var(--vg-accent)_55%,var(--color-text-main))] bg-[var(--vg-accent)] text-[var(--vg-on-accent)]">
              <MessageCircle aria-hidden="true" className="size-7" />
            </span>
          </div>
          <button type="button" className={`${setupBtn} max-sm:w-full`} onClick={() => setTyped('')} disabled={!typed}>
            Usar el de Vantegrate
          </button>
        </>
      )}
    </ChannelForm>
  );
}

/** What a web chat needs to work, read from what the server has. */
export function WebCheckModal({
  channel,
  sites,
  onRetry,
  onClose,
}: {
  channel: Channel;
  sites: string[];
  onRetry: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState(false);
  const arrived = Boolean(channel.figures.lastCustomerMessageAt);
  const steps = [
    {
      title: 'Hay un sitio autorizado',
      ok: sites.length > 0,
      detail: sites.length ? sites.map(readableSite).join(', ') : 'Agregalo en «Sitios autorizados».',
    },
    {
      title: 'Primer mensaje',
      ok: arrived,
      detail: arrived ? 'Ya hay conversaciones por este canal.' : 'Abrí tu sitio y escribí en el chat.',
    },
  ];
  return (
    <Modal
      open
      onClose={onClose}
      title="Probar conexión"
      description={`Revisamos «${channel.displayName}» paso a paso.`}
      size="sm"
      mobileSheet
      footer={
        <div className="flex justify-end">
          <button type="button" className={setupBtn} onClick={onClose}>
            Listo
          </button>
        </div>
      }
    >
      <div className="space-y-4 py-1">
        <SetupRows>
          {steps.map((step) => {
            const Icon = step.ok ? Check : Minus;
            return (
              <SetupRow
                key={step.title}
                lead={
                  <span
                    className={`grid size-8 place-items-center rounded-lg ${
                      step.ok ? 'bg-status-success-soft text-status-success' : 'bg-surface-alt text-text-muted'
                    }`}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    <span className="sr-only">{step.ok ? 'Listo' : 'Pendiente'}</span>
                  </span>
                }
                title={step.title}
                detail={step.detail}
              />
            );
          })}
        </SetupRows>
        <button
          type="button"
          className={`${setupBtn} max-sm:w-full`}
          onClick={() => {
            setChecked(false);
            void onRetry().then(() => setChecked(true));
          }}
        >
          Probar de nuevo
        </button>
        <div aria-live="polite">
          {checked ? <p className="text-sm font-medium text-text-muted">Recién revisado.</p> : null}
        </div>
      </div>
    </Modal>
  );
}
