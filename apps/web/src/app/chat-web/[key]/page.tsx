/**
 * The chat a company shows on its own sites (S32), inside the frame `public/chat-web.js` adds.
 * Public: it reads no cookie and holds no user data. A key that opens nothing gives an empty
 * page that never says it is ready, so the visitor sees nothing.
 */
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { WebChatChannelDto } from '@vantegrate/api-types';
import { ChatWidget } from '@/core/modules/web-chat/ChatWidget';
import { CHAT_CHANNEL_HEADER } from '@/core/security/chatWeb';
import '../chat-web.css';

export const metadata: Metadata = { title: 'Chat', robots: { index: false, follow: false } };

export default async function ChatWebPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  // Read by the middleware for this same request (it also built `frame-ancestors` from it).
  const handed = (await headers()).get(CHAT_CHANNEL_HEADER);
  const channel = handed ? (JSON.parse(decodeURIComponent(handed)) as WebChatChannelDto) : null;
  if (!channel?.open) return null;
  return (
    <ChatWidget
      channelKey={key}
      company={channel.brand.name}
      logoUrl={
        channel.brand.hasLogo && channel.brand.logoVersion
          ? `/api/auth/brand/logo?v=${encodeURIComponent(channel.brand.logoVersion)}`
          : null
      }
      accentColor={channel.accentColor ?? null}
      sites={channel.sites}
    />
  );
}
