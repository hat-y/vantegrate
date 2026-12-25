/**
 * One entry of the thread, as in artboard 04: a meta line above a compact
 * bubble ("Name · Rol · HH:mm"); client left on a white bubble, bot right on a
 * light-primary bubble (robot icon), human right on the navy bubble; system
 * lines are centered between rules. Colors come from the token utilities only.
 */

import { Bot } from 'lucide-react';
import type { Message } from '@/core/modules/chat/lib/chatClient';
import { formatMessageClock } from '@/core/modules/chat/lib/chatInterventionWindow';
import { MESSAGE_ROLE_LABEL, messageRole } from './chatConsoleModel';
import { isEmailChannel, splitEmailText } from '@/core/modules/chat/lib/emailMessage';
import MarkdownText from './MarkdownText';

const BUBBLE: Record<'client' | 'bot' | 'human', string> = {
  client: 'bg-surface text-text-main border border-border-subtle rounded-bl',
  bot: 'bg-primary-soft text-text-main border border-primary rounded-br',
  human: 'bg-text-main text-surface rounded-br',
};

export default function ChatMessageItem({
  message: m,
  channel,
  phone = false,
  continues = false,
}: {
  message: Message;
  channel?: string | null;
  /** Roomier, with 16 px text. */
  phone?: boolean;
  /** Same author as the one before: no author line again. */
  continues?: boolean;
}) {
  const role = messageRole(m);
  const clock = formatMessageClock(m.sentDate);

  if (role === 'system') {
    return (
      <div
        data-message-role="system"
        className={`flex max-w-[90%] items-center gap-2 self-center text-center text-xs leading-4 text-text-muted before:h-px before:w-6 before:bg-border-strong after:h-px after:w-6 after:bg-border-strong ${
          phone ? 'mt-3' : ''
        }`}
      >
        <span>{m.text}</span>
        <time className="tabular-nums" suppressHydrationWarning>
          {clock}
        </time>
      </div>
    );
  }

  const end = role !== 'client';
  const label = MESSAGE_ROLE_LABEL[role];
  const name = role === 'bot' ? null : m.displayName?.trim() || (role === 'human' ? 'Persona' : 'Cliente');
  // The role is said after a name, on the computer only, and never twice.
  const said = !name ? label : phone || name === label ? null : label;
  const strong = phone ? 'font-medium' : 'font-semibold text-text-main';

  return (
    <div
      data-message-role={role}
      data-side={end ? 'end' : 'start'}
      className={`flex flex-col gap-0.5 ${phone ? `max-w-[80%] ${continues ? 'mt-1' : 'mt-3'}` : 'max-w-[72%]'} ${
        end ? 'items-end self-end' : 'items-start self-start'
      }`}
    >
      {continues ? null : (
      <div
        data-testid="message-meta"
        className="flex max-w-full items-center gap-2 px-1 text-xs leading-4 text-text-muted tabular-nums"
      >
        {role === 'bot' ? <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
        {name ? <span className={`${strong} ${phone ? 'min-w-0 truncate' : ''}`}>{name}</span> : null}
        {name && said ? <span aria-hidden>·</span> : null}
        {said ? <span className={name ? '' : strong}>{said}</span> : null}
        <span aria-hidden>·</span>
        <time suppressHydrationWarning>{clock}</time>
      </div>
      )}
      <div
        className={`rounded-xl [overflow-wrap:anywhere] ${
          phone ? 'max-w-full px-3 py-2 text-base leading-6' : 'px-2.5 py-1.5 text-sm leading-5'
        } ${BUBBLE[role]}`}
      >
        {isEmailChannel(channel) && role === 'client' ? (
          <EmailText text={m.text} />
        ) : (
          <MarkdownText text={m.text} isOutbound={role === 'human'} />
        )}
      </div>
    </div>
  );
}

/** A mail is plain text: the subject heads it and the body keeps its line breaks, no markdown. */
function EmailText({ text }: { text: string }) {
  const { subject, body } = splitEmailText(text);
  return (
    <>
      <h3 className="font-semibold text-text-main [overflow-wrap:anywhere]">{subject}</h3>
      {body ? (
        <p data-testid="email-body" className="mt-1 whitespace-pre-wrap text-text-main">
          {body}
        </p>
      ) : null}
    </>
  );
}
