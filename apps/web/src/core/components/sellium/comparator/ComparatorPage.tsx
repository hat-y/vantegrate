'use client';

/**
 * ComparatorPage — A/B Benchmark · Marco de comparación de modelos.
 *
 * Part of the `redesign-comparator` change. Layout follows the
 * mockup `ab-comparator.html`: a 3+9 column grid with a "Technical
 * Specs" sidebar on the left and an analysis workspace on the
 * right. Visible copy is Spanish; acronyms (TTFT, API, LLM,
 * 1M Tokens) and brand names (OpenRouter) remain untranslated by
 * industry convention.
 *
 * The "Análisis de Resultados" panel follows the `analisis.html`
 * mockup: a 2-column layout with a `BanksList` on the left and a
 * `BankDetail` on the right, where each "bank" is a batch of
 * one or more runs grouped by `bankRunId` (or each manual run as
 * its own bank). The legacy right-side history drawer was
 * removed — the left list now plays that role.
 */

import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  comparatorReducer,
  formatCostPerMillion,
  formatLatency,
  formatScore,
  initialState,
  shortModel,
  uid,
  uuidv4,
  type ComparatorState,
  type Run,
  type RunResult,
  type ValidationEntry,
} from './state';
import { comparatorApi } from './api';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';

const LS_KEY = 'sellium:comparator:v1';
const MAX_CANDIDATES = 6;

interface PersistedState {
  candidates: string[];
  judges: string[];
  bank: string[];
}

function loadPersisted(): Partial<ComparatorState> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    return {
      candidates: Array.isArray(parsed.candidates) ? parsed.candidates.filter((s) => typeof s === 'string') : undefined,
      judges: Array.isArray(parsed.judges) ? parsed.judges.filter((s) => typeof s === 'string') : undefined,
      bank: Array.isArray(parsed.bank) ? parsed.bank.filter((s) => typeof s === 'string') : undefined,
    };
  } catch {
    return null;
  }
}

function savePersisted(state: ComparatorState) {
  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedState = {
      candidates: state.candidates,
      judges: state.judges,
      bank: state.bank,
    };
    window.localStorage.setItem(LS_KEY, JSON.stringify(payload));
  } catch {
    // localStorage may be full or disabled — best effort.
  }
}

/**
 * `groupRunsIntoBanks` — collapse the flat `state.runs` array into a
 * list of "banks" where each bank is one of:
 *   - a real bank batch: `runs` that share the same non-null
 *     `bankRunId`; ordered by `qIndex`, and
 *   - a manual run: its own single-run bank with a synthetic
 *     key derived from its `id`.
 */
function groupRunsIntoBanks(runs: Run[]): BankSummary[] {
  const map = new Map<string, Run[]>();
  for (const r of runs) {
    const key = r.bankRunId ? `bank:${r.bankRunId}` : `manual:${r.id}`;
    const list = map.get(key);
    if (list) list.push(r);
    else map.set(key, [r]);
  }
  const out: BankSummary[] = [];
  let i = 0;
  for (const [key, list] of map.entries()) {
    i += 1;
    list.sort((a, b) => a.qIndex - b.qIndex);
    const isBank = list.length > 1 || list[0].bankRunId !== null;
    const totalTimeMs = list.reduce((acc, r) => {
      const max = r.results.reduce(
        (m, res) => (res.latencyMs != null ? Math.max(m, res.latencyMs) : m),
        0,
      );
      return acc + max;
    }, 0);
    let best: { row: RunResult; score: number } | null = null;
    for (const run of list) {
      for (const res of run.results) {
        if (res.status !== 'fulfilled') continue;
        const sc = (run.scores ?? [])[run.results.indexOf(res)];
        if (sc == null) continue;
        if (best === null || sc > best.score) best = { row: res, score: sc };
      }
    }
    out.push({
      key,
      index: i,
      isBank,
      runs: list,
      totalTimeMs,
      firstQuestion: list[0].question,
      bestRowId: best ? best.row.rowId : null,
      bestModel: best ? best.row.model : null,
      bestScore: best ? best.score : null,
      hasRunning: list.some((r) =>
        r.results.some((res) => res.status === 'loading'),
      ),
    });
  }
  // Newest first (last appended = newest on the wire).
  return out.reverse();
}

interface BankSummary {
  key: string;
  index: number;
  isBank: boolean;
  runs: Run[];
  totalTimeMs: number;
  firstQuestion: string;
  bestRowId: string | null;
  bestModel: string | null;
  bestScore: number | null;
  hasRunning: boolean;
}

