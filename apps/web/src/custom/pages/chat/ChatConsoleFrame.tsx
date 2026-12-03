'use client';

/**
 * Responsive master-detail frame for Chat Console.
 * Mobile: list XOR thread. Desktop: both.
 */

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';

function hasOpenThread(pathname: string | null): boolean {
  if (!pathname) return false;
  return /\/sellium\/chat-console\/[^/]+/.test(pathname);
}

export default function ChatConsoleFrame({
  sidebar,
  children,
}: {
  sidebar: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const threadOpen = hasOpenThread(pathname);

  return (
    <div
      data-accent="sellium"
      className="flex gap-0 md:gap-6 h-[calc(100vh-200px)] min-h-[500px] w-full overflow-hidden"
    >
      <div
        className={
          threadOpen
            ? 'hidden md:flex md:w-[380px] md:shrink-0'
            : 'flex w-full min-w-0 md:w-[380px] md:shrink-0'
        }
      >
        {sidebar}
      </div>
      <div
        className={
          threadOpen
            ? 'flex flex-1 min-w-0'
            : 'hidden md:flex md:flex-1 md:min-w-0'
        }
      >
        {children}
      </div>
    </div>
  );
}
