import type { VantiosThreadDto } from '@vantegrate/api-types';

export type StepStatus = 'running' | 'ok' | 'error' | 'stopped';

export interface ToolStep {
  callId: string;
  tool: string;
  label: string;
  status: StepStatus;
  durationMs?: number;
  summary?: string;
}

export type ConfirmState =
  | { kind: 'pending' }
  | { kind: 'working' }
  | { kind: 'confirmed'; at: string }
  | { kind: 'rejected' }
  /** 404 / 409: the action is gone, expired or already resolved; no buttons. */
  | { kind: 'gone'; message: string }
  /** Any other failure: the buttons stay so the person can try again. */
  | { kind: 'failed'; message: string };

export interface PendingConfirm {
  actionId: string;
  tool: string;
  title: string;
  summary: string;
  state: ConfirmState;
}

export interface RunFailure {
  code: string;
  message: string;
  retryable: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  steps: ToolStep[];
  streaming: boolean;
  stopped: boolean;
  error: RunFailure | null;
  confirm: PendingConfirm | null;
}

export type ThreadSummary = Pick<VantiosThreadDto, 'id' | 'title' | 'appSlug' | 'updatedAt'>;

/** The app and view the person is looking at (the chip over the composer). */
export interface ViewContext {
  app: string;
  tab: string;
  appLabel: string;
  tabLabel: string;
  icon: string | null;
  componentKey: string | null;
}
