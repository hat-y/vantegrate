'use client';

import React from 'react';
import type { ChatFolderAdminDto as ChatFolder } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import { SetupSection } from '../ui';

/** Chats of each folder (open and closed) and the ones in none. */
export function FolderChatsBox({ folders, unfiledCount }: { folders: ChatFolder[]; unfiledCount: number }) {
  const rows = [
    ...[...folders]
      .filter((f) => !f.archivedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((f) => ({ key: f.id, label: f.label, value: f.conversationCount ?? 0 })),
    { key: 'unfiled', label: 'Sin carpeta', value: unfiledCount },
  ];
  return (
    <SetupSection id="chats-por-carpeta" title="Chats por carpeta">
      <BarList label="Chats en cada carpeta" layout="above" bars={rows.map((r) => ({ ...r, amount: String(r.value) }))} />
    </SetupSection>
  );
}