export default function ComparatorPage() {
  const [state, dispatch] = useReducer(comparatorReducer, initialState);
  const [tab, setTab] = useState<'manual' | 'banco'>('manual');
  const [msgManual, setMsgManual] = useState(
    'Quiero precio de Todo Glaciares para 2 adultos el 15 de enero.',
  );
  const [newQ, setNewQ] = useState('');
  const [selectedBankKey, setSelectedBankKey] = useState<string | null>(null);

  // ── Mount: load model catalog + persisted UI state ─────────────────────
  useEffect(() => {
    const persisted = loadPersisted();
    if (persisted) dispatch({ type: 'SET', patch: persisted });
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [cand, jud] = await Promise.all([
        comparatorApi.listCandidates().catch((err: unknown) => {
          console.error('[comparator] listCandidates failed:', err);
          return { models: [] as string[] };
        }),
        comparatorApi.listJudges().catch((err: unknown) => {
          console.error('[comparator] listJudges failed:', err);
          return { models: [] as string[] };
        }),
      ]);
      if (cancelled) return;
      dispatch({
        type: 'SET',
        patch: { modelOptions: cand.models, judgeOptions: jud.models },
      });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── Persist UI state on change ─────────────────────────────────────────
  useEffect(() => {
    savePersisted(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.candidates, state.judges, state.bank, state.runs]);

  // ── Add/Remove judge (backend-backed via setModelRole) ─────────────────
  // `pendingJudgeActions` tracks per-model inflight PATCH calls so the
  // buttons in both dropdowns can disable themselves while the request
  // is in flight. `judgeActionError` is the most recent failure message
  // (cleared on the next successful action). These coexist with the
  // local `judges` toggle reducer action (SET_JUDGES) used by the
  // legacy local add of inactive judges in `JudgesShortlist`.
  const [pendingJudgeActions, setPendingJudgeActions] = useState<Set<string>>(
    () => new Set(),
  );
  const [judgeActionError, setJudgeActionError] = useState<string | null>(null);

  const isJudgeActionPending = useCallback(
    (modelId: string) => pendingJudgeActions.has(modelId),
    [pendingJudgeActions],
  );

  const withJudgePending = useCallback(
    <T,>(modelId: string, fn: () => Promise<T>): Promise<T | undefined> => {
      // Synchronous re-entrancy guard. Without it, two buttons that
      // target the same modelId would both pass the `prev.has(modelId)`
      // check above because setState callbacks batch — and both would
      // call fn(), producing two PATCH requests.
      if (pendingJudgeActions.has(modelId)) {
        return Promise.resolve(undefined as T | undefined);
      }
      setPendingJudgeActions((prev) => {
        if (prev.has(modelId)) return prev;
        const next = new Set(prev);
        next.add(modelId);
        return next;
      });
      return fn().finally(() => {
        setPendingJudgeActions((prev) => {
          if (!prev.has(modelId)) return prev;
          const next = new Set(prev);
          next.delete(modelId);
          return next;
        });
      });
    },
    [pendingJudgeActions],
  );

  /**
   * Re-fetch the candidate and judge catalogs from the backend and replace
   * the UI's options arrays. Either failure is logged but does NOT throw;
   * the optimistic local mutations made by handle{Add,Remove}ToJudges stay
   * in place. This is the same pattern used by the existing mount-time
   * effect (just extracted for reuse).
   */
  async function refreshModelCatalog(): Promise<void> {
    // Use Promise.allSettled so a single failed GET doesn't wipe the
    // dropdown we just refreshed from the other. We dispatch only the
    // arrays we actually got back; if both fail, the existing options
    // stay put (preserves the user's view until the next reload).
    const [candResult, judResult] = await Promise.allSettled([
      comparatorApi.listCandidates(),
      comparatorApi.listJudges(),
    ]);
    const patch: Partial<ComparatorState> = {};
    if (candResult.status === 'fulfilled') {
      patch.modelOptions = candResult.value.models;
    } else {
      console.error('[comparator] listCandidates failed:', candResult.reason);
    }
    if (judResult.status === 'fulfilled') {
      patch.judgeOptions = judResult.value.models;
    } else {
      console.error('[comparator] listJudges failed:', judResult.reason);
    }
    if (Object.keys(patch).length > 0) {
      dispatch({ type: 'SET', patch });
    }
  }

  const handleAddToJudges = useCallback(
    async (modelId: string): Promise<void> => {
      if (state.judges.includes(modelId)) return; // idempotent
      // Single-judge UX (current product decision): picking a new judge
      // replaces whichever was selected before. To swap, the previous
      // model is demoted back to 'candidate' so the catalog stays
      // consistent — otherwise the old judge's role would stay 'judge'
      // on the backend even though the UI shows a different one.
      if (state.judges.length >= 1 && state.judges[0] !== modelId) {
        const prev = state.judges[0];
        try {
          await comparatorApi.setModelRole(prev, 'candidate');
        } catch {
          // best-effort; the user-visible failure (if any) is handled
          // below by the click on the new judge.
        }
      }
      return withJudgePending(modelId, async () => {
        try {
          // 'judge' (not 'both'): picker sources from judgeOptions +
          // freeform input. Promoting to 'judge' is the intent. Freeform
          // path relies on the backend UPSERT (INSERT ... ON CONFLICT DO
          // UPDATE) creating the row with placeholder prices 0/0 if the id
          // isn't in the catalog yet.
          await comparatorApi.setModelRole(modelId, 'judge');
          dispatch({
            type: 'SET_JUDGES',
            judges: [modelId],
          });
          setJudgeActionError(null);
          await refreshModelCatalog();
          return;
        } catch {
          setJudgeActionError('No se pudo agregar a jueces.');
          return undefined;
        }
      });
    },
    [state.judges, withJudgePending],
  );

  const handleRemoveFromJudges = useCallback(
    async (modelId: string): Promise<void> => {
      if (!state.judges.includes(modelId)) return;
      dispatch({
        type: 'SET_JUDGES',
        judges: state.judges.filter((j) => j !== modelId),
      });
      setJudgeActionError(null);
    },
    [state.judges],
  );

  // ── Validate ──────────────────────────────────────────────────────────
  const handleValidate = useCallback(async () => {
    const ids = Array.from(
      new Set([
        ...state.candidates.filter(Boolean),
        ...state.judges.filter(Boolean),
      ]),
    );
    if (!ids.length || state.validating) return;
    dispatch({ type: 'SET_VALIDATING', validating: true });
    try {
      const sts = await comparatorApi.validateModels(ids);
      const entries: ValidationEntry[] = [
        ...sts.accepted.map((modelId: string) => ({
          model: modelId,
          ok: true,
          detail: '',
          icon: '✅',
          cls: 'text-primary font-mono text-xs',
        })),
        ...sts.rejected.map((r) => ({
          model: r.modelId,
          ok: false,
          detail: r.errorMessage,
          icon: '❌',
          cls: 'text-red-500 font-mono text-xs',
        })),
      ];
      dispatch({ type: 'PATCH_VALIDATION', validation: entries });
    } catch (err: unknown) {
      const m = 'Error validando los datos del comparador. Por favor, revisa la información ingresada e intenta nuevamente.';
      dispatch({
        type: 'PATCH_VALIDATION',
        validation: [
          { model: '(error)', ok: false, detail: m, icon: '❌', cls: 'text-red-500 font-mono text-xs' },
        ],
      });
    } finally {
      dispatch({ type: 'SET_VALIDATING', validating: false });
    }
  }, [state.candidates, state.judges, state.validating]);

  // ── Run helpers ────────────────────────────────────────────────────────
  const toResult = useCallback((settled: PromiseSettledResult<unknown>, model: string): Omit<RunResult, 'rowId'> => {
    if (settled.status === 'rejected') {
      const e = settled.reason;
      const m = e instanceof Error ? e.message : typeof e === 'string' ? e : 'Error';
      return {
        model,
        response: `⚠️ ${m}`,
        responseRaw: null,
        status: 'rejected',
        latencyMs: null,
        promptTokens: null,
        completionTokens: null,
        costUsd: null,
                toolCallCount: 0,
        toolsCalled: [],
        error: m,
      };
    }
    const r = settled.value as {
      response?: string;
      latencyMs?: number | null;
      promptTokens?: number | null;
      completionTokens?: number | null;
      costUsd?: number | null;
      executionId?: string | null;
      toolCallCount?: number;
      toolsCalled?: string[];
    };
    return {
      model,
      response: r.response ?? '(sin respuesta)',
      responseRaw: r.response ?? null,
      status: 'fulfilled',
      latencyMs: r.latencyMs ?? null,
      promptTokens: r.promptTokens ?? null,
      completionTokens: r.completionTokens ?? null,
      costUsd: r.costUsd ?? null,
      toolCallCount: r.toolCallCount ?? 0,
      toolsCalled: r.toolsCalled ?? [],
      error: null,
    };
  }, []);

  const persistRun = useCallback(async (runId: string) => {
    const run = state.runs.find((r) => r.id === runId);
    if (!run) return;
    try {
      const payload = {
        runId: run.id,
        runTs: run.createdAt,
        mode: run.mode,
        question: run.question,
        convKey: run.convKey,
        bankRunId: run.bankRunId,
        qIndex: run.qIndex,
        judgeModels: state.judges.join(','),
        results: run.results.map((r) => ({
          resultId: r.rowId,
          model: r.model,
          response: r.error ? `ERROR: ${r.error}` : r.responseRaw,
          latencyMs: r.latencyMs == null ? null : Math.round(r.latencyMs),
          promptTokens: r.promptTokens,
          completionTokens: r.completionTokens,
          costUsd: r.costUsd,
          toolCallCount: r.toolCallCount,
          toolsCalled: r.toolsCalled,
                    isError: !!r.error,
        })),
      };
      const st = await comparatorApi.saveRun(payload);
      dispatch({
        type: 'PATCH_RUN',
        runId,
        patch: {
          serverRunId: st.runId,
          serverSaveStatus: st.status,
          serverSaveDetail: st.detail ?? null,
        },
      });
    } catch {
      dispatch({
        type: 'PATCH_RUN',
        runId,
        patch: { serverSaveStatus: 'SKIP', serverSaveDetail: 'save failed' },
      });
    }
  }, [state.runs, state.judges]);

  const runOnce = useCallback(
    async (msg: string, convKeyShared: string, qIndex: number, bankRunId: string | null) => {
      const runId = uuidv4();
      const models = state.candidates.filter(Boolean);
      const loadingResults: RunResult[] = models.map((m) => ({
        rowId: uid('r'),
        model: m,
        response: 'Consultando…',
        responseRaw: null,
        status: 'loading',
        latencyMs: null,
        promptTokens: null,
        completionTokens: null,
        costUsd: null,
        toolCallCount: 0,
        toolsCalled: [],
        error: null,
      }));
      const newRun: Run = {
        id: runId,
        question: msg,
        createdAt: new Date().toISOString(),
        serverRunId: null,
        serverSaveStatus: null,
        serverSaveDetail: null,
        results: loadingResults,
        mode: bankRunId ? 'bank' : 'manual',
        convKey: convKeyShared,
        bankRunId,
        qIndex,
        humanWinnerRowId: null,
        humanWinnerModel: null,
        judging: false,
        judged: false,
        judgeError: null,
        judgeDetail: [],
        consensus: '',
        scores: [],
      };
      dispatch({ type: 'ADD_RUN', run: newRun });

      for (let i = 0; i < models.length; i += 1) {
        const model = models[i];
        const rowId = loadingResults[i].rowId;
        const convKey = `${convKeyShared}_${i}`;
        let settled: PromiseSettledResult<unknown>;
        try {
          const r = await comparatorApi.askAgent({
            sessionId: convKey,
            model,
            chatInput: msg,
          });
          settled = { status: 'fulfilled', value: r };
        } catch (err: unknown) {
          settled = { status: 'rejected', reason: err };
        }
        const result = toResult(settled, model);
        dispatch({ type: 'PATCH_RESULT', runId, rowId, patch: result });
      }
      await persistRun(runId);
    },
    [state.candidates, toResult, persistRun],
  );

  const handleRunManual = useCallback(async () => {
    const msg = msgManual.trim();
    if (!msg || !state.candidates.length) return;
    dispatch({ type: 'SET', patch: { manualStatus: 'ejecutando…' } });
    const convKey = uuidv4();
    await runOnce(msg, convKey, 0, null);
    dispatch({ type: 'SET', patch: { manualStatus: '✓ listo' } });
  }, [msgManual, state.candidates.length, runOnce]);

  const handleRunBank = useCallback(async () => {
    if (!state.bank.length || !state.candidates.length) return;
    const bankRunId = `bank-${uuidv4()}`;
    // Track failed questions so the bankStatus message reflects reality
    // even when the backend is flaky.
    let failed = 0;
    dispatch({ type: 'SET', patch: { bankRunId, bankStatus: `ejecutando 1 de ${state.bank.length}…` } });
    // Wrap each call so a single failure does NOT abort the whole bank.
    for (let i = 0; i < state.bank.length; i += 1) {
      dispatch({ type: 'SET', patch: { bankStatus: `ejecutando ${i + 1} de ${state.bank.length}…` } });
      try {
        await runOnce(state.bank[i], uuidv4(), i, bankRunId);
      } catch (err) {
        failed += 1;
        console.error(`[comparator] bank q${i} failed:`, err);
      }
    }
    const ok = state.bank.length - failed;
    const summary = failed > 0
      ? `⚠ banco parcial · ${ok}/${state.bank.length} ok · ${failed} con error`
      : `✓ banco completo · ${state.bank.length} preguntas`;
    dispatch({ type: 'SET', patch: { bankStatus: summary } });
  }, [state.bank, state.candidates.length, runOnce]);

  // ── Judge ──────────────────────────────────────────────────────────────
  const handleJudgeRun = useCallback(
    async (runId: string) => {
      const run = state.runs.find((r) => r.id === runId);
      if (!run || run.judging || run.judged) return;
      if (!state.judges.length) {
        dispatch({ type: 'PATCH_RUN', runId, patch: { judgeError: 'Elegí al menos un juez.' } });
        return;
      }
      const validCount = run.results.filter((r) => !r.error).length;
      if (validCount < 2) {
        dispatch({
          type: 'PATCH_RUN',
          runId,
          patch: { judgeError: 'Necesito al menos 2 respuestas válidas.' },
        });
        return;
      }
      dispatch({ type: 'PATCH_RUN', runId, patch: { judging: true, judgeError: null } });
      const models = run.results.map((r) => r.model);
      const responses = run.results.map((r) => (r.error ? '(sin respuesta)' : (r.responseRaw ?? r.response)));
      const judgeRuns: Array<{ judgeModel: string; scores: Array<number | null>; winnerIndex: number | null; reason: string | null }> = [];
      try {
        for (const jm of state.judges) {
          const jr = await comparatorApi.judgeMulti({ question: run.question, models, responses, judgeModel: jm });
          judgeRuns.push({ judgeModel: jm, scores: jr.scores, winnerIndex: jr.winnerIndex, reason: jr.reason });
        }
      } catch (err: unknown) {
        const m = 'Ha ocurrido un error inesperado al procesar la evaluación. Por favor, intenta de nuevo.';
        dispatch({ type: 'PATCH_RUN', runId, patch: { judging: false, judgeError: m } });
        return;
      }
      const n = models.length;
      const sums = new Array<number>(n).fill(0);
      const counts = new Array<number>(n).fill(0);
      judgeRuns.forEach((jr) => {
        jr.scores.forEach((sc, i) => {
          if (sc != null && i < n) {
            sums[i] += Number(sc);
            counts[i] += 1;
          }
        });
      });
      const avgs = sums.map((s, i) => (counts[i] ? s / counts[i] : null));
      let bestI = -1;
      let bestV = -Infinity;
      avgs.forEach((a, i) => {
        if (a != null && a > bestV) {
          bestV = a;
          bestI = i;
        }
      });
      const scores = avgs.map((a) => (a == null ? null : Number(a.toFixed(2))));
      const judgeDetail = judgeRuns.map((jr) => ({
        judgeId: uid('jd'),
        judgeModel: jr.judgeModel,
        line: `${shortModel(jr.judgeModel)}: ${models
          .map((mm, i) => `${shortModel(mm)} ${jr.scores[i] == null ? '?' : jr.scores[i]}`)
          .join(' · ')}`,
        reason: jr.reason,
      }));
      const consensus =
        bestI >= 0
          ? `Consenso: gana ${shortModel(models[bestI])} (${avgs[bestI]!.toFixed(1)}/10) · ${state.judges.length} juez(ces)`
          : 'Sin consenso';
      dispatch({
        type: 'PATCH_RUN',
        runId,
        patch: {
          judging: false,
          judged: true,
          judgeDetail,
          consensus,
          scores,
        },
      });
      const serverRunId = run.serverRunId ?? run.id;
      try {
        await comparatorApi.saveJudge(serverRunId, {
          judges: judgeRuns.map((jr, idx) => ({
            judgeId: `jd-${serverRunId}-${idx}`,
            judgeModel: jr.judgeModel,
            winnerModel: jr.winnerIndex != null ? models[jr.winnerIndex] : null,
            reason: jr.reason,
            scores: models.map((m, i) => ({ i: i + 1, score: jr.scores[i] })),
          })),
        });
      } catch {
        /* persistence is best-effort */
      }
    },
    [state.runs, state.judges],
  );

  const handleEvaluateFlows = useCallback(async () => {
    if (state.flowJudging || !state.runs.length) return;
    if (!state.judges.length) {
      dispatch({ type: 'SET_FLOW', verdicts: [], judging: false, error: 'Elegí al menos un juez.' });
      return;
    }
    dispatch({ type: 'SET_FLOW', verdicts: [], judging: true, error: null });
    const groups: Record<string, Run[]> = {};
    const order: string[] = [];
    state.runs.forEach((r) => {
      const key = r.bankRunId || r.id;
      if (!groups[key]) {
        groups[key] = [];
        order.push(key);
      }
      groups[key].push(r);
    });
    const verdicts = [];
    try {
      for (const key of order) {
        const runsG = groups[key].slice().sort((a, b) => a.qIndex - b.qIndex);
        const models = runsG[0].results.map((res) => res.model);
        const transcripts = models.map((m) => {
          let t = '';
          runsG.forEach((r) => {
            const res = r.results.find((x) => x.model === m);
            const ans = res ? (res.error ? '(error)' : (res.responseRaw ?? res.response)) : '(sin respuesta)';
            t += `Cliente: ${r.question}\nAsistente: ${ans}\n\n`;
          });
          return t;
        });
        const judgeRuns: Array<{ judgeModel: string; scores: Array<number | null>; reason: string | null }> = [];
        for (const jm of state.judges) {
          const jr = await comparatorApi.judgeFlow({ models, transcripts, judgeModel: jm });
          judgeRuns.push({ judgeModel: jm, scores: jr.scores, reason: jr.reason });
        }
        const n = models.length;
        const sums = new Array<number>(n).fill(0);
        const counts = new Array<number>(n).fill(0);
        judgeRuns.forEach((jr) =>
          jr.scores.forEach((sc, i) => {
            if (sc != null && i < n) {
              sums[i] += Number(sc);
              counts[i] += 1;
            }
          }),
        );
        const avgs = sums.map((s, i) => (counts[i] ? s / counts[i] : null));
        let bestI = -1;
        let bestV = -Infinity;
        avgs.forEach((a, i) => {
          if (a != null && a > bestV) {
            bestV = a;
            bestI = i;
          }
        });
        const judgeDetail = judgeRuns.map((jr) => ({
          judgeId: uid('fd'),
          judgeModel: jr.judgeModel,
          line: `${shortModel(jr.judgeModel)}: ${models
            .map((mm, i) => `${shortModel(mm)} ${jr.scores[i] == null ? '?' : jr.scores[i]}`)
            .join(' · ')}`,
          reason: jr.reason,
        }));
        verdicts.push({
          id: key,
          label: `${runsG.length} pregunta(s) · ${models.length} modelos`,
          consensus:
            bestI >= 0
              ? `Flujo: gana ${shortModel(models[bestI])} (${avgs[bestI]!.toFixed(1)}/10) · ${state.judges.length} juez(ces)`
              : 'Sin consenso',
          judgeDetail,
        });
      }
      dispatch({ type: 'SET_FLOW', verdicts, judging: false, error: null });
    } catch (err: unknown) {
      const m = 'Ocurrió un error al procesar el flujo. Intenta de nuevo más tarde.';
      dispatch({ type: 'SET_FLOW', verdicts: [], judging: false, error: m });
    }
  }, [state.flowJudging, state.runs, state.judges]);

  const handlePickHumanWinner = useCallback(
    async (runId: string, rowId: string) => {
      const run = state.runs.find((r) => r.id === runId);
      if (!run) return;
      const newWinner = run.humanWinnerRowId === rowId ? null : rowId;
      const winnerRow = newWinner ? run.results.find((r) => r.rowId === newWinner) ?? null : null;
      dispatch({
        type: 'PATCH_RUN',
        runId,
        patch: {
          humanWinnerRowId: newWinner,
          humanWinnerModel: winnerRow?.model ?? null,
        },
      });
      if (newWinner && winnerRow) {
        const serverRunId = run.serverRunId ?? run.id;
        try {
          await comparatorApi.saveHumanVote(serverRunId, { model: winnerRow.model });
        } catch {
          /* best-effort */
        }
      }
    },
    [state.runs],
  );

  const handleClearRuns = useCallback(() => {
    dispatch({ type: 'CLEAR_RUNS' });
  }, []);

  // ── Confirm dialog (in-app, replaces window.confirm) ───────────────────
  const { showConfirm, dialog: confirmDialog } = useConfirm();

  // ── Render ─────────────────────────────────────────────────────────────
  const headerExecuting =
    state.manualStatus === 'ejecutando…' || state.bankStatus.startsWith('ejecutando');
  const headerDisabled =
    state.candidates.length === 0 ||
    state.manualStatus === 'ejecutando…' ||
    state.bankStatus.startsWith('ejecutando');

  return (
    <div className="flex flex-col gap-4 pb-8">
      <AnalysisHeader
        executing={headerExecuting}
        tab={tab}
        disabled={headerDisabled}
        onRun={tab === 'manual' ? handleRunManual : handleRunBank}
        bankCount={state.bank.length}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-3 lg:sticky lg:top-28 lg:self-start lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-1">
          <TechSpecsSidebar
            candidates={state.candidates}
            candidateOptions={state.modelOptions}
            validation={state.validation}
            validating={state.validating}
            judges={state.judges}
            judgeOptions={state.judgeOptions}
            onAddCandidate={(m) => dispatch({ type: 'ADD_CANDIDATE', model: m })}
            onRemoveCandidate={(i) => dispatch({ type: 'REMOVE_CANDIDATE', index: i })}
            onSetCandidates={(c) => dispatch({ type: 'SET_CANDIDATES', candidates: c })}
            onConfirm={showConfirm}
            onValidate={handleValidate}
            onAddToJudges={handleAddToJudges}
            onRemoveFromJudges={handleRemoveFromJudges}
            isJudgeActionPending={isJudgeActionPending}
            judgeActionError={judgeActionError}
          />
        </aside>

        <div className="lg:col-span-9 flex flex-col gap-6">
          <ComposerPane
            tab={tab}
            onTabChange={setTab}
            manual={{ msg: msgManual, onMsg: setMsgManual, status: state.manualStatus }}
            banco={{ bank: state.bank, newQ, onNewQ: setNewQ, status: state.bankStatus }}
            disabled={headerDisabled}
            onRunManual={handleRunManual}
            onRunBank={handleRunBank}
            onSetBank={(bank) => dispatch({ type: 'SET_BANK', bank })}
          />

          <AnalysisResults
            runs={state.runs}
            flowVerdicts={state.flowVerdicts}
            flowJudging={state.flowJudging}
            flowError={state.flowError}
            onJudge={handleJudgeRun}
            onPickWinner={handlePickHumanWinner}
            onClear={handleClearRuns}
            onConfirm={showConfirm}
            onEvaluateFlows={handleEvaluateFlows}
            apiOk={state.candidates.length > 0}
            judgesOk={state.judges.length > 0}
            selectedBankKey={selectedBankKey}
            onSelectBank={setSelectedBankKey}
          />
        </div>
      </div>
      {confirmDialog}
    </div>
  );
}

// ─── Icon set (inline SVG, AppShell stroke vocabulary) ─────────────────────

const ICON_PROPS = {
  fill: 'none' as const,
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function PlayIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" stroke="none">
      <path d="M5.25 5.653c0-.856.917-1.398 1.748-.816l11.263 6.347a1.125 1.125 0 010 1.992l-11.263 6.347a1.125 1.125 0 01-1.748-.816V5.653z" />
    </svg>
  );
}

function CloseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...ICON_PROPS}>
      <path d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

function PlusIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...ICON_PROPS}>
      <path d="M12 4.5v15m7.5-7.5h-15" />
    </svg>
  );
}

function TrashIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...ICON_PROPS}>
      <path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
    </svg>
  );
}

function CheckCircleIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" stroke="none">
      <path d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

function StarIcon({
  filled = true,
  size = 14,
  className,
}: {
  filled?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinejoin="round"
      className={className}
    >
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </svg>
  );
}

function SearchIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...ICON_PROPS}>
      <circle cx="11" cy="11" r="8" />
      <path d="M21 21l-4.35-4.35" />
    </svg>
  );
}

function ScheduleIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...ICON_PROPS}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </svg>
  );
}

function ChartIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...ICON_PROPS} className={className}>
      <path d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
    </svg>
  );
}

// ─── Subcomponents ─────────────────────────────────────────────────────────

function AnalysisHeader({
  executing,
  tab,
  disabled,
  onRun,
  bankCount,
}: {
  executing: boolean;
  tab: 'manual' | 'banco';
  disabled: boolean;
  onRun: () => void | Promise<void>;
  bankCount: number;
}) {
  const ariaLabel =
    tab === 'manual' ? 'Ejecutar consulta manual' : 'Ejecutar banco completo';
  return (
    <header className="py-6 flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-border-subtle mb-6">
      <div className="max-w-3xl">
        <h1 className="font-display text-2xl font-bold text-text-main tracking-tight">
          Marco de comparación de modelos
        </h1>
        <p className="text-sm text-text-muted mt-1 leading-relaxed">
          Evaluación objetiva de modelos de lenguaje según métricas estándar
          enterprise. Los benchmarks usan el protocolo LLM-as-a-Judge para
          minimizar el sesgo humano y garantizar relevancia estadística.
        </p>
      </div>
      <div className="flex items-center">
        <button
          type="button"
          onClick={onRun}
          disabled={disabled || executing}
          aria-label={ariaLabel}
          title={ariaLabel}
          className="flex items-center gap-2 px-6 py-2.5 bg-primary text-white rounded-md font-semibold text-sm hover:brightness-95 transition-all active:scale-[0.98] shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <PlayIcon size={18} />
          Ejecutar{tab === 'banco' && bankCount > 0 ? ` · ${bankCount} pregunta${bankCount === 1 ? '' : 's'}` : ''}
        </button>
      </div>
    </header>
  );
}

