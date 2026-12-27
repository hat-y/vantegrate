//! The model turn of VantiOS: a loop of at most [`MAX_TOOL_ROUNDS`] rounds of tool calls and then
//! one answer, streamed event by event to the client and persisted as it happens.
//!
//! Concurrency contract (S4, risk item 4):
//! - the SSE body is the receiving end of a bounded channel; this loop is the only writer;
//! - the receiver being dropped (client disconnect) is observed at every await point
//!   (`Sender::closed`), the model stream is dropped (which aborts the upstream request) and the
//!   run is still finalized: partial assistant message with a marker, usage ledger, terminal event
//!   persisted for replay;
//! - a deadline bounds the whole turn, so the task that drives it always ends.
//!
//! The loop knows nothing about Postgres or HTTP: it talks to an [`LlmProvider`], a
//! [`ToolExecutor`] and a [`RunStore`], which tests replace.

use std::convert::Infallible;
use std::future::Future;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use serde_json::Value;
use tokio::sync::mpsc;
use uuid::Uuid;
use vantegrate_core_outbound::{
    LlmChunk, LlmError, LlmMessage, LlmProvider, LlmRequest, LlmToolCall, LlmToolDef,
};
use vantegrate_core_types::vantios::{
    VantiosEvent, VantiosToolStatus, VantiosToolTraceDto, VantiosVisualReportDto,
};

use super::pricing::{Price, cost_with_price};
use super::tools::tool_label;
use crate::vantios::{SseEvent, encode_sse};
use crate::vantios_prompt::estimate_tokens;

/// Rounds of tool calls before the model must answer.
pub const MAX_TOOL_ROUNDS: usize = 4;
pub const MAX_OUTPUT_TOKENS: u32 = 2048;
/// Appended to a partial answer of a cancelled run.
pub const CANCELLED_MARKER: &str = "[cancelado]";
/// Appended to a partial answer cut by an error.
pub const INTERRUPTED_MARKER: &str = "[interrumpido]";
/// Stored when the model finished without any text.
pub const EMPTY_ANSWER: &str = "No pude armar una respuesta. Probá de nuevo.";

const MAX_CONTENT_CHARS: usize = 19_000;
const MAX_TOOL_NAME_CHARS: usize = 64;
/// Characters of a tool result kept for diagnosis, and of its arguments when they are not JSON.
pub const MAX_DETAIL_RESULT_CHARS: usize = 4_000;
const MAX_DETAIL_ARGS_CHARS: usize = 4_000;
const FLUSH_EVERY: usize = 16;
const FLUSH_INTERVAL: Duration = Duration::from_millis(300);
/// How long the client has to take the terminal event once the run is over.
const TERMINAL_SEND_TIMEOUT: Duration = Duration::from_secs(2);
/// Events kept in memory when the database refuses them. Past this the run is stopped: the replay
/// would have a hole and the client is told so (`RUN_ERROR internal`, retryable).
const MAX_PENDING_EVENTS: usize = 2_000;

/// Where the SSE body reads from. Dropping the receiver is how a disconnect reaches the run.
pub type ClientTx = mpsc::Sender<Result<Bytes, Infallible>>;

/// What a tool hands back.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolOutput {
    pub status: VantiosToolStatus,
    /// Short Spanish line for the person ("8 documentos").
    pub summary: String,
    /// What the model reads: already field-filtered and wrapped as untrusted data.
    pub content: String,
    pub sources: Vec<String>,
    /// A write the person has to confirm before it runs (the tool only stored it).
    pub confirm: Option<Box<ConfirmRequest>>,
    /// Declarative visual report generated during this tool call (emitted via `VISUAL_REPORT` SSE).
    pub visual_report: Option<Box<VantiosVisualReportDto>>,
    /// Additional authorized tool definitions to activate for subsequent rounds of this turn.
    pub activate_tools: Vec<LlmToolDef>,
}

/// What `ACTION_CONFIRM_REQUIRED` carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfirmRequest {
    /// The proposal in parts, when it has them.
    pub card: Option<Box<vantegrate_core_types::vantios::VantiosCardDto>>,
    pub pending_action_id: String,
    pub tool: String,
    pub title: String,
    pub summary: String,
}

pub trait ToolExecutor: Send {
    fn execute(&mut self, tool: &str, args: &Value) -> impl Future<Output = ToolOutput> + Send;

    /// The arguments as they are kept for diagnosis. A tool whose arguments name fields says them
    /// by their key, so the rule of hidden fields sees what the tool itself understood.
    fn stored_arguments(
        &mut self,
        _tool: &str,
        args: &Value,
    ) -> impl Future<Output = Value> + Send {
        let args = args.clone();
        async move { args }
    }

    /// What to tell the model about a tool it asked for without being offered it, when there is
    /// more to say than that it cannot use it.
    fn refusal(&self, _tool: &str) -> Option<String> {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerCall {
    pub model: String,
    pub tokens_in: u64,
    pub tokens_cached: u64,
    pub tokens_out: u64,
    pub cost_micro_usd: i64,
}

/// What a tool call received and returned, kept apart from the user-facing trace so an
/// administrator can diagnose a turn (S27). Never sent to the client.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolCallDetail {
    pub call_id: String,
    pub tool: String,
    pub arguments: Value,
    /// What the model read, clipped to [`MAX_DETAIL_RESULT_CHARS`].
    pub result: String,
    pub result_truncated: bool,
}

/// Everything the store writes when the run ends, in one transaction.
#[derive(Debug, Clone, PartialEq)]
pub struct Finalized {
    pub message_id: Uuid,
    /// `None`: nothing to keep (an error before any text).
    pub content: Option<String>,
    pub trace: Vec<VantiosToolTraceDto>,
    pub ledger: Vec<LedgerCall>,
    pub tool_calls: Vec<ToolCallDetail>,
    pub visual_reports: Vec<VantiosVisualReportDto>,
}

#[derive(Debug)]
pub struct StoreFailed;

pub trait RunStore: Send {
    /// Appends the events to `ai_run_events` (their `seq` are final and monotonic).
    fn persist_events(
        &mut self,
        events: &[SseEvent],
    ) -> impl Future<Output = Result<(), StoreFailed>> + Send;

