'use client';

/**
 * ComparatorPage — state types + reducer.
 *
 * Single useReducer keeps the runs/judges/candidates/bank array coherent
 * across the many async fan-outs (Promise.allSettled over candidate
 * models, sequential polling for late-arriving tokens, etc.). Splitting
 * types out into this file keeps the page component focused on UI.
 *
 * The reducer is intentionally minimal: it only handles synchronous state
 * transitions that are safe to model as "current state → next state".
 * Async work (fetching models, fan-out queries, polling usage) is performed
 * by the page component using setState-equivalent dispatches.
 *
 * No localStorage access here — that lives in the page so it stays inside
 * useEffect and SSR-safe. Initial comparator configuration is intentionally
 * blank; forks supply their own nav/seed configuration or persisted state.
 */

// ─── Per-run row ────────────────────────────────────────────────────────────

export type RunStatus = 'loading' | 'fulfilled' | 'rejected';

export interface RunResult {
  rowId: string;
  model: string;
  /** Display string: response text, "(sin respuesta)", "(pendiente)", or "⚠️ <err>". */
  response: string;
  /** Original response or null if the call failed before responding. */
  responseRaw: string | null;
  status: RunStatus;
  latencyMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
  toolCallCount: number;
  toolsCalled: string[];
  error: string | null;
}

export interface JudgeDetail {
  judgeId: string;
  judgeModel: string;
  line: string;
  reason: string | null;
}

export interface Run {
  id: string;
  question: string;
  /** Created on the client (matches upstream `runId` once persisted). */
  createdAt: string;
  /** Persisted runId from the upstream, or null if saveRun failed/skipped. */
  serverRunId: string | null;
  /** 'OK' | 'SKIP' | null — null until persistRun resolves. */
  serverSaveStatus: 'OK' | 'SKIP' | null;
  /** Upstream store detail (e.g. "run ya existía"). */
  serverSaveDetail: string | null;
  results: RunResult[];
  /** Mode chosen when the run was kicked off. */
  mode: 'manual' | 'bank';
  /** ConvKey shared across all candidates (and across bank questions). */
  convKey: string | null;
  /** Bank linkage: same bankRunId across all questions in a bank run. */
  bankRunId: string | null;
  /** 0-based index inside a bank. */
  qIndex: number;
  /** Currently picked row (human vote). */
  humanWinnerRowId: string | null;
  /** Server-side human vote (mirrored after POST /runs/:id/human). */
  humanWinnerModel: string | null;
  judging: boolean;
  judged: boolean;
  judgeError: string | null;
  judgeDetail: JudgeDetail[];
  consensus: string;
  scores: Array<number | null>;
}

// ─── Validation panel rows ───────────────────────────────────────────────────

export interface ValidationEntry {
  model: string;
  ok: boolean;
  detail: string;
  icon: string;
  cls: string;
}

// ─── Flow-level verdicts ────────────────────────────────────────────────────

export interface FlowVerdict {
  id: string;
  label: string;
  consensus: string;
  judgeDetail: JudgeDetail[];
}

// ─── Top-level state ────────────────────────────────────────────────────────

export interface ComparatorState {
  candidates: string[];   // ordered model ids (parallel to the rows in the UI)
  judges: string[];
  modelOptions: string[]; // from /models/candidates
  judgeOptions: string[]; // from /models/judges
  bank: string[];
  bankRunId: string | null; // currently running bank's id (sticky while running)
  runs: Run[];
  flowVerdicts: FlowVerdict[];
  flowJudging: boolean;
  flowError: string | null;
  validating: boolean;
  validation: ValidationEntry[];
  manualStatus: string;
  bankStatus: string;
}

export const initialState: ComparatorState = {
  candidates: [],
  judges: [],
  modelOptions: [],
  judgeOptions: [],
  bank: [],
  bankRunId: null,
  runs: [],
  flowVerdicts: [],
  flowJudging: false,
  flowError: null,
  validating: false,
  validation: [],
  manualStatus: '',
  bankStatus: '',
};

// ─── Action union ───────────────────────────────────────────────────────────

export type ComparatorAction =
  | { type: 'SET'; patch: Partial<ComparatorState> }
  | { type: 'SET_CANDIDATES'; candidates: string[] }
  | { type: 'ADD_CANDIDATE'; model: string }
  | { type: 'REMOVE_CANDIDATE'; index: number }
  | { type: 'SET_JUDGES'; judges: string[] }
  | { type: 'TOGGLE_JUDGE'; model: string }
  | { type: 'SET_BANK'; bank: string[] }
  | { type: 'ADD_RUN'; run: Run }
  | { type: 'PATCH_RUN'; runId: string; patch: Partial<Run> }
  | { type: 'PATCH_RESULT'; runId: string; rowId: string; patch: Partial<RunResult> }
  | { type: 'PATCH_VALIDATION'; validation: ValidationEntry[] }
  | { type: 'SET_VALIDATING'; validating: boolean }
  | { type: 'SET_FLOW'; verdicts: FlowVerdict[]; judging: boolean; error: string | null }
  | { type: 'SET_RUNS'; runs: Run[] }
  | { type: 'CLEAR_RUNS' };

