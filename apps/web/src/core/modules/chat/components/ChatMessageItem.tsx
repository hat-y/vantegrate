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
}: {
  message: Message;
  channel?: string | null;
}) {
  const role = messageRole(m);
  const clock = formatMessageClock(m.sentDate);

  if (role === 'system') {
    return (
      <div
        data-message-role="system"
        className="flex max-w-[90%] items-center gap-2 self-center text-center text-xs leading-4 text-text-muted before:h-px before:w-6 before:bg-border-strong after:h-px after:w-6 after:bg-border-strong"
      >
        <span>{m.text}</span>
        <time className="tabular-nums" suppressHydrationWarning>
          {clock}
        </time>
      </div>
    );
  }

  const end = role !== 'client';
  const name = role === 'bot' ? null : m.displayName?.trim() || (role === 'human' ? 'Persona' : 'Cliente');

  return (
    <div
      data-message-role={role}
      data-side={end ? 'end' : 'start'}
      className={`flex max-w-[72%] flex-col gap-0.5 ${
        end ? 'items-end self-end' : 'items-start self-start'
      }`}
    >
      <div
        data-testid="message-meta"
        className="flex items-center gap-2 px-1 text-xs leading-4 text-text-muted tabular-nums"
      >
        {role === 'bot' ? <Bot className="h-3.5 w-3.5" aria-hidden /> : null}
        {name ? <span className="font-semibold text-text-main">{name}</span> : null}
        {name ? <span aria-hidden>·</span> : null}
        <span className={name ? '' : 'font-semibold text-text-main'}>
          {MESSAGE_ROLE_LABEL[role]}
        </span>
        <span aria-hidden>·</span>
        <time suppressHydrationWarning>{clock}</time>
      </div>
      <div
        className={`rounded-xl px-2.5 py-1.5 text-sm leading-5 [overflow-wrap:anywhere] ${BUBBLE[role]}`}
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
