import { redirect } from 'next/navigation';

export default function Home() {
  // Generic post-login landing (`/dashboard`) — exposes the apps
  // available to the user. The legacy `/chat/inbox` is still
  // 308-redirected to `/sellium/chat-console` by `src/middleware.ts`
  // for bookmark compat (Sellium layout then enforces Profile access).
  redirect('/dashboard');
}