    fn finalize(&mut self, done: Finalized)
    -> impl Future<Output = Result<(), StoreFailed>> + Send;
}

pub struct RunInput {
    pub message_id: Uuid,
    pub model: String,
    /// What a call of `model` costs (catalogue price, else the built-in table's; S14).
    pub price: Price,
    /// System layers, the sliding window of past turns and the new user message.
    pub messages: Vec<LlmMessage>,
    pub tools: Vec<LlmToolDef>,
    /// Names the caller may run. A tool outside this list is refused, whatever the model says.
    pub catalog: Vec<String>,
    pub started: Instant,
    pub deadline: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Failure {
    code: &'static str,
    message: &'static str,
    retryable: bool,
}

/// The provider's stream ended without saying it was done: whatever it carried (text, tool calls
/// with possibly cut arguments) is not trusted.
const TRUNCATED: Failure = Failure {
    code: "provider_error",
    message: "El proveedor de IA cortó la respuesta. Probá de nuevo.",
    retryable: true,
};

/// Events could not be stored for so long that the replay of this run cannot be complete.
const REPLAY_INCOMPLETE: Failure = Failure {
    code: "internal",
    message: "No pudimos guardar el progreso de la respuesta. Probá de nuevo.",
    retryable: true,
};

const TIMED_OUT: Failure = Failure {
    code: "timeout",
    message: "VantiOS tardó demasiado en responder. Probá de nuevo.",
    retryable: true,
};

fn failure(error: &LlmError) -> Failure {
    match error {
        LlmError::RateLimited { .. } => Failure {
            code: "rate_limited",
            message: "El proveedor de IA está recibiendo muchas consultas. Probá de nuevo en unos segundos.",
            retryable: true,
        },
        LlmError::Timeout => TIMED_OUT,
        LlmError::Upstream { status } => Failure {
            code: "provider_error",
            message: "El proveedor de IA no pudo responder. Probá de nuevo en un momento.",
            retryable: *status >= 500,
        },
        LlmError::Malformed { .. } => Failure {
            code: "provider_error",
            message: "El proveedor de IA devolvió una respuesta inválida.",
            retryable: false,
        },
        LlmError::Unreachable => Failure {
            code: "provider_unreachable",
            message: "No pudimos comunicarnos con el proveedor de IA. Probá de nuevo.",
            retryable: true,
        },
        LlmError::NotConfigured => not_configured(),
    }
}

/// The terminal event of a run that cannot start because no provider is configured.
pub fn not_configured_event() -> VantiosEvent {
    run_error(&not_configured())
}

fn not_configured() -> Failure {
    Failure {
        code: "not_configured",
        message: "VantiOS todavía no está configurado en este entorno.",
        retryable: false,
    }
}

#[derive(Debug, PartialEq, Eq)]
enum End {
    Finished,
    Cancelled,
    Failed(Failure),
}

enum Guarded<T> {
    Done(T),
    Cancelled,
    TimedOut,
}

/// Runs `fut` unless the client goes away or the deadline passes first. Dropping `fut` is the
/// cancellation of whatever it holds (a model stream aborts its upstream request on drop).
async fn guarded<T>(tx: &ClientTx, deadline: Instant, fut: impl Future<Output = T>) -> Guarded<T> {
    tokio::select! {
        biased;
        () = tx.closed() => Guarded::Cancelled,
        () = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => Guarded::TimedOut,
        value = fut => Guarded::Done(value),
    }
}

fn millis(d: Duration) -> u32 {
    u32::try_from(d.as_millis()).unwrap_or(u32::MAX)
}

/// Writes each event to the client and, in batches, to the store. A text delta is persisted with
/// the next flush (count or time); every other event flushes at once.
struct Emitter<S> {
    tx: ClientTx,
    store: S,
    deadline: Instant,
    seq: i32,
    pending: Vec<SseEvent>,
    last_flush: Instant,
    client_gone: bool,
    /// Pending events passed [`MAX_PENDING_EVENTS`]: the replay of this run is incomplete.
    replay_incomplete: bool,
}

impl<S: RunStore> Emitter<S> {
    /// `false` once the client is gone (or too slow to keep up before the deadline).
    ///
    /// Anything but a text delta is stored BEFORE it is sent, so a client that reconnects after
    /// seeing it can always replay it. Deltas are sent first and stored with the next batch.
    async fn emit(&mut self, event: VantiosEvent) -> bool {
        self.emit_event(event, false).await
    }

    /// The last event of the run. It is not raced against the run deadline (which has usually
    /// passed by now): the client gets a short, fixed time to take it, and a client that already
    /// left is still seen through `closed()`.
    async fn emit_terminal(&mut self, event: VantiosEvent) -> bool {
        self.emit_event(event, true).await
    }

    async fn emit_event(&mut self, event: VantiosEvent, terminal: bool) -> bool {
        self.seq += 1;
        let is_delta = matches!(event, VantiosEvent::TextMessageDelta { .. });
        let sse = SseEvent::from_typed(self.seq, &event);
        let bytes = Bytes::from(encode_sse(std::slice::from_ref(&sse)));
        let flush_now = !is_delta
            || self.pending.len() + 1 >= FLUSH_EVERY
            || self.last_flush.elapsed() >= FLUSH_INTERVAL;
        self.pending.push(sse);
        if flush_now {
            self.flush().await;
        }
        if !self.client_gone {
            let delivered = if terminal {
                tokio::select! {
                    biased;
                    () = self.tx.closed() => false,
                    sent = tokio::time::timeout(TERMINAL_SEND_TIMEOUT, self.tx.send(Ok(bytes))) => {
                        matches!(sent, Ok(Ok(())))
                    }
                }
            } else {
                let sent = guarded(&self.tx, self.deadline, self.tx.send(Ok(bytes))).await;
                matches!(sent, Guarded::Done(Ok(())))
            };
            if !delivered {
                self.client_gone = true;
            }
        }
        !self.client_gone && !self.replay_incomplete
    }