interface ValidationEntryLike {
  model: string;
  ok: boolean;
  detail: string;
  icon: string;
  cls: string;
}

function TechSpecsSidebar({
  candidates,
  candidateOptions,
  validation,
  validating,
  judges,
  judgeOptions,
  onAddCandidate,
  onRemoveCandidate,
  onSetCandidates,
  onValidate,
  onConfirm,
  onAddToJudges,
  onRemoveFromJudges,
  isJudgeActionPending,
  judgeActionError,
}: {
  candidates: string[];
  candidateOptions: string[];
  validation: ValidationEntryLike[];
  validating: boolean;
  judges: string[];
  judgeOptions: string[];
  onAddCandidate: (model: string) => void;
  onRemoveCandidate: (index: number) => void;
  onSetCandidates: (candidates: string[]) => void;
  onConfirm: (opts: { title: string; message: string; confirmLabel?: string; cancelLabel?: string; destructive?: boolean }) => Promise<boolean>;
  onValidate: () => void;
  /**
   * Backend-backed promote/demote actions. Both call PATCH
   * /comparator/models/:modelId/role under the hood and refresh both
   * catalog dropdowns. They are kept separate from `onToggleJudge`
   * (which is the legacy local-only add/remove); onAddToJudges sets
   * role='both' and onRemoveFromJudges demotes to 'candidate' or ''.
   */
  onAddToJudges: (modelId: string) => Promise<void>;
  onRemoveFromJudges: (modelId: string) => Promise<void>;
  isJudgeActionPending: (modelId: string) => boolean;
  judgeActionError: string | null;
}) {
  return (
    <SidebarCard title="Especificaciones técnicas">
      <SidebarSection
        label="Modelos a probar"
        headerAction={
          <button
            type="button"
            className="text-[10px] font-bold uppercase text-primary hover:underline"
            onClick={async () => {
              if (candidates.length === 0) return;
              const ok = await onConfirm({
                title: 'Vaciar modelos',
                message: `¿Vaciar los ${candidates.length} modelo${candidates.length === 1 ? '' : 's'} de la lista? Esta acción no se puede deshacer.`,
                confirmLabel: 'Vaciar',
                destructive: true,
              });
              if (ok) onSetCandidates([]);
            }}
          >
            Restablecer
          </button>
        }
      >
        {candidates.map((c, i) => {
          // `i` is kept for the React `key` and the remove-candidate index;
          // the visual style is uniform across all candidates.
          return (
            <div
              key={`cand-${i}`}
              className="flex items-center justify-between p-2 rounded bg-surface border border-border-subtle"
            >
              <div className="flex items-center gap-2 min-w-0">
                {/* Dot verde uniforme para todos los modelos; el texto va en negro/semibold. */}
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0 bg-primary"
                />
                <span
                  className="text-xs font-semibold text-text-main truncate"
                  title={c}
                >
                  {c || <em className="text-text-muted">(sin nombre)</em>}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onRemoveCandidate(i)}
                className="text-text-muted hover:text-text-main hover:bg-surface-alt p-1 shrink-0 rounded transition-colors"
                aria-label={`Quitar modelo ${c}`}
                title={`Quitar ${c}`}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          );
        })}

        <ModelPicker
          available={candidateOptions}
          onAdd={onAddCandidate}
          disabled={candidates.length >= MAX_CANDIDATES}
        />

        <button
          type="button"
          onClick={onValidate}
          disabled={validating}
          className="mt-2 w-full px-3 py-1.5 text-xs font-semibold rounded border border-border-subtle text-text-main hover:bg-surface-alt disabled:opacity-50"
        >
          Validar modelos
        </button>

        {validating ? (
          <p className="text-xs text-text-muted mt-2">Validando modelos…</p>
        ) : null}
        {validation.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-1 p-3 bg-surface-alt rounded-lg border border-border-subtle">
            {validation.map((v) => (
              <li key={v.model} className={v.cls}>
                {v.icon} {v.model}
                {!v.ok ? ` — ${v.detail}` : ''}
              </li>
            ))}
          </ul>
        ) : null}
      </SidebarSection>

      <SidebarSection label="Jueces de validación">
        <JudgesShortlist
          judges={judges}
          judgeOptions={judgeOptions}
          onAdd={onAddToJudges}
          onRemove={onRemoveFromJudges}
          isPending={isJudgeActionPending}
        />
        {judgeActionError ? (
          <p
            role="alert"
            aria-live="polite"
            className="mt-2 text-[11px] text-red-500"
          >
            {judgeActionError}
          </p>
        ) : null}
      </SidebarSection>

    </SidebarCard>
  );
}

function SidebarCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-surface border border-border-subtle rounded-lg overflow-hidden shadow-sm">
      <div className="px-4 py-3 border-b border-border-subtle bg-surface-alt/30">
        <h2 className="text-xs font-bold text-text-main uppercase tracking-wider">
          {title}
        </h2>
      </div>
      <div className="p-4 space-y-6 flex flex-col">{children}</div>
    </section>
  );
}

