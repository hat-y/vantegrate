import React from 'react';
import { Globe, MessageCircle, MessagesSquare } from 'lucide-react';

/** The mark of a kind of channel. */
export function ChannelGlyph({ channel, className }: { channel: string; className: string }) {
  if (channel === 'Whatsapp') return <MessageCircle className={className} />;
  if (channel === 'Web') return <Globe className={className} />;
  return <MessagesSquare className={className} />;
}

export function ChannelIcon({ channel }: { channel: string }) {
  return (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
      <ChannelGlyph channel={channel} className="size-4" />
    </span>
  );
}