    async fn flush(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        match self.store.persist_events(&self.pending).await {
            Ok(()) => self.pending.clear(),
            Err(StoreFailed) => {
                tracing::warn!(
                    pending = self.pending.len(),
                    "vantios: run events not persisted"
                );
                // Never dropped silently: the events stay queued (another flush may succeed) and
                // the run is told to stop, so the client hears that its replay is incomplete.
                if self.pending.len() > MAX_PENDING_EVENTS && !self.replay_incomplete {
                    self.replay_incomplete = true;
                    tracing::warn!("vantios: run stopped, its replay would be incomplete");
                }
            }
        }
        self.last_flush = Instant::now();
    }
}

#[derive(Default)]
struct RunState {
    text: String,
    trace: Vec<VantiosToolTraceDto>,
    ledger: Vec<LedgerCall>,
    details: Vec<ToolCallDetail>,
    ttft_ms: Option<u32>,
    tool_seq: u32,
    /// A write is waiting for the person: the model gets one more round to say so, with no tools.
    awaiting_confirmation: bool,
    visual_reports: Vec<VantiosVisualReportDto>,
    /// Tool definitions currently active in this turn; expands when `apps.enable_tools` runs.
    active_tools: Vec<LlmToolDef>,
}

fn message_chars(m: &LlmMessage) -> usize {
    match m {
        LlmMessage::System { content } | LlmMessage::User { content } => content.chars().count(),
        LlmMessage::Tool { content, .. } => content.chars().count(),
        LlmMessage::UserParts { content, parts } => {
            content.chars().count() + parts.iter().map(|p| p.approx_chars()).sum::<usize>()
        }
        LlmMessage::Assistant {
            content,
            tool_calls,
        } => {
            content.chars().count()
                + tool_calls
                    .iter()
                    .map(|c| c.arguments_json.chars().count())
                    .sum::<usize>()
        }
    }
}

fn estimated_input_tokens(messages: &[LlmMessage]) -> u64 {
    let chars: usize = messages.iter().map(message_chars).sum();
    u64::from(estimate_tokens(&"x".repeat(chars)))
}

fn ledger_call(
    model: &str,
    price: Price,
    tokens_in: u64,
    tokens_cached: u64,
    tokens_out: u64,
) -> LedgerCall {
    LedgerCall {
        model: model.to_string(),
        tokens_in,
        tokens_cached: tokens_cached.min(tokens_in),
        tokens_out,
        cost_micro_usd: cost_with_price(price, tokens_in, tokens_cached, tokens_out),
    }
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Runs the whole turn: model rounds, tools, finalization and the terminal event. Returns when the
/// run is over; it never leaves anything running behind it.
pub async fn drive<P, T, S>(provider: &P, tools: &mut T, store: S, tx: ClientTx, input: RunInput)
where
    P: LlmProvider + ?Sized,
    T: ToolExecutor,
    S: RunStore,
{
    let mut emitter = Emitter {
        tx,
        store,
        deadline: input.deadline,
        seq: 0,
        pending: Vec::new(),
        last_flush: Instant::now(),
        client_gone: false,
        replay_incomplete: false,
    };
    let mut state = RunState {
        active_tools: input.tools.clone(),
        ..RunState::default()
    };
    let end = run_loop(provider, tools, &mut emitter, &mut state, &input).await;
    finish(&mut emitter, state, end, &input).await;
}

async fn finish<S: RunStore>(
    emitter: &mut Emitter<S>,
    mut state: RunState,
    end: End,
    input: &RunInput,
) {
    let end = if emitter.replay_incomplete {
        End::Failed(REPLAY_INCOMPLETE)
    } else {
        end
    };
    let message_id = input.message_id.to_string();
    let content = match &end {
        End::Finished => {
            if state.text.trim().is_empty() {
                emitter
                    .emit(VantiosEvent::TextMessageDelta {
                        message_id: message_id.clone(),
                        delta: EMPTY_ANSWER.to_string(),
                    })
                    .await;
                state.text = EMPTY_ANSWER.to_string();
            }
            Some(clip(&state.text, MAX_CONTENT_CHARS))
        }
        End::Cancelled => Some(with_marker(&state.text, CANCELLED_MARKER)),
        End::Failed(_) if state.text.trim().is_empty() => None,
        End::Failed(_) => Some(with_marker(&state.text, INTERRUPTED_MARKER)),
    };
    let finalized = emitter
        .store
        .finalize(Finalized {
            message_id: input.message_id,
            content,
            trace: state.trace,
            ledger: state.ledger,
            tool_calls: state.details,
            visual_reports: state.visual_reports,
        })
        .await;
    let terminal = match (end, finalized) {
        (End::Finished, Ok(())) => VantiosEvent::RunFinished {
            message_id,
            model: input.model.clone(),
            latency_ms: millis(input.started.elapsed()),
            ttft_ms: state.ttft_ms,
        },
        (_, Err(StoreFailed)) => {
            tracing::warn!("vantios: run could not be finalized");
            run_error(&Failure {
                code: "internal",
                message: "No pudimos guardar la respuesta. Probá de nuevo.",
                retryable: true,
            })
        }
        (End::Cancelled, Ok(())) => run_error(&Failure {
            code: "cancelled",
            message: "Respuesta cancelada.",
            retryable: false,
        }),
        (End::Failed(f), Ok(())) => run_error(&f),
    };
    emitter.emit_terminal(terminal).await;
    emitter.flush().await;
}

fn run_error(f: &Failure) -> VantiosEvent {
    VantiosEvent::RunError {
        code: f.code.to_string(),
        message: f.message.to_string(),
        retryable: f.retryable,
    }
}

fn with_marker(text: &str, marker: &str) -> String {
    let text = clip(text.trim_end(), MAX_CONTENT_CHARS);
    if text.is_empty() {
        marker.to_string()
    } else {
        format!("{text}\n\n{marker}")
    }
}

struct RoundCall {
    id: String,
    name: String,
    arguments: String,
}

async fn run_loop<P, T, S>(
    provider: &P,
    tools: &mut T,
    emitter: &mut Emitter<S>,
    state: &mut RunState,
    input: &RunInput,
) -> End
where
    P: LlmProvider + ?Sized,
    T: ToolExecutor,
    S: RunStore,
{
    let message_id = input.message_id.to_string();
    let mut messages = input.messages.clone();
    for round in 0..=MAX_TOOL_ROUNDS {
        // The last round offers no tools: the model has to answer with what it has.
        let offered = if round < MAX_TOOL_ROUNDS && !state.awaiting_confirmation {
            state.active_tools.clone()
        } else {
            Vec::new()
        };
        let request = LlmRequest {
            model: input.model.clone(),
            messages: messages.clone(),
            tools: offered,
            max_output_tokens: MAX_OUTPUT_TOKENS,
        };
        let estimated_in = estimated_input_tokens(&messages);
        let mut stream =
            match guarded(&emitter.tx, input.deadline, provider.stream_chat(request)).await {
                Guarded::Done(Ok(stream)) => stream,
                Guarded::Done(Err(e)) => return End::Failed(failure(&e)),
                Guarded::Cancelled => return End::Cancelled,
                Guarded::TimedOut => return End::Failed(TIMED_OUT),
            };

        let mut round_text = String::new();
        let mut calls: Vec<RoundCall> = Vec::new();
        let mut usage: Option<(u64, u64, u64)> = None;
        let mut finished = false;
        let mut ended: Option<End> = None;
        loop {
            let chunk = match guarded(&emitter.tx, input.deadline, stream.next()).await {
                Guarded::Done(Some(Ok(chunk))) => chunk,
                Guarded::Done(Some(Err(e))) => {
                    ended = Some(End::Failed(failure(&e)));
                    break;
                }
                Guarded::Done(None) => break,
                Guarded::Cancelled => {
                    ended = Some(End::Cancelled);
                    break;
                }
                Guarded::TimedOut => {
                    ended = Some(End::Failed(TIMED_OUT));
                    break;
                }
            };
            match chunk {
                LlmChunk::TextDelta(delta) => {
                    if state.ttft_ms.is_none() {
                        state.ttft_ms = Some(millis(input.started.elapsed()));
                    }
                    state.text.push_str(&delta);
                    round_text.push_str(&delta);
                    let event = VantiosEvent::TextMessageDelta {
                        message_id: message_id.clone(),
                        delta,
                    };
                    if !emitter.emit(event).await {
                        ended = Some(End::Cancelled);
                        break;
                    }
                }
                LlmChunk::ToolCall {
                    id,
                    name,
                    arguments_json,
                } => calls.push(RoundCall {
                    id,
                    name,
                    arguments: arguments_json,
                }),
                LlmChunk::Usage {
                    input_tokens,
                    cached_tokens,
                    output_tokens,
                } => usage = Some((input_tokens, cached_tokens, output_tokens)),
                LlmChunk::Done { .. } => {
                    finished = true;
                    break;
                }
            }
        }
        // Dropping the stream aborts the upstream request, healthy or not.
        drop(stream);
        let (tokens_in, tokens_cached, tokens_out) = usage.unwrap_or_else(|| {
            (
                estimated_in,
                0,
                u64::from(estimate_tokens(&"x".repeat(round_text.chars().count()))),
            )
        });
        state.ledger.push(ledger_call(
            &input.model,
            input.price,
            tokens_in,
            tokens_cached,
            tokens_out,
        ));
        if let Some(end) = ended {
            return end;
        }
        // Nothing a stream that did not finish carried is acted on, tool calls least of all.
        if !finished {
            return End::Failed(TRUNCATED);
        }
        if calls.is_empty() || round == MAX_TOOL_ROUNDS || state.awaiting_confirmation {
            return End::Finished;
        }

        let mut named: Vec<(String, RoundCall)> = Vec::with_capacity(calls.len());
        for call in calls {
            state.tool_seq += 1;
            let call_id = format!("tc_{:02}", state.tool_seq);
            named.push((call_id, call));
        }
        messages.push(LlmMessage::Assistant {
            content: round_text,
            tool_calls: named
                .iter()
                .map(|(call_id, c)| LlmToolCall {
                    id: if c.id.is_empty() {
                        call_id.clone()
                    } else {
                        c.id.clone()
                    },
                    name: c.name.clone(),
                    arguments_json: c.arguments.clone(),
                })
                .collect(),
        });
        for (call_id, call) in named {
            let model_id = if call.id.is_empty() {
                call_id.clone()
            } else {
                call.id.clone()
            };
            match run_tool(tools, emitter, state, input, call_id, call).await {
                Ok(content) => messages.push(LlmMessage::Tool {
                    tool_call_id: model_id,
                    content,
                }),
                Err(end) => return end,
            }
        }
    }
    End::Finished
}

/// One tool call: `TOOL_CALL_START`, the execution (or the refusal), `TOOL_CALL_RESULT`, and the
/// trace entry. `Err` only when the run must stop (client gone, deadline).
async fn run_tool<T, S>(
    tools: &mut T,
    emitter: &mut Emitter<S>,
    state: &mut RunState,
    input: &RunInput,
    call_id: String,
    call: RoundCall,
) -> Result<String, End>
where
    T: ToolExecutor,
    S: RunStore,
{
    let allowed = input.catalog.contains(&call.name);
    let tool = clip(&call.name, MAX_TOOL_NAME_CHARS);
    let label = if allowed {
        tool_label(&call.name).to_string()
    } else {
        "Herramienta no disponible".to_string()
    };
    if !emitter
        .emit(VantiosEvent::ToolCallStart {
            call_id: call_id.clone(),
            tool: tool.clone(),
            label: label.clone(),
        })
        .await
    {
        return Err(End::Cancelled);
    }
    let started = Instant::now();
    let arguments: Value;
    let output = if !allowed {
        // Refused, but what the model tried to call is exactly what a diagnosis needs to see.
        arguments = kept_arguments(tools, &tool, &call.arguments).await;
        ToolOutput {
            status: VantiosToolStatus::Error,
            summary: "Esa herramienta no está disponible para tu usuario.".to_string(),
            content: tools.refusal(&tool).unwrap_or_else(|| "La herramienta pedida no existe o el usuario no tiene permiso para usarla. No se ejecutó.".to_string()),
            sources: Vec::new(),
            confirm: None,
            visual_report: None,
            activate_tools: Vec::new(),
        }
    } else {
        match parse_arguments(&call.arguments) {
            Err(output) => {
                arguments = kept_arguments(tools, &tool, &call.arguments).await;
                output
            }
            Ok(args) => {
                arguments = kept_arguments(tools, &tool, &call.arguments).await;
                match guarded(
                    &emitter.tx,
                    input.deadline,
                    tools.execute(&call.name, &args),
                )
                .await
                {
                    Guarded::Done(output) => output,
                    Guarded::Cancelled => return Err(End::Cancelled),
                    Guarded::TimedOut => return Err(End::Failed(TIMED_OUT)),
                }
            }
        }
    };
    let duration_ms = millis(started.elapsed());
    state.details.push(ToolCallDetail {
        call_id: call_id.clone(),
        tool: tool.clone(),
        arguments,
        result: clip(&output.content, MAX_DETAIL_RESULT_CHARS),
        result_truncated: output.content.chars().count() > MAX_DETAIL_RESULT_CHARS,
    });
    state.trace.push(VantiosToolTraceDto {
        call_id: call_id.clone(),
        tool,
        label,
        status: output.status,
        duration_ms,
        summary: output.summary.clone(),
        sources: if output.sources.is_empty() {
            None
        } else {
            Some(output.sources.clone())
        },
    });
    if output.status == VantiosToolStatus::Ok && !output.activate_tools.is_empty() {
        for def in output.activate_tools {
            if input.catalog.contains(&def.name)
                && !state.active_tools.iter().any(|t| t.name == def.name)
            {
                state.active_tools.push(def);
            }
        }
    }
    let mut result_sent = emitter
        .emit(VantiosEvent::ToolCallResult {
            call_id,
            status: output.status,
            duration_ms,
            summary: output.summary,
        })
        .await;
    if let Some(report) = output.visual_report {
        state.visual_reports.push((*report).clone());
        result_sent = emitter.emit(VantiosEvent::VisualReport { report }).await && result_sent;
    }
    if let Some(confirm) = output.confirm {
        state.awaiting_confirmation = true;
        // The pending action is already stored: its event is persisted for replay even when the
        // client left meanwhile (a gone client is not sent to, but the event is still stored).
        let ask_sent = emitter
            .emit(VantiosEvent::ActionConfirmRequired {
                pending_action_id: confirm.pending_action_id,
                tool: confirm.tool,
                title: confirm.title,
                summary: confirm.summary,
                card: confirm.card,
            })
            .await;
        if !(result_sent && ask_sent) {
            return Err(End::Cancelled);
        }
    } else if !result_sent {
        return Err(End::Cancelled);
    }
    Ok(output.content)
}

/// What is kept of the arguments a model wrote, parsed or not.
async fn kept_arguments<T: ToolExecutor>(tools: &mut T, tool: &str, raw: &str) -> Value {
    match parse_arguments(raw) {
        Ok(args) => detail_arguments(&tools.stored_arguments(tool, &args).await),
        Err(_) => {
            let text = Value::String(clip(raw, MAX_DETAIL_ARGS_CHARS));
            tools.stored_arguments(tool, &text).await
        }
    }
}

/// The arguments as they are kept for diagnosis: as given when small, else a clipped rendering.
fn detail_arguments(args: &Value) -> Value {
    let text = args.to_string();
    if text.chars().count() <= MAX_DETAIL_ARGS_CHARS {
        args.clone()
    } else {
        serde_json::json!({ "_truncated": clip(&text, MAX_DETAIL_ARGS_CHARS) })
    }
}

fn parse_arguments(raw: &str) -> Result<Value, ToolOutput> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(Value::Object(serde_json::Map::new()));
    }
    match serde_json::from_str::<Value>(raw) {
        Ok(value) if value.is_object() => Ok(value),
        _ => Err(ToolOutput {
            status: VantiosToolStatus::Error,
            summary: "La herramienta recibió argumentos inválidos.".to_string(),
            content: "Los argumentos no son un objeto JSON válido. Volvé a intentar con argumentos válidos.".to_string(),
            sources: Vec::new(),
            confirm: None,
            visual_report: None,
            activate_tools: Vec::new(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use vantegrate_core_outbound::FakeProvider;

    #[derive(Default)]
    struct Shared {
        events: Vec<SseEvent>,
        finalized: Option<Finalized>,
        executed: Vec<(String, Value)>,
    }

    #[derive(Clone, Default)]
    struct MemStore(Arc<Mutex<Shared>>);

    impl RunStore for MemStore {
        async fn persist_events(&mut self, events: &[SseEvent]) -> Result<(), StoreFailed> {
            self.0.lock().unwrap().events.extend_from_slice(events);
            Ok(())
        }

        async fn finalize(&mut self, done: Finalized) -> Result<(), StoreFailed> {
            self.0.lock().unwrap().finalized = Some(done);
            Ok(())
        }
    }

    struct Tools(Arc<Mutex<Shared>>);

    impl ToolExecutor for Tools {
        async fn execute(&mut self, tool: &str, args: &Value) -> ToolOutput {
            self.0
                .lock()
                .unwrap()
                .executed
                .push((tool.to_string(), args.clone()));
            ToolOutput {
                status: VantiosToolStatus::Ok,
                summary: "3 documentos".into(),
                content: "<<<DATO>>> ...".into(),
                sources: vec!["Documentos de Arconte".into()],
                confirm: None,
                visual_report: None,
                activate_tools: Vec::new(),
            }
        }
    }

    fn input(catalog: &[&str]) -> RunInput {
        let now = Instant::now();
        RunInput {
            message_id: Uuid::now_v7(),
            model: "google/gemini-2.5-flash".into(),
            price: crate::vantios::pricing::price_of("google/gemini-2.5-flash"),
            messages: vec![
                LlmMessage::System {
                    content: "sistema".into(),
                },
                LlmMessage::User {
                    content: "hola".into(),
                },
            ],
            tools: catalog
                .iter()
                .map(|n| LlmToolDef {
                    name: (*n).into(),
                    description: String::new(),
                    parameters: serde_json::json!({"type": "object"}),
                })
                .collect(),
            catalog: catalog.iter().map(|n| (*n).to_string()).collect(),
            started: now,
            deadline: now + Duration::from_secs(10),
        }
    }

    fn text(t: &str) -> LlmChunk {
        LlmChunk::TextDelta(t.into())
    }

    fn usage(i: u64, c: u64, o: u64) -> LlmChunk {
        LlmChunk::Usage {
            input_tokens: i,
            cached_tokens: c,
            output_tokens: o,
        }
    }

    fn done() -> LlmChunk {
        LlmChunk::Done {
            finish_reason: "stop".into(),
        }
    }

    fn call(id: &str, name: &str, args: &str) -> LlmChunk {
        LlmChunk::ToolCall {
            id: id.into(),
            name: name.into(),
            arguments_json: args.into(),
        }
    }

    /// Runs a turn to the end with a client that reads everything.
    async fn run(provider: &FakeProvider, catalog: &[&str]) -> (Shared, Vec<String>, MemStore) {
        let store = MemStore::default();
        let mut tools = Tools(store.0.clone());
        let (tx, mut rx) = mpsc::channel::<Result<Bytes, Infallible>>(64);
        let reader = tokio::spawn(async move {
            let mut wire = Vec::new();
            while let Some(Ok(bytes)) = rx.recv().await {
                wire.push(String::from_utf8(bytes.to_vec()).unwrap());
            }
            wire
        });
        drive(provider, &mut tools, store.clone(), tx, input(catalog)).await;
        let wire = reader.await.unwrap();
        let shared = std::mem::take(&mut *store.0.lock().unwrap());
        (shared, wire, store)
    }

    fn names(shared: &Shared) -> Vec<&str> {
        shared.events.iter().map(|e| e.event.as_str()).collect()
    }

    #[tokio::test]
    async fn a_turn_streams_start_result_deltas_finished_with_monotonic_ids_and_persists_them() {
        let provider = FakeProvider::new(vec![
            Ok(vec![
                Ok(call("c1", "arconte.list_docs", "{}")),
                Ok(usage(1000, 400, 20)),
                Ok(done()),
            ]),
            Ok(vec![
                Ok(text("Hay ")),
                Ok(text("3 documentos.")),
                Ok(usage(1500, 900, 30)),
                Ok(done()),
            ]),
        ]);
        let (shared, wire, _) = run(&provider, &["arconte.list_docs"]).await;
        assert_eq!(
            names(&shared),
            [
                "TOOL_CALL_START",
                "TOOL_CALL_RESULT",
                "TEXT_MESSAGE_DELTA",
                "TEXT_MESSAGE_DELTA",
                "RUN_FINISHED"
            ]
        );
        let seqs: Vec<i32> = shared.events.iter().map(|e| e.seq).collect();
        assert_eq!(seqs, [1, 2, 3, 4, 5]);
        assert_eq!(wire.len(), 5, "what the client read is what was persisted");
        assert!(wire[0].starts_with("id: 1\nevent: TOOL_CALL_START\n"));
        assert_eq!(
            shared.events[0].data["label"],
            "Revisando documentos de Arconte..."
        );
        assert_eq!(shared.events[1].data["status"], "ok");
        assert_eq!(shared.events[1].data["summary"], "3 documentos");
        assert_eq!(
            shared.events[0].data["call_id"],
            shared.events[1].data["call_id"]
        );
        let finished = &shared.events[4].data;
        assert_eq!(finished["model"], "google/gemini-2.5-flash");
        assert!(finished["ttft_ms"].is_u64(), "{finished}");
        let done = shared.finalized.unwrap();
        assert_eq!(done.content.as_deref(), Some("Hay 3 documentos."));
        assert_eq!(done.trace.len(), 1);
        assert_eq!(done.trace[0].tool, "arconte.list_docs");
        assert_eq!(
            done.trace[0].sources.as_deref(),
            Some(&["Documentos de Arconte".to_string()][..])
        );
        assert_eq!(done.ledger.len(), 2, "one ledger row per model call");
        // 600 fresh * 0.30 + 400 cached * 0.03 + 20 out * 2.50 = 180 + 12 + 50
        assert_eq!(done.ledger[0].cost_micro_usd, 242);
        assert_eq!(done.ledger[0].tokens_cached, 400);
        assert_eq!(
            shared.events[2].data["message_id"],
            shared.events[4].data["message_id"]
        );
        assert_eq!(
            shared.events[4].data["message_id"],
            done.message_id.to_string()
        );
    }

    #[tokio::test]
    async fn every_tool_call_leaves_its_arguments_and_clipped_result_for_diagnosis() {
        let provider = FakeProvider::new(vec![
            Ok(vec![
                Ok(call("c1", "nav.get_menu", r#"{"app":"arconte"}"#)),
                Ok(call("c2", "records.delete", r#"{"id":"x"}"#)),
                Ok(call("c3", "nav.get_menu", "no es json")),
                Ok(done()),
            ]),
            Ok(vec![Ok(text("Listo.")), Ok(done())]),
        ]);
        let (shared, _, _) = run(&provider, &["nav.get_menu"]).await;
        let done = shared.finalized.unwrap();
        let by_id = |n: usize| &done.tool_calls[n];
        // What the model asked for and what the tool gave back, as the model read it.
        assert_eq!(by_id(0).tool, "nav.get_menu");
        assert_eq!(by_id(0).arguments, serde_json::json!({"app": "arconte"}));
        assert_eq!(by_id(0).result, "<<<DATO>>> ...");
        assert!(!by_id(0).result_truncated);
        // A tool outside the catalogue is recorded as refused, with its arguments.
        assert_eq!(by_id(1).arguments, serde_json::json!({"id": "x"}));
        assert!(by_id(1).result.contains("No se ejecutó"));
        // Arguments that are not JSON are kept as the text the model sent.
        assert_eq!(by_id(2).arguments, Value::String("no es json".into()));
        assert_eq!(
            done.tool_calls.len(),
            done.trace.len(),
            "one detail per trace entry"
        );
    }

    #[test]
    fn a_long_result_or_long_arguments_are_clipped_for_diagnosis() {
        let big = serde_json::json!({ "q": "x".repeat(MAX_DETAIL_RESULT_CHARS + 10) });
        let kept = detail_arguments(&big);
        assert!(kept.get("_truncated").is_some(), "{kept}");
        let small = serde_json::json!({ "q": "ok" });
        assert_eq!(detail_arguments(&small), small);
    }

    #[tokio::test]
    async fn a_tool_outside_the_catalog_is_refused_and_never_executed() {
        let provider = FakeProvider::new(vec![
            Ok(vec![
                Ok(call("c1", "records.delete", r#"{"id":"x"}"#)),
                Ok(done()),
            ]),
            Ok(vec![Ok(text("No puedo.")), Ok(done())]),
        ]);
        let (shared, _, _) = run(&provider, &["nav.get_menu"]).await;
        assert!(shared.executed.is_empty(), "{:?}", shared.executed);
        assert_eq!(shared.events[1].event, "TOOL_CALL_RESULT");
        assert_eq!(shared.events[1].data["status"], "error");
        let done = shared.finalized.unwrap();
        assert_eq!(done.trace[0].status, VantiosToolStatus::Error);
        let requests = provider.requests();
        let tool_msg = requests[1]
            .messages
            .iter()
            .find_map(|m| match m {
                LlmMessage::Tool { content, .. } => Some(content.clone()),
                _ => None,
            })
            .unwrap();
        assert!(tool_msg.contains("No se ejecutó"), "{tool_msg}");
    }

    #[tokio::test]
    async fn invalid_arguments_are_an_error_result_and_the_tool_does_not_run() {
        let provider = FakeProvider::new(vec![
            Ok(vec![Ok(call("c1", "nav.get_menu", "[1,2")), Ok(done())]),
            Ok(vec![Ok(text("ok")), Ok(done())]),
        ]);
        let (shared, _, _) = run(&provider, &["nav.get_menu"]).await;
        assert!(shared.executed.is_empty());
        assert_eq!(shared.events[1].data["status"], "error");
    }

    #[tokio::test]
    async fn after_four_tool_rounds_the_model_gets_no_tools_and_must_answer() {
        let mut scripts = Vec::new();
        for i in 0..4 {
            scripts.push(Ok(vec![
                Ok(call(&format!("c{i}"), "nav.get_menu", "{}")),
                Ok(done()),
            ]));
        }
        // A fifth call that insists on a tool: it is ignored, the run ends with what it has.
        scripts.push(Ok(vec![
            Ok(text("Listo.")),
            Ok(call("c9", "nav.get_menu", "{}")),
            Ok(done()),
        ]));
        let provider = FakeProvider::new(scripts);
        let (shared, _, _) = run(&provider, &["nav.get_menu"]).await;
        let requests = provider.requests();
        assert_eq!(requests.len(), 5);
        assert!(requests[..4].iter().all(|r| r.tools.len() == 1));
        assert!(requests[4].tools.is_empty());
        assert_eq!(shared.executed.len(), 4);
        assert_eq!(names(&shared).last(), Some(&"RUN_FINISHED"));
        assert_eq!(shared.finalized.unwrap().content.as_deref(), Some("Listo."));
    }

    #[tokio::test]
    async fn a_provider_rate_limit_is_a_retryable_run_error_and_nothing_is_kept() {
        let provider = FakeProvider::new(vec![Err(LlmError::RateLimited { retry_after: None })]);
        let (shared, wire, _) = run(&provider, &[]).await;
        assert_eq!(names(&shared), ["RUN_ERROR"]);
        let data = &shared.events[0].data;
        assert_eq!(data["code"], "rate_limited");
        assert_eq!(data["retryable"], true);
        assert!(data["message"].as_str().unwrap().contains("proveedor"));
        assert!(wire[0].contains("event: RUN_ERROR"));
        let done = shared.finalized.unwrap();
        assert_eq!(done.content, None);
        assert!(done.ledger.is_empty(), "no model call was made");
    }

    #[tokio::test]
    async fn a_mid_stream_failure_keeps_the_partial_answer_and_charges_the_call() {
        let provider = FakeProvider::new(vec![Ok(vec![
            Ok(text("Empecé")),
            Err(LlmError::Upstream { status: 502 }),
        ])]);
        let (shared, _, _) = run(&provider, &[]).await;
        assert_eq!(names(&shared), ["TEXT_MESSAGE_DELTA", "RUN_ERROR"]);
        assert_eq!(shared.events[1].data["retryable"], true);
        let done = shared.finalized.unwrap();
        assert_eq!(done.content.as_deref(), Some("Empecé\n\n[interrumpido]"));
        assert_eq!(done.ledger.len(), 1);
        assert!(
            done.ledger[0].tokens_in > 0,
            "estimated when the provider sent no usage"
        );
    }

    #[tokio::test]
    async fn a_client_that_disconnects_cancels_the_model_stream_and_the_partial_text_is_kept() {
        let provider = FakeProvider::hanging(vec![text("Hola"), text(" parcial")]);
        let store = MemStore::default();
        let mut tools = Tools(store.0.clone());
        let (tx, mut rx) = mpsc::channel::<Result<Bytes, Infallible>>(64);
        let run_store = store.clone();
        let handle = tokio::spawn(async move {
            drive(&provider, &mut tools, run_store, tx, input(&[])).await;
            provider
        });
        // Read the first delta, then hang up like a closed tab.
        let first = rx.recv().await.unwrap().unwrap();
        assert!(
            String::from_utf8(first.to_vec())
                .unwrap()
                .contains("TEXT_MESSAGE_DELTA")
        );
        drop(rx);
        let provider = tokio::time::timeout(Duration::from_secs(5), handle)
            .await
            .expect("the run ends once the client is gone")
            .unwrap();
        assert_eq!(provider.requests().len(), 1);
        let shared = std::mem::take(&mut *store.0.lock().unwrap());
        let done = shared.finalized.unwrap();
        let content = done.content.unwrap();
        assert!(content.starts_with("Hola"), "{content}");
        assert!(content.ends_with("\n\n[cancelado]"), "{content}");
        assert_eq!(done.ledger.len(), 1);
        let last = shared.events.last().unwrap();
        assert_eq!(last.event, "RUN_ERROR");
        assert_eq!(last.data["code"], "cancelled");
        assert_eq!(last.data["retryable"], false);
        let seqs: Vec<i32> = shared.events.iter().map(|e| e.seq).collect();
        assert!(seqs.windows(2).all(|w| w[1] == w[0] + 1), "{seqs:?}");
    }

    #[tokio::test]
    async fn a_run_that_hits_its_deadline_ends_with_a_retryable_timeout() {
        let provider = FakeProvider::hanging(vec![text("x")]);
        let store = MemStore::default();
        let mut tools = Tools(store.0.clone());
        let (tx, mut rx) = mpsc::channel::<Result<Bytes, Infallible>>(64);
        let mut short = input(&[]);
        short.deadline = Instant::now() + Duration::from_millis(150);
        drive(&provider, &mut tools, store.clone(), tx, short).await;
        let mut frames = Vec::new();
        while let Ok(frame) = rx.try_recv() {
            frames.push(String::from_utf8(frame.unwrap().to_vec()).unwrap());
        }
        let shared = std::mem::take(&mut *store.0.lock().unwrap());
        let last = shared.events.last().unwrap();
        assert_eq!(last.data["code"], "timeout");
        assert_eq!(last.data["retryable"], true);
        // The live client is told too, not only the replay.
        let wire = frames.last().expect("the client received frames");
        assert!(wire.contains("event: RUN_ERROR"), "{wire}");
        assert!(wire.contains("\"code\":\"timeout\""), "{wire}");
    }

    struct Proposing;

    impl ToolExecutor for Proposing {
        async fn execute(&mut self, _tool: &str, _args: &Value) -> ToolOutput {
            ToolOutput {
                status: VantiosToolStatus::Ok,
                summary: "Esperando tu confirmación".into(),
                content: "NO se ejecutó".into(),
                sources: Vec::new(),
                confirm: Some(Box::new(ConfirmRequest {
                    pending_action_id: "p-1".into(),
                    tool: "arconte.approve_doc".into(),
                    title: "Aprobar DOC-1".into(),
                    summary: "Norte · $ 1,00".into(),
                    card: None,
                })),
                visual_report: None,
                activate_tools: Vec::new(),
            }
        }
    }

    #[tokio::test]
    async fn a_proposed_write_asks_for_confirmation_and_the_model_only_gets_to_say_so() {
        let provider = FakeProvider::new(vec![
            Ok(vec![
                Ok(call("c1", "arconte.approve_doc", "{}")),
                Ok(usage(1, 0, 1)),
                Ok(done()),
            ]),
            Ok(vec![
                Ok(text("Confirmalo en pantalla.")),
                Ok(usage(1, 0, 1)),
                Ok(done()),
            ]),
            Ok(vec![
                Ok(call("c2", "arconte.approve_doc", "{}")),
                Ok(done()),
            ]),
        ]);
        let store = MemStore::default();
        let (tx, mut rx) = mpsc::channel::<Result<Bytes, Infallible>>(64);
        drive(
            &provider,
            &mut Proposing,
            store.clone(),
            tx,
            input(&["arconte.approve_doc"]),
        )
        .await;
        while rx.try_recv().is_ok() {}
        let shared = std::mem::take(&mut *store.0.lock().unwrap());
        assert_eq!(
            names(&shared),
            [
                "TOOL_CALL_START",
                "TOOL_CALL_RESULT",
                "ACTION_CONFIRM_REQUIRED",
                "TEXT_MESSAGE_DELTA",
                "RUN_FINISHED"
            ]
        );
        let ask = &shared.events[2].data;
        assert_eq!(ask["pending_action_id"], "p-1");
        assert_eq!(ask["title"], "Aprobar DOC-1");
        let requests = provider.requests();
        assert_eq!(requests.len(), 2, "no round after the answer");
        assert!(requests[1].tools.is_empty());
    }

    #[tokio::test]
    async fn a_model_that_finishes_without_text_still_leaves_an_answer() {
        let provider = FakeProvider::with_chunks(vec![done()]);
        let (shared, _, _) = run(&provider, &[]).await;
        assert_eq!(names(&shared), ["TEXT_MESSAGE_DELTA", "RUN_FINISHED"]);
        assert_eq!(
            shared.finalized.unwrap().content.as_deref(),
            Some(EMPTY_ANSWER)
        );
    }

    #[tokio::test]
    async fn a_stream_cut_after_tool_calls_does_not_execute_them_and_is_a_retryable_error() {
        // The calls arrived but the provider never said it was done: their arguments may be cut.
        let provider = FakeProvider::new(vec![Ok(vec![
            Ok(call("c1", "arconte.list_docs", "{}")),
            Ok(usage(10, 0, 2)),
        ])]);
        let (shared, _, _) = run(&provider, &["arconte.list_docs"]).await;
        assert!(shared.executed.is_empty(), "{:?}", shared.executed);
        assert_eq!(names(&shared), ["RUN_ERROR"]);
        let data = &shared.events[0].data;
        assert_eq!(data["code"], "provider_error");
        assert_eq!(data["retryable"], true);
        assert_eq!(provider.requests().len(), 1, "no second round");
        let done = shared.finalized.unwrap();
        assert!(done.trace.is_empty());
        assert_eq!(done.ledger.len(), 1, "the call that was made is charged");
    }

    #[tokio::test]
    async fn a_text_stream_cut_without_done_is_a_retryable_provider_error() {
        let provider = FakeProvider::new(vec![Ok(vec![Ok(text("Hola"))])]);
        let (shared, _, _) = run(&provider, &[]).await;
        assert_eq!(names(&shared), ["TEXT_MESSAGE_DELTA", "RUN_ERROR"]);
        assert_eq!(shared.events[1].data["code"], "provider_error");
        assert_eq!(shared.events[1].data["retryable"], true);
        assert_eq!(
            shared.finalized.unwrap().content.as_deref(),
            Some("Hola\n\n[interrumpido]")
        );
    }

    /// A store whose event writes always fail; it counts what it was asked to write.
    #[derive(Clone, Default)]
    struct BrokenEvents(Arc<Mutex<Shared>>);

    impl RunStore for BrokenEvents {
        async fn persist_events(&mut self, _events: &[SseEvent]) -> Result<(), StoreFailed> {
            Err(StoreFailed)
        }

        async fn finalize(&mut self, done: Finalized) -> Result<(), StoreFailed> {
            self.0.lock().unwrap().finalized = Some(done);
            Ok(())
        }
    }

    #[tokio::test]
    async fn events_that_keep_failing_to_persist_end_the_run_with_a_retryable_internal_error() {
        let mut chunks: Vec<LlmChunk> = (0..MAX_PENDING_EVENTS + 50).map(|_| text("x")).collect();
        chunks.push(done());
        let provider = FakeProvider::with_chunks(chunks);
        let store = BrokenEvents::default();
        let mut tools = Tools(store.0.clone());
        let (tx, mut rx) = mpsc::channel::<Result<Bytes, Infallible>>(8192);
        drive(&provider, &mut tools, store.clone(), tx, input(&[])).await;
        let mut frames = Vec::new();
        while let Ok(frame) = rx.try_recv() {
            frames.push(String::from_utf8(frame.unwrap().to_vec()).unwrap());
        }
        // The live client is told the replay is incomplete instead of a clean finish.
        let last = frames.last().expect("frames");
        assert!(last.contains("event: RUN_ERROR"), "{last}");
        assert!(last.contains("\"code\":\"internal\""), "{last}");
        assert!(last.contains("\"retryable\":true"), "{last}");
        assert!(
            !frames.iter().any(|f| f.contains("RUN_FINISHED")),
            "never a clean finish"
        );
        assert!(
            frames.len() < MAX_PENDING_EVENTS + 50,
            "the run stopped streaming once the replay could not be kept"
        );
    }

    #[tokio::test]
    async fn a_confirmation_is_persisted_even_when_the_client_left_before_it() {
        // The write was stored; the client hangs up while the tool runs. Replay must still have the
        // ACTION_CONFIRM_REQUIRED that points at the pending action.
        struct LeavingAfterProposal(Option<mpsc::Receiver<Result<Bytes, Infallible>>>);
        impl ToolExecutor for LeavingAfterProposal {
            async fn execute(&mut self, tool: &str, args: &Value) -> ToolOutput {
                drop(self.0.take());
                Proposing.execute(tool, args).await
            }
        }
        let provider = FakeProvider::new(vec![Ok(vec![
            Ok(call("c1", "arconte.approve_doc", "{}")),
            Ok(done()),
        ])]);
        let store = MemStore::default();
        let (tx, rx) = mpsc::channel::<Result<Bytes, Infallible>>(64);
        let mut tools = LeavingAfterProposal(Some(rx));
        drive(
            &provider,
            &mut tools,
            store.clone(),
            tx,
            input(&["arconte.approve_doc"]),
        )
        .await;
        let shared = std::mem::take(&mut *store.0.lock().unwrap());
        assert!(
            names(&shared).contains(&"ACTION_CONFIRM_REQUIRED"),
            "{:?}",
            names(&shared)
        );
    }

    #[tokio::test]
    async fn visual_report_tool_emits_sse_and_persists_in_finalized() {
        struct Reporting;
        impl ToolExecutor for Reporting {
            async fn execute(&mut self, _tool: &str, _args: &Value) -> ToolOutput {
                ToolOutput {
                    status: VantiosToolStatus::Ok,
                    summary: "Compras por mes".into(),
                    content: "<<<DATO>>> ok".into(),
                    sources: vec!["Análisis de Arconte".into()],
                    confirm: None,
                    visual_report: Some(Box::new(VantiosVisualReportDto {
                        id: "rep-1".into(),
                        app_slug: "arconte".into(),
                        title: "Compras por mes".into(),
                        period_label: "Últimos 90 días".into(),
                        currency: "ARS".into(),
                        document_count: 12,
                        chart_type: "bar_line".into(),
                        view_mode: Some("full_report".into()),
                        sample_warning: None,
                        kpis: vec![],
                        primary_series: vec![],
                        breakdown_label: "Proveedor".into(),
                        breakdown: vec![],
                        refresh_query: vantegrate_core_types::vantios::VantiosVisualQuerySpecDto {
                            source: "arconte".into(),
                            group_by: "supplier".into(),
                            days: Some(90),
                            months: None,
                            from: None,
                            to: None,
                            status: None,
                            supplier: None,
                            currency: None,
                            chart_type: Some("bar_line".into()),
                            view_mode: Some("full_report".into()),
                            limit: Some(20),
                        },
                        generated_at: "2026-12-16T12:00:00+00:00".into(),
                    })),
                    activate_tools: Vec::new(),
                }
            }
        }
        let provider = FakeProvider::new(vec![
            Ok(vec![
                Ok(call(
                    "c1",
                    "ui.render_stats",
                    "{\"source\":\"arconte\",\"group_by\":\"supplier\"}",
                )),
                Ok(usage(1, 0, 1)),
                Ok(done()),
            ]),
            Ok(vec![
                Ok(text("Acá tenés el gráfico.")),
                Ok(usage(1, 0, 1)),
                Ok(done()),
            ]),
        ]);
        let store = MemStore::default();
        let (tx, mut rx) = mpsc::channel::<Result<Bytes, Infallible>>(64);
        drive(
            &provider,
            &mut Reporting,
            store.clone(),
            tx,
            input(&["ui.render_stats"]),
        )
        .await;
        while rx.try_recv().is_ok() {}
        let shared = std::mem::take(&mut *store.0.lock().unwrap());
        assert_eq!(
            names(&shared),
            [
                "TOOL_CALL_START",
                "TOOL_CALL_RESULT",
                "VISUAL_REPORT",
                "TEXT_MESSAGE_DELTA",
                "RUN_FINISHED"
            ]
        );
        let done = shared.finalized.expect("finalized");
        assert_eq!(done.visual_reports.len(), 1);
        assert_eq!(done.visual_reports[0].id, "rep-1");
    }

    #[tokio::test]
    async fn enabling_a_toolset_adds_authorized_definitions_to_next_round_and_blocks_unauthorized()
    {
        struct Enabling;
        impl ToolExecutor for Enabling {
            async fn execute(&mut self, tool: &str, _args: &Value) -> ToolOutput {
                if tool == "apps.enable_tools" {
                    return ToolOutput {
                        status: VantiosToolStatus::Ok,
                        summary: "Sellium habilitado".into(),
                        content: "<<<DATO>>> ok".into(),
                        sources: Vec::new(),
                        confirm: None,
                        visual_report: None,
                        activate_tools: vec![
                            LlmToolDef {
                                name: "sellium.panel".into(),
                                description: String::new(),
                                parameters: serde_json::json!({"type": "object"}),
                            },
                            LlmToolDef {
                                name: "users.list".into(),
                                description: String::new(),
                                parameters: serde_json::json!({"type": "object"}),
                            },
                        ],
                    };
                }
                ToolOutput {
                    status: VantiosToolStatus::Ok,
                    summary: "Panel leído".into(),
                    content: "<<<DATO>>> panel".into(),
                    sources: Vec::new(),
                    confirm: None,
                    visual_report: None,
                    activate_tools: Vec::new(),
                }
            }
        }
        let provider = FakeProvider::new(vec![
            Ok(vec![
                Ok(call("c1", "apps.enable_tools", r#"{"toolset":"sellium"}"#)),
                Ok(done()),
            ]),
            Ok(vec![Ok(call("c2", "sellium.panel", "{}")), Ok(done())]),
            Ok(vec![Ok(text("Listo.")), Ok(done())]),
        ]);
        let store = MemStore::default();
        let (tx, mut rx) = mpsc::channel::<Result<Bytes, Infallible>>(64);
        let mut run_input = input(&["nav.get_menu", "apps.enable_tools"]);
        // Only `sellium.panel` is authorized in the catalog; `users.list` must be filtered out.
        run_input.catalog.push("sellium.panel".into());
        drive(&provider, &mut Enabling, store.clone(), tx, run_input).await;
        while rx.try_recv().is_ok() {}
        let requests = provider.requests();
        assert_eq!(requests.len(), 3);
        let r0_tools: Vec<&str> = requests[0].tools.iter().map(|t| t.name.as_str()).collect();
        let r1_tools: Vec<&str> = requests[1].tools.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(r0_tools, ["nav.get_menu", "apps.enable_tools"]);
        assert_eq!(
            r1_tools,
            ["nav.get_menu", "apps.enable_tools", "sellium.panel"],
            "appends authorized tool after initial tools to preserve prompt cache prefix"
        );
        let shared = std::mem::take(&mut *store.0.lock().unwrap());
        assert_eq!(shared.finalized.unwrap().content.as_deref(), Some("Listo."));
    }
}
