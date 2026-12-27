import type { VantiosCardDto } from '@vantegrate/api-types';
import type { VantiosThreadDto, VantiosVisualReportDto } from '@vantegrate/api-types';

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
  /** A corrected card of the same load came after it: the server cancelled this one. */
  | { kind: 'replaced' }
  /** Any other failure: the buttons stay so the person can try again. */
  | { kind: 'failed'; message: string };

export interface PendingConfirm {
  actionId: string;
  tool: string;
  title: string;
  summary: string;
  /** The proposal in parts; `summary` says the same for proposals without them. */
  card?: VantiosCardDto;
  state: ConfirmState;
}

export interface RunFailure {
  code: string;
  message: string;
  retryable: boolean;
}

export type FeedbackReasonKey = 'not_understood' | 'wrong_data' | 'too_slow' | 'other';

/** The person's own 👍/👎 on an answer (S28). `reason` and `comment` only go with 👎. */
export interface ChatFeedback {
  rating: 'up' | 'down';
  reason: FeedbackReasonKey | null;
  comment: string | null;
}

/** A file that went with a user message. */
export interface ChatAttachment {
  id: string;
  name: string;
  sizeBytes: number;
}

/** The mark of a message that was a voice note: how long it lasted. The text is its transcript. */
export interface ChatVoice {
  seconds: number;
}

export interface ChatMessage {
  id: string;
  /** The id the server gave the answer (what the 👍/👎 endpoint takes); unknown until it arrives. */
  serverId?: string;
  feedback?: ChatFeedback | null;
  role: 'user' | 'assistant';
  content: string;
  /** The files the person attached to this message (user messages). */
  attachments?: ChatAttachment[];
  /** Seconds of the voice note this user message was transcribed from (`content` is the transcript). */
  voiceSeconds?: number;
  steps: ToolStep[];
  streaming: boolean;
  stopped: boolean;
  error: RunFailure | null;
  confirm: PendingConfirm | null;
  /** Declarative visual statistics reports generated during this turn. */
  visualReports?: VantiosVisualReportDto[];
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