function SidebarSection({
  label,
  children,
  headerAction,
}: {
  label: string;
  children: React.ReactNode;
  headerAction?: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex justify-between items-center mb-2">
        <label className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
          {label}
        </label>
        {headerAction}
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function ModelPicker({
  available,
  onAdd,
  disabled,
  onAddToJudges,
  isJudgeActionPending,
  judges,
}: {
  available: string[];
  onAdd: (model: string) => void;
  disabled?: boolean;
  /**
   * Optional handler that, when provided, renders an "Agregar a jueces"
   * affordance beside each dropdown row — but only for models that are
   * not yet in `judges`. Wired to PATCH /comparator/models/:modelId/role
   * with role='both' in the parent component. Disabled on entry into
   * `isJudgeActionPending(m)`. Click must stopPropagation so it doesn't
   * commit the candidate row.
   */
  onAddToJudges?: (modelId: string) => Promise<void> | void;
  isJudgeActionPending?: (modelId: string) => boolean;
  judges?: string[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        popoverRef.current?.contains(e.target as Node) ||
        triggerRef.current?.contains(e.target as Node)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (disabled) {
    return (
      <button
        type="button"
        disabled
        className="w-full flex items-center justify-center gap-2 py-2 border border-dashed border-border-subtle rounded text-xs font-medium text-text-muted opacity-50 cursor-not-allowed"
      >
        <PlusIcon />
        Registrar modelo
      </button>
    );
  }

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-center gap-2 py-2 border border-dashed border-border-subtle rounded text-xs font-medium text-text-muted hover:border-primary hover:text-primary transition-all"
      >
        <PlusIcon />
        Registrar modelo
      </button>
    );
  }

  const trimmed = query.trim();
  const matches = trimmed
    ? available.filter((m) => m.toLowerCase().includes(trimmed.toLowerCase())).slice(0, 8)
    : available.slice(0, 8);

  function commit(value: string) {
    const v = value.trim();
    if (!v) return;
    onAdd(v);
    setQuery('');
    setOpen(false);
  }

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(false)}
        className="w-full flex items-center justify-center gap-2 py-2 border border-dashed border-primary rounded text-xs font-medium text-primary transition-all"
      >
        <PlusIcon />
        Cancelar
      </button>
      <div
        ref={popoverRef}
        className="absolute z-30 left-0 right-0 mt-1 bg-surface border border-border-subtle rounded shadow-card overflow-hidden"
      >
        <div className="p-2 border-b border-border-subtle">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit(query);
              }
            }}
            placeholder="Buscá o escribí un id de modelo (ej: openai/gpt-4o)…"
            className="w-full bg-surface-alt border border-border-subtle rounded px-2 py-1.5 text-xs focus:ring-1 focus:ring-primary focus:bg-surface outline-none text-text-main"
          />
        </div>
        {matches.length > 0 ? (
          <ul className="max-h-44 overflow-y-auto">
            {matches.map((m) => {
              const isJudge = judges?.includes(m) ?? false;
              const pending = isJudgeActionPending?.(m) ?? false;
              return (
                <li key={m} className="flex items-stretch">
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commit(m);
                    }}
                    className="flex-1 text-left px-3 py-2 text-xs font-mono text-text-main hover:bg-surface-alt truncate"
                  >
                    {m}
                  </button>
                  {onAddToJudges && !isJudge ? (
                    <button
                      type="button"
                      disabled={pending}
                      aria-label={`Agregar ${m} a jueces`}
                      onMouseDown={(e) => {
                        // Stop propagation so the row's mousedown
                        // doesn't commit it as a candidate.
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onClick={(e) => {
                        // Also stop the click from bubbling to outside
                        // listeners that could close the popover.
                        e.stopPropagation();
                        void onAddToJudges(m);
                      }}
                      className="px-3 py-2 text-[10px] uppercase font-bold text-primary hover:bg-surface-alt border-l border-border-subtle disabled:opacity-50 disabled:cursor-wait"
                    >
                      {pending ? '…' : 'Agregar a jueces'}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : trimmed ? (
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              commit(trimmed);
            }}
            className="w-full text-left px-3 py-2 text-xs text-text-muted hover:bg-surface-alt"
          >
            Usar <span className="font-mono text-text-main">{trimmed}</span> (literal)
          </button>
        ) : (
          <p className="px-3 py-2 text-xs text-text-muted">Sin sugerencias. Escribí un id y presioná Enter.</p>
        )}
      </div>
    </div>
  );
}

function JudgesShortlist({
  judges,
  judgeOptions,
  onAdd,
  onRemove,
  isPending,
}: {
  judges: string[];
  judgeOptions: string[];
  onAdd?: (model: string) => Promise<void> | void;
  onRemove?: (model: string) => Promise<void> | void;
  isPending?: (model: string) => boolean;
}) {
  const activeJudges = judges.filter((j) => judgeOptions.includes(j));
  return (
    <div className="space-y-2">
      {activeJudges.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {activeJudges.map((j) => {
            const pending = isPending?.(j) ?? false;
            return (
              <span
                key={j}
                className="inline-flex items-center gap-0.5 pl-2 pr-1 py-1 border bg-primary-soft border-primary/30 text-primary rounded text-[11px] font-medium"
                aria-label={`Juez activo: ${j}`}
              >
                <span>{j}</span>
                <CheckCircleIcon />
                {onRemove ? (
                  <button
                    type="button"
                    disabled={pending}
                    aria-label={`Quitar ${j} de jueces`}
                    title="Quitar de jueces"
                    onClick={(e) => {
                      e.stopPropagation();
                      void onRemove(j);
                    }}
                    className="ml-1 inline-flex items-center justify-center w-4 h-4 rounded hover:bg-primary/15 disabled:opacity-50 disabled:cursor-wait transition-colors"
                  >
                    <CloseIcon size={10} />
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}

      {onAdd ? (
        <JudgePicker
          available={judgeOptions}
          onAdd={onAdd}
          isPending={isPending}
          disabled={activeJudges.length > 0}
        />
      ) : null}
    </div>
  );
}

function JudgePicker({
  available,
  onAdd,
  isPending,
  disabled,
}: {
  available: string[];
  onAdd: (modelId: string) => Promise<void> | void;
  isPending?: (model: string) => boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const updatePos = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (!r) return;
      setPopoverPos({
        top: r.bottom + 4,
        left: r.left,
        width: r.width,
      });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', updatePos, true);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', updatePos, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        popoverRef.current?.contains(e.target as Node) ||
        triggerRef.current?.contains(e.target as Node)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function close() {
    setOpen(false);
    setQuery('');
    setPopoverPos(null);
  }

  function commit(value: string) {
    const v = value.trim();
    if (!v) return;
    void onAdd(v);
    close();
  }

  if (disabled) {
    return (
      <button
        type="button"
        disabled
        className="w-full flex items-center justify-center gap-2 py-2 border border-dashed border-border-subtle rounded text-xs font-medium text-text-muted opacity-50 cursor-not-allowed"
      >
        <PlusIcon />
        Quita el juez actual para registrar otro
      </button>
    );
  }

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-center gap-2 py-2 border border-dashed border-border-subtle rounded text-xs font-medium text-text-muted hover:border-primary hover:text-primary transition-all"
      >
        <PlusIcon />
        Registrar juez
      </button>
    );
  }

  const trimmed = query.trim();
  const matches = trimmed
    ? available.filter((m) => m.toLowerCase().includes(trimmed.toLowerCase())).slice(0, 8)
    : available.slice(0, 8);

  const popover = popoverPos
    ? createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Selector de juez"
          className="fixed z-50 bg-surface border border-border-subtle rounded shadow-card overflow-hidden"
          style={{
            top: popoverPos.top,
            left: popoverPos.left,
            width: popoverPos.width,
          }}
        >
          <div className="flex items-center gap-2 p-2 border-b border-border-subtle">
            <input
              ref={inputRef}
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commit(query);
                }
              }}
              placeholder="Buscá o escribí un id de juez…"
              className="flex-1 bg-surface-alt border border-border-subtle rounded px-2 py-1.5 text-xs focus:ring-1 focus:ring-primary focus:bg-surface outline-none text-text-main"
            />
            <button
              type="button"
              onClick={close}
              aria-label="Cerrar selector"
              title="Cerrar"
              className="inline-flex items-center justify-center w-6 h-6 rounded text-text-muted hover:bg-surface-alt hover:text-text-main transition-colors"
            >
              <CloseIcon size={12} />
            </button>
          </div>
          {available.length === 0 ? (
            <p className="px-3 py-3 text-xs text-text-muted leading-relaxed">
              El catálogo de jueces está vacío. Escribí el id de OpenRouter
              del juez que querés (ej. <span className="font-mono">anthropic/claude-3-opus</span>)
              y apretá Enter para registrarlo. El back hace UPSERT y crea la
              fila con precios placeholder (0/0) hasta que el seed de
              OpenRouter corra.
            </p>
          ) : matches.length > 0 ? (
            <ul className="max-h-60 overflow-y-auto">
              {matches.map((m) => {
                const pending = isPending?.(m) ?? false;
                return (
                  <li key={m}>
                    <button
                      type="button"
                      disabled={pending}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        commit(m);
                      }}
                      className="w-full text-left px-3 py-2 text-xs font-mono text-text-main hover:bg-surface-alt disabled:opacity-50 disabled:cursor-wait truncate"
                    >
                      {m}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : trimmed ? (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                commit(trimmed);
              }}
              className="w-full text-left px-3 py-2 text-xs text-text-muted hover:bg-surface-alt"
            >
              Usar <span className="font-mono text-text-main">{trimmed}</span> (literal)
            </button>
          ) : (
            <p className="px-3 py-2 text-xs text-text-muted">
              Sin sugerencias. Escribí un id y presioná Enter.
            </p>
          )}
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={close}
        className="w-full flex items-center justify-center gap-2 py-2 border border-dashed border-primary rounded text-xs font-medium text-primary transition-all"
      >
        <PlusIcon />
        Cancelar
      </button>
      {popover}
    </>
  );
}

function ComposerPane({
  tab,
  onTabChange,
  manual,
  banco,
  disabled,
  onRunManual,
  onRunBank,
  onSetBank,
}: {
  tab: 'manual' | 'banco';
  onTabChange: (t: 'manual' | 'banco') => void;
  manual: { msg: string; onMsg: (s: string) => void; status: string };
  banco: { bank: string[]; newQ: string; onNewQ: (s: string) => void; status: string };
  disabled: boolean;
  onRunManual: () => void;
  onRunBank: () => void;
  onSetBank: (bank: string[]) => void;
}) {
  return (
    <section className="bg-surface border border-border-subtle rounded-lg shadow-sm overflow-hidden">
      <div className="flex items-center justify-between border-b border-border-subtle bg-surface-alt/10">
        <div className="flex items-center">
          <TabButton active={tab === 'manual'} onClick={() => onTabChange('manual')}>
            Consulta manual
          </TabButton>
          <TabButton active={tab === 'banco'} onClick={() => onTabChange('banco')}>
            Banco de prompts
          </TabButton>
        </div>
      </div>


      <div className="p-6">
        {tab === 'manual' ? (
          <ManualPane
            msg={manual.msg}
            onMsg={manual.onMsg}
            status={manual.status}
            disabled={disabled}
            onRun={onRunManual}
            hideRunButton
          />
        ) : (
          <BancoPane
            bank={banco.bank}
            newQ={banco.newQ}
            onNewQ={banco.onNewQ}
            status={banco.status}
            disabled={disabled}
            onChange={onSetBank}
            onRun={onRunBank}
            hideRunButton
          />
        )}
      </div>
    </section>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-6 py-3 text-xs font-bold uppercase tracking-wider transition-colors border-b-2 ${
        active
          ? 'text-text-main border-primary'
          : 'text-text-muted border-transparent hover:text-text-main'
      }`}
    >
      {children}
    </button>
  );
}

function ManualPane({
  msg,
  onMsg,
  status,
  disabled,
  onRun,
  hideRunButton = false,
}: {
  msg: string;
  onMsg: (s: string) => void;
  status: string;
  disabled: boolean;
  onRun: () => void;
  hideRunButton?: boolean;
}) {
  const lines = msg.split('\n').length;
  const chars = msg.length;
  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-text-muted">
          Mensaje (se envía igual a todos los modelos)
        </span>
        <div className="relative">
          <textarea
            value={msg}
            onChange={(e) => onMsg(e.target.value)}
            placeholder="Proporcioná el prompt o instrucción para los modelos…"
            className="w-full bg-surface-alt border border-border-subtle rounded-lg p-4 text-sm leading-relaxed focus:border-primary focus:ring-1 focus:ring-primary/20 focus:bg-surface focus:outline-none placeholder:text-slate-400 resize-none text-text-main transition-all"
          />
          <div className="absolute bottom-2 right-3">
            <span className="font-mono text-[10px] text-text-muted/50">
              L: {lines} | C: {chars}
            </span>
          </div>
        </div>
      </label>
      <div className="flex items-center gap-3">
        {!hideRunButton ? (
          <button
            type="button"
            onClick={onRun}
            disabled={disabled}
            className="px-4 py-2 rounded-lg bg-primary text-white font-semibold text-sm hover:opacity-90 disabled:opacity-50"
          >
            Enviar a todos
          </button>
        ) : null}
        {status ? <span className="text-xs text-text-muted">{status}</span> : null}
      </div>
    </div>
  );
}

function BancoPane({
  bank,
  newQ,
  onNewQ,
  status,
  disabled,
  onChange,
  onRun,
  hideRunButton = false,
}: {
  bank: string[];
  newQ: string;
  onNewQ: (s: string) => void;
  status: string;
  disabled: boolean;
  onChange: (bank: string[]) => void;
  onRun: () => void;
  hideRunButton?: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-text-muted">
          Banco de preguntas (en orden 1 → N)
        </span>
      </label>
      <ul className="flex flex-col divide-y divide-border-subtle border border-border-subtle rounded-lg overflow-hidden">
        {bank.length === 0 ? (
          <li className="p-3 text-xs text-text-muted">Sin preguntas. Agregá una abajo.</li>
        ) : null}
        {bank.map((q, i) => (
          <li key={`q-${i}`} className="flex items-center gap-2 p-3 bg-surface-alt">
            <span className="px-2 py-0.5 rounded-full bg-primary-soft text-primary text-[10px] font-bold">
              {i + 1}
            </span>
            <span className="flex-grow text-sm text-text-main">{q}</span>
            <button
              type="button"
              onClick={() => onChange(bank.filter((_, k) => k !== i))}
              className="px-2 py-1 text-xs border border-border-subtle rounded text-text-muted hover:bg-surface"
              aria-label="Eliminar pregunta"
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input
          type="text"
          value={newQ}
          onChange={(e) => onNewQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const v = newQ.trim();
              if (v) onChange([...bank, v]);
              onNewQ('');
            }
          }}
          placeholder="Agregar pregunta…"
          className="flex-grow bg-surface-alt border border-border-subtle rounded-lg px-3 py-2 text-sm focus:ring-1 focus:ring-primary focus:bg-surface outline-none text-text-main"
        />
        <button
          type="button"
          onClick={() => {
            const v = newQ.trim();
            if (v) onChange([...bank, v]);
            onNewQ('');
          }}
          className="px-3 py-2 text-sm border border-border-subtle rounded-lg text-text-main hover:bg-surface-alt"
        >
          Agregar
        </button>
      </div>
      <div className="flex items-center gap-3">
        {!hideRunButton ? (
          <button
            type="button"
            onClick={onRun}
            disabled={disabled}
            className="px-4 py-2 rounded-lg bg-primary text-white font-semibold text-sm hover:opacity-90 disabled:opacity-50"
          >
            Ejecutar banco completo
          </button>
        ) : null}
        {status ? <span className="text-xs text-text-muted">{status}</span> : null}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════
//  AnalysisResults — 2-column layout: BanksList (left) + BankDetail (right)
// ════════════════════════════════════════════════════════════════════════

function AnalysisResults({
  runs,
  flowVerdicts,
  flowJudging,
  flowError,
  onJudge,
  onPickWinner,
  onClear,
  onConfirm,
  onEvaluateFlows,
  apiOk,
  judgesOk,
  selectedBankKey,
  onSelectBank,
}: {
  runs: Run[];
  flowVerdicts: { id: string; label: string; consensus: string; judgeDetail: { judgeId: string; judgeModel: string; line: string; reason: string | null }[] }[];
  flowJudging: boolean;
  flowError: string | null;
  onJudge: (runId: string) => void;
  onPickWinner: (runId: string, rowId: string) => void;
  onClear: () => void;
  onConfirm: (opts: { title: string; message: string; confirmLabel?: string; cancelLabel?: string; destructive?: boolean }) => Promise<boolean>;
  onEvaluateFlows: () => void;
  apiOk: boolean;
  judgesOk: boolean;
  selectedBankKey: string | null;
  onSelectBank: (k: string | null) => void;
}) {
  const banks = useMemo(() => groupRunsIntoBanks(runs), [runs]);

  // Auto-select the newest bank when none is selected.
  useEffect(() => {
    if (banks.length === 0) {
      if (selectedBankKey !== null) onSelectBank(null);
      return;
    }
    const found = banks.find((b) => b.key === selectedBankKey);
    if (!found) onSelectBank(banks[banks.length - 1].key);
  }, [banks, selectedBankKey, onSelectBank]);

  if (banks.length === 0) {
    return (
      <section className="bg-surface border border-border-subtle rounded-lg shadow-card overflow-hidden flex flex-col">
        <header className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
          <div className="flex items-center gap-3">
            <ChartIcon />
            <h2 className="text-sm font-bold text-text-main">
              Análisis de Resultados
            </h2>
            <span className="text-[11px] font-medium text-text-muted">
              Formato: Grilla comparativa
            </span>
          </div>
        </header>
        <AnalysisEmptyState />
        <StatusBar apiOk={apiOk} judgesOk={judgesOk} />
      </section>
    );
  }

  const selected = banks.find((b) => b.key === selectedBankKey) ?? banks[banks.length - 1];

  return (
    <section className="bg-surface border border-border-subtle rounded-lg shadow-card overflow-hidden flex flex-col">
      <header className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
        <div className="flex items-center gap-3">
          <ChartIcon />
          <h2 className="text-sm font-bold text-text-main">
            Análisis de Resultados
          </h2>
          <span className="text-[11px] font-medium text-text-muted">
            Formato: Grilla comparativa
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={async (e) => {
              const target = e.currentTarget;
              target.disabled = true;
              const original = target.innerHTML;
              target.innerHTML = `<svg class="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Evaluando todo…`;
              try {
                await onEvaluateFlows();
              } finally {
                target.disabled = false;
                target.innerHTML = original;
              }
            }}
            data-testid="evaluate-all"
            title="Evaluar todos los banks con los jueces activos"
            className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-subtle text-text-main hover:bg-surface-alt disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
          >
            Evaluar todo
          </button>
          <button
            type="button"
            onClick={async () => {
              const ok = await onConfirm({
                title: 'Limpiar todo',
                message: '¿Limpiar todas las corridas y veredictos? Esta acción no se puede deshacer.',
                confirmLabel: 'Limpiar',
                destructive: true,
              });
              if (ok) onClear();
            }}
            title="Limpiar todo"
            aria-label="Limpiar todo"
            className="px-2 py-1.5 text-xs border border-border-subtle rounded-lg text-text-muted hover:bg-surface-alt"
          >
            <TrashIcon />
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[480px]">
        <BanksList
          banks={banks}
          selectedBankKey={selected.key}
          onSelect={onSelectBank}
        />
        <BankDetail
          bank={selected}
          flowVerdicts={flowVerdicts}
          onJudge={onJudge}
          onPickWinner={onPickWinner}
        />
      </div>

      {flowVerdicts.length > 0 ? (
        <div className="px-6 py-4 border-t border-border-subtle flex flex-col gap-3">
          <h3 className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
            Resultado de la evaluación
          </h3>
          {flowVerdicts.map((fv) => (
            <article
              key={fv.id}
              data-testid="flow-verdict"
              className="p-4 bg-surface rounded-lg border border-border-subtle shadow-sm flex flex-col gap-3"
            >
              <header className="flex items-start justify-between gap-3">
                <p className="text-sm font-semibold text-text-main leading-snug">
                  {fv.consensus}
                </p>
                <span className="text-[10px] font-mono text-text-muted whitespace-nowrap px-2 py-0.5 rounded bg-surface-alt border border-border-subtle">
                  {fv.label}
                </span>
              </header>
              {fv.judgeDetail.length > 0 ? (
                <div className="flex flex-col gap-1.5 pt-2 border-t border-border-subtle">
                  <p className="text-[10px] font-bold text-text-muted uppercase tracking-wider">
                    Por juez
                  </p>
                  {fv.judgeDetail.map((jd) => (
                    <div
                      key={jd.judgeId}
                      data-testid="flow-verdict-judge"
                      className="text-[11px] text-text-main font-mono flex flex-col gap-0.5"
                    >
                      <span className="text-text-muted">{jd.line}</span>
                      {jd.reason ? (
                        <span className="text-text-muted italic pl-3 border-l-2 border-border-subtle">
                          &ldquo;{jd.reason}&rdquo;
                        </span>
                      ) : (
                        <span className="text-text-muted italic">(sin razón)</span>
                      )}
                    </div>
                  ))}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}

      {flowJudging ? (
        <p className="px-6 py-2 text-xs text-text-muted border-t border-border-subtle">
          Evaluando flujo completo…
        </p>
      ) : null}
      {flowError ? (
        <p className="px-6 py-2 text-xs text-red-500 border-t border-border-subtle">
          Error de flujo: {flowError}
        </p>
      ) : null}

      <StatusBar apiOk={apiOk} judgesOk={judgesOk} />
    </section>
  );
}

function BanksList({
  banks,
  selectedBankKey,
  onSelect,
}: {
  banks: BankSummary[];
  selectedBankKey: string;
  onSelect: (k: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const filtered = banks.filter((b) =>
    b.firstQuestion.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  return (
    <div className="lg:col-span-3 border-b lg:border-b-0 lg:border-r border-border-subtle bg-surface-dim/10 flex flex-col">
      <div className="p-3 border-b border-border-subtle">
        <div className="relative">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted">
            <SearchIcon size={16} />
          </span>
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtrar preguntas…"
            data-testid="banks-filter"
            className="w-full pl-9 pr-3 py-1.5 bg-surface border border-border-subtle rounded-lg text-xs focus:ring-1 focus:ring-primary focus:outline-none"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto max-h-[480px]" data-testid="banks-list">
        {filtered.length === 0 ? (
          <p className="text-[11px] text-text-muted p-3">
            Sin coincidencias. Probá con otra búsqueda.
          </p>
        ) : null}
        {filtered.map((b) => {
          const isSelected = b.key === selectedBankKey;
          const totalSec = (b.totalTimeMs / 1000).toFixed(1);
          return (
            <button
              key={b.key}
              type="button"
              onClick={() => onSelect(b.key)}
              data-testid="bank-item"
              data-bank-key={b.key}
              data-selected={isSelected ? 'true' : 'false'}
              className={`w-full text-left p-4 border-b border-border-subtle transition-colors ${
                isSelected
                  ? 'bg-surface border-l-4 border-l-primary shadow-sm'
                  : 'border-l-4 border-l-transparent hover:bg-surface'
              }`}
            >
              <div className="flex justify-between items-start mb-1.5">
                <span className="text-[10px] font-mono font-bold text-text-muted uppercase tracking-tighter">
                  #{b.index}
                </span>
                <BankStatusBadge bank={b} />
              </div>
              <p className="text-xs font-semibold text-text-main line-clamp-2 leading-snug mb-2">
                {b.firstQuestion || <em className="text-text-muted">(sin pregunta)</em>}
              </p>
              <div className="flex items-center gap-3 mt-auto">
                {b.bestModel ? (
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-text-muted">Best:</span>
                    <span className="text-[10px] font-bold text-primary">
                      {shortModel(b.bestModel)}
                    </span>
                  </div>
                ) : null}
                <div className="flex items-center gap-1">
                  <ScheduleIcon size={12} />
                  <span className="text-[10px] text-text-muted">{totalSec}s</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BankStatusBadge({
  bank,
}: {
  bank: BankSummary;
}) {
  if (bank.hasRunning) {
    return (
      <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-bold uppercase tracking-wide flex items-center gap-0.5">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
        Ejecutando
      </span>
    );
  }
  return (
    <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[9px] font-bold uppercase tracking-wide flex items-center gap-0.5">
      <CheckCircleIcon size={10} />
      Finalizado
    </span>
  );
}

function BankDetail({
  bank,
  flowVerdicts,
  onJudge,
  onPickWinner,
}: {
  bank: BankSummary;
  flowVerdicts: { id: string; label: string; consensus: string; judgeDetail: { judgeId: string; judgeModel: string; line: string; reason: string | null }[] }[];
  onJudge: (runId: string) => void;
  onPickWinner: (runId: string, rowId: string) => void;
}) {
  const flowVerdict = flowVerdicts.find((v) => v.id === (bank.runs[0].bankRunId ?? bank.runs[0].id));

  return (
    <div className="lg:col-span-9 flex flex-col overflow-y-auto max-h-[480px]" data-testid="bank-detail">
      <header className="px-6 py-4 border-b border-border-subtle flex items-center justify-between">
        <div>
          <p className="text-[10px] font-mono font-bold text-text-muted uppercase tracking-wider">
            Detalle de la pregunta
          </p>
          <p className="text-[11px] text-text-muted mt-0.5 font-mono">
            ID: {bank.runs[0].bankRunId
              ? `${bank.runs[0].bankRunId.slice(0, 18)}`
              : bank.runs[0].id.slice(0, 18)}
            {bank.isBank ? ` · ${bank.runs.length} pregunta(s)` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={async (e) => {
            const target = e.currentTarget;
            target.disabled = true;
            const original = target.innerHTML;
            target.innerHTML = `<svg class="animate-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-6.219-8.56"/></svg> Evaluando este bank…`;
            try {
              await Promise.all(bank.runs.map((r) => onJudge(r.id)));
            } finally {
              target.disabled = false;
              target.innerHTML = original;
            }
          }}
          data-testid="evaluate-this"
          title="Evaluar este bank con los jueces activos"
          className="px-3 py-1.5 text-xs font-semibold rounded border border-border-subtle text-text-main hover:bg-surface-alt disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
        >
          Evaluar este bank
        </button>
      </header>

      <div className="p-6 flex flex-col gap-6">
        {flowVerdict ? (
          <article
            data-testid="flow-verdict"
            className="p-4 bg-surface rounded-lg border border-border-subtle shadow-sm flex flex-col gap-3"
          >
            <header className="flex items-start justify-between gap-3">
              <p className="text-sm font-semibold text-text-main leading-snug">
                {flowVerdict.consensus}
              </p>
              <span className="text-[10px] font-mono text-text-muted whitespace-nowrap px-2 py-0.5 rounded bg-surface-alt border border-border-subtle">
                {flowVerdict.label}
              </span>
            </header>
            {flowVerdict.judgeDetail.length > 0 ? (
              <div className="flex flex-col gap-1.5 pt-2 border-t border-border-subtle">
                <p className="text-[10px] font-bold text-text-muted uppercase tracking-wider">
                  Por juez
                </p>
                {flowVerdict.judgeDetail.map((jd) => (
                  <div
                    key={jd.judgeId}
                    data-testid="flow-verdict-judge"
                    className="text-[11px] text-text-main font-mono flex flex-col gap-0.5"
                  >
                    <span className="text-text-muted">{jd.line}</span>
                    {jd.reason ? (
                      <span className="text-text-muted italic pl-3 border-l-2 border-border-subtle">
                        &ldquo;{jd.reason}&rdquo;
                      </span>
                    ) : (
                      <span className="text-text-muted italic">(sin razón)</span>
                    )}
                  </div>
                ))}
              </div>
            ) : null}
          </article>
        ) : null}

        <PerformanceMatrix bank={bank} onPickWinner={onPickWinner} />

        {/* Response cards — for multi-run banks, render one section per run;
            for single-run banks (manual), render the existing card layout. */}
        {bank.runs.length === 1 ? (
          <ResponseComparison
            run={bank.runs[0]}
            bestRowId={bank.bestRowId}
            onPickWinner={onPickWinner}
          />
        ) : (
          <div className="flex flex-col gap-6">
            {bank.runs.map((run) => (
              <ResponseComparison
                key={run.id}
                run={run}
                bestRowId={run.humanWinnerRowId}
                onPickWinner={onPickWinner}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function PerformanceMatrix({
  bank,
  onPickWinner,
}: {
  bank: BankSummary;
  onPickWinner: (runId: string, rowId: string) => void;
}) {
  // Render one section per run in the bank. Each section shows the
  // question header, the comparison table, and the human-vote toggle
  // for that specific question. This way a 3-question bank shows 3
  // separate performance matrices instead of collapsing to the last
  // one.
  return (
    <div className="flex flex-col gap-6">
      {bank.runs.map((run) => (
        <SingleRunPerformance
          key={run.id}
          run={run}
          isBank={bank.isBank}
          onPickWinner={onPickWinner}
        />
      ))}
    </div>
  );
}

function SingleRunPerformance({
  run,
  isBank,
  onPickWinner,
}: {
  run: Run;
  isBank: boolean;
  onPickWinner: (runId: string, rowId: string) => void;
}) {
  const rows = run.results;

  // Compute ranking: by score desc; tie-break by latency asc.
  const ranked = rows
    .map((r, idx) => ({
      row: r,
      score: run.scores?.[idx] ?? null,
      latencyMs: r.latencyMs,
    }))
    .sort((a, b) => {
      if (a.score != null && b.score != null) {
        if (b.score !== a.score) return b.score - a.score;
      } else if (a.score != null) {
        return -1;
      } else if (b.score != null) {
        return 1;
      }
      const al = a.latencyMs ?? Number.POSITIVE_INFINITY;
      const bl = b.latencyMs ?? Number.POSITIVE_INFINITY;
      return al - bl;
    });

  const rankByRowId = new Map<string, number>();
  ranked.forEach((r, i) => rankByRowId.set(r.row.rowId, i + 1));

  return (
    <div>
      {isBank ? (
        <header className="mb-2 flex items-center gap-2">
          <span className="text-[10px] font-mono font-bold text-text-muted uppercase tracking-tighter bg-surface-alt px-2 py-0.5 rounded border border-border-subtle">
            Pregunta {run.qIndex + 1}
          </span>
          <p className="text-xs text-text-main line-clamp-1 flex-1">
            {run.question}
          </p>
        </header>
      ) : null}
      <h3 className="text-[11px] font-bold text-text-muted uppercase tracking-wider mb-2">
        Performance Matrix
      </h3>
      <div className="overflow-x-auto rounded-lg border border-border-subtle">
        <table className="w-full text-left border-collapse text-sm">
          <thead className="bg-surface-alt/30 border-b border-border-subtle">
            <tr>
              <th className="px-4 py-2 text-[10px] font-bold text-text-muted uppercase tracking-wider">Modelo</th>
              <th className="px-4 py-2 text-[10px] font-bold text-text-muted uppercase tracking-wider text-center">Score</th>
              <th className="px-4 py-2 text-[10px] font-bold text-text-muted uppercase tracking-wider">Cost/1M</th>
              <th className="px-4 py-2 text-[10px] font-bold text-text-muted uppercase tracking-wider">Latency</th>
              <th className="px-4 py-2 text-[10px] font-bold text-text-muted uppercase tracking-wider text-right">Mejor</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {rows.map((res) => {
              const score = run.scores?.[rows.indexOf(res)] ?? null;
              const rank = rankByRowId.get(res.rowId) ?? 0;
              const isHumanWinner = run.humanWinnerRowId === res.rowId;
              return (
                <Fragment key={res.rowId}>
                  <tr
                    data-testid="performance-row"
                    data-model={res.model}
                    data-rank={rank}
                    data-human-winner={isHumanWinner ? 'true' : 'false'}
                    className={isHumanWinner ? 'bg-secondary/10' : ''}
                  >
                  <td className="px-4 py-3 font-mono font-semibold text-text-main">
                    {shortModel(res.model)}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {score != null ? (
                      <span className="inline-flex items-center justify-center min-w-[56px] px-2 py-0.5 rounded bg-primary-soft text-primary font-bold text-xs">
                        {formatScore(score)}
                      </span>
                    ) : (
                      <span className="text-text-muted">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-text-main font-mono" title="Costo normalizado por millón de tokens (input + output)">
                    {(() => {
                      const v = formatCostPerMillion(res.costUsd, res.promptTokens, res.completionTokens);
                      return v === 'n/d' ? '—' : (
                        <>
                          {v}
                          <span className="text-text-muted text-[10px] ml-0.5">/1M</span>
                        </>
                      );
                    })()}
                  </td>
                  <td className="px-4 py-3 text-text-main font-mono">
                    {formatLatency(res.latencyMs)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onPickWinner(run.id, res.rowId)}
                        data-testid="human-vote-button"
                        title="Tu voto (mejor humano)"
                        aria-label="Marcar como mejor (humano)"
                        aria-pressed={isHumanWinner}
                        className={`p-1 rounded ${
                          isHumanWinner
                            ? 'bg-secondary text-white'
                            : 'border border-border-subtle text-text-muted hover:bg-surface'
                        }`}
                      >
                        <StarIcon filled={isHumanWinner} size={14} className={isHumanWinner ? 'text-white' : 'text-secondary'} />
                      </button>
                      <span className="text-[10px] text-text-muted font-mono">#{rank}</span>
                    </div>
                  </td>
                </tr>
                {score != null && run.judgeDetail.length > 0 ? (
                  <tr data-testid="performance-row-judge-reasons" className="bg-surface-alt/30">
                    <td colSpan={5} className="px-4 py-3">
                      <div className="flex flex-col gap-2">
                        <p className="text-[10px] font-bold text-text-muted uppercase tracking-wider">
                          Por qué el juez lo calificó así
                        </p>
                        <ul className="flex flex-col gap-1.5">
                          {run.judgeDetail.map((jd) => (
                            <li
                              key={jd.judgeId}
                              data-testid="performance-row-judge"
                              className="text-[11px] text-text-main font-mono flex flex-col gap-0.5 pl-3 border-l-2 border-border-subtle"
                            >
                              <span className="text-text-muted">{jd.line}</span>
                              {jd.reason ? (
                                <span className="text-text-muted italic">&ldquo;{jd.reason}&rdquo;</span>
                              ) : (
                                <span className="text-text-muted italic">(sin razón)</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}


function ResponseComparison({
  run,
  bestRowId,
  onPickWinner,
}: {
  run: Run;
  bestRowId: string | null;
  onPickWinner: (runId: string, rowId: string) => void;
}) {
  return (
    <div>
      <h3 className="text-[11px] font-bold text-text-muted uppercase tracking-wider mb-2">
        Respuestas por modelo
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {run.results.map((res) => {
          const isBest = res.rowId === bestRowId;
          const isHumanWinner = run.humanWinnerRowId === res.rowId;
          return (
            <article
              key={res.rowId}
              data-testid="response-card"
              data-model={res.model}
              className={`p-3 rounded-lg border ${
                isBest
                  ? 'border-primary bg-primary-soft/30'
                  : isHumanWinner
                    ? 'border-secondary bg-secondary/10'
                    : 'border-border-subtle bg-surface'
              }`}
            >
              <header className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-mono font-semibold text-text-main truncate">
                  {shortModel(res.model)}
                </span>
                <button
                  type="button"
                  onClick={() => onPickWinner(run.id, res.rowId)}
                  title="Tu voto (mejor humano)"
                  aria-label="Marcar como mejor (humano)"
                  aria-pressed={isHumanWinner}
                  className={`p-1 rounded ${
                    isHumanWinner
                      ? 'bg-secondary text-white'
                      : 'border border-border-subtle text-text-muted hover:bg-surface'
                  }`}
                >
                  <StarIcon filled={isHumanWinner} size={12} className={isHumanWinner ? 'text-white' : 'text-secondary'} />
                </button>
              </header>
              <p
                className={`text-xs whitespace-pre-wrap break-words leading-snug ${
                  res.status === 'rejected' ? 'text-red-500' : 'text-text-main'
                }`}
              >
                {res.response}
              </p>
            </article>
          );
        })}
      </div>
    </div>
  );
}

function AnalysisEmptyState() {
  return (
    <div className="flex-grow flex flex-col items-center justify-center p-8 py-16 bg-surface/60">
      <div className="w-12 h-12 rounded-full bg-slate-200/60 flex items-center justify-center">
        <ChartIcon className="text-slate-400" />
      </div>
      <h3 className="text-lg font-bold text-text-main mt-4 mb-2 tracking-tight">
        Sistema inactivo: esperando ejecución
      </h3>
      <p className="text-sm text-text-muted max-w-sm text-center leading-relaxed">
        Configurá los parámetros y enviá una consulta para poblar la
        matriz analítica. La transmisión de tokens en tiempo real y la
        calificación automática se iniciarán al ejecutar.
      </p>
    </div>
  );
}

function StatusBar({
  apiOk,
  judgesOk,
}: {
  apiOk: boolean;
  judgesOk: boolean;
}) {
  return (
    <div className="bg-surface-alt/30 border-t border-border-subtle px-6 py-2 flex items-center gap-8">
      <Indicator label="API Conectada" ok={apiOk} />
      <Indicator label="Jueces Listo" ok={judgesOk} />
    </div>
  );
}

function Indicator({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="flex items-center gap-2" title={ok ? `${label}: OK` : `${label}: falta configurar`}>
      <span
        className={`w-1.5 h-1.5 rounded-full ${ok ? 'bg-primary' : 'bg-red-500'}`}
        data-testid={`status-dot-${label.toLowerCase().replace(/\s+/g, '-')}`}
        data-ok={ok ? 'true' : 'false'}
      />
      <span
        className={`text-[10px] font-bold uppercase tracking-tight ${
          ok ? 'text-text-muted' : 'text-red-500'
        }`}
      >
        {label}
      </span>
    </div>
  );
}