export function comparatorReducer(state: ComparatorState, action: ComparatorAction): ComparatorState {
  switch (action.type) {
    case 'SET':
      return { ...state, ...action.patch };
    case 'SET_CANDIDATES':
      return { ...state, candidates: action.candidates };
    case 'ADD_CANDIDATE':
      return { ...state, candidates: [...state.candidates, action.model] };
    case 'REMOVE_CANDIDATE':
      return {
        ...state,
        candidates: state.candidates.filter((_, i) => i !== action.index),
      };
    case 'SET_JUDGES':
      return { ...state, judges: action.judges };
    case 'TOGGLE_JUDGE':
      return {
        ...state,
        judges: state.judges.includes(action.model)
          ? state.judges.filter((j) => j !== action.model)
          : [...state.judges, action.model],
      };
    case 'SET_BANK':
      return { ...state, bank: action.bank };
    case 'ADD_RUN':
      return { ...state, runs: [action.run, ...state.runs] };
    case 'PATCH_RUN': {
      const next = state.runs.map((r) => (r.id === action.runId ? { ...r, ...action.patch } : r));
      return { ...state, runs: next };
    }
    case 'PATCH_RESULT': {
      const next = state.runs.map((r) => {
        if (r.id !== action.runId) return r;
        return {
          ...r,
          results: r.results.map((res) =>
            res.rowId === action.rowId ? { ...res, ...action.patch } : res,
          ),
        };
      });
      return { ...state, runs: next };
    }
    case 'PATCH_VALIDATION':
      return { ...state, validation: action.validation };
    case 'SET_VALIDATING':
      return { ...state, validating: action.validating };
    case 'SET_FLOW':
      return {
        ...state,
        flowVerdicts: action.verdicts,
        flowJudging: action.judging,
        flowError: action.error,
      };
    case 'SET_RUNS':
      return { ...state, runs: action.runs };
    case 'CLEAR_RUNS':
      return { ...state, runs: [], flowVerdicts: [], flowError: null };
    default:
      return state;
  }
}

// ─── Helpers (pure) ─────────────────────────────────────────────────────────

let SEQ = 0;
export function uid(prefix: string): string {
  SEQ += 1;
  return `${prefix}${SEQ}_${Math.round(Math.random() * 1e6)}`;
}

/** Generate a UUID v4 without external deps (sufficient for convKey / runId). */
export function uuidv4(): string {
  // RFC4122-style v4. Not cryptographically strong; the upstream treats
  // these as opaque strings.
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  // Fallback for environments without crypto.randomUUID.
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function shortModel(m: string | null | undefined): string {
  if (!m) return '';
  const i = m.lastIndexOf('/');
  return i >= 0 ? m.slice(i + 1) : m;
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms == null) return '…';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTokens(
  prompt: number | null | undefined,
  completion: number | null | undefined,
): string {
  if (prompt == null && completion == null) return 'n/d';
  return `${prompt ?? '?'}/${completion ?? '?'}`;
}

export function formatCost(usd: number | null | undefined): string {
  if (usd == null) return 'n/d';
  return `$${Number(usd).toFixed(4)}`;
}

/**
 * `formatCostPerMillion` — normalize a per-request USD cost into a per-1M-tokens
 * figure (input + output combined). Standard "cost/1M" pricing unit used to
 * compare LLM providers apples-to-apples.
 *
 * Returns "n/d" when cost or tokens are missing/non-positive. The caller is
 * responsible for making the unit explicit in the surrounding UI ("/1M tok").
 */
export function formatCostPerMillion(
  costUsd: number | null | undefined,
  promptTokens: number | null | undefined,
  completionTokens: number | null | undefined,
): string {
  if (costUsd == null) return 'n/d';
  const p = promptTokens ?? 0;
  const c = completionTokens ?? 0;
  const total = p + c;
  if (total <= 0) return 'n/d';
  const per1M = (costUsd / total) * 1_000_000;
  return `$${per1M.toFixed(2)}`;
}

export function formatScore(score: number | null): string {
  if (score == null) return '—';
  return score.toFixed(1);
}