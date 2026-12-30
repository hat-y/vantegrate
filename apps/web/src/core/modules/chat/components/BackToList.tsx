'use client';

/** The way back from a thread to its list, with the view and the search the person had. */

import Link from 'next/link';
import type { ComponentProps } from 'react';
import { useSearchParams } from 'next/navigation';
import { withListContext } from './chatConsoleModel';

export function useListHref(basePath: string): string {
  const params = useSearchParams();
  return withListContext(basePath, params.get('view'), params.get('q'));
}

export default function BackToList({
  basePath,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href'> & { basePath: string }) {
  return <Link {...props} href={useListHref(basePath)} scroll={false} />;
}
