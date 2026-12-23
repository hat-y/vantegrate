'use client';

// ---------------------------------------------------------------------------
// RecordChange — how a piece of a record page writes to its record and shows the
// answer without loading the page again.
// ---------------------------------------------------------------------------

import { createContext, useContext } from 'react';
import type { RecordEnvelope } from '@/core/types/customObjects';

export interface RecordChange {
  /** Shows the record the server answered with. */
  apply: (record: RecordEnvelope) => void;
  /** Runs the writes of this record one after another; a task must not reject. */
  enqueue: (task: () => Promise<void>) => void;
  /** Some write is still on its way. */
  saving: boolean;
}

export const RecordChangeContext = createContext<RecordChange | null>(null);

/** `null` outside a record page. */
export function useRecordChange(): RecordChange | null {
  return useContext(RecordChangeContext);
}
