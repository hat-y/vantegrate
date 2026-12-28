//! Bot job of the chat hub (T63, S36, ADR-0001 D55). The Meta webhook enqueues one DEBOUNCED job
//! per conversation on the `chat.bot` queue (the TS batcher's window, D44); this handler runs it:
//!
//! 1. drop the job when a human has the conversation (HITL or needs-human), without calling n8n;
//! 2. one n8n call with the contract the dapsa parent flow takes (see [`bot_request`]);
//! 3. read the reply (see [`parse_bot_reply`]); a human that took the conversation while n8n was
//!    thinking wins: the reply is dropped;
//! 4. store every reply as a `bot` message with its pending outbox row (T66 delivers) in ONE
//!    transaction, and when n8n asks for a human set `needs_human` + an `InterventionRequest`.
//!
//! Any error (n8n down, 5xx, timeout, store) is returned to the runner, which retries with
//! backoff (after the last attempt a person takes the conversation); delivery is at-least-once, so a retry after a lost answer can call n8n again.

use std::sync::Arc;

use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;
use vantegrate_core_auth::turn_pass;
use vantegrate_core_jobs::{JobContext, JobError, JobRunner};
use vantegrate_core_outbound::{Outbound, reply_text};
use vantegrate_core_store::chat::{ChatConversation, MessageSource, NewMessage};
use vantegrate_core_store::jobs::{DebounceMode, DebouncedItem};
use vantegrate_core_store::{Store, StoreError, TenantContext, TenantTx};
use vantegrate_core_types::chat::MAX_MESSAGE_CHARS;

use crate::agent_auth;
use crate::ai_ledger;
use crate::app::AppState;
use crate::chat_assistant;
use crate::config::Secret;
use crate::error::ApiError;
use crate::permission_sets::internal;

pub const BOT_QUEUE: &str = "chat.bot";
/// Most inbound messages one bot call carries; a fuller burst becomes the next call.
pub const BOT_MAX_BATCH: i32 = 20;
/// Runner attempts (n8n or store failures) before the job is dead.
pub const BOT_MAX_ATTEMPTS: i32 = 5;
/// Name shown on bot messages (TS `bridge.writer.ts`).
pub const BOT_DISPLAY_NAME: &str = "AI Agent";
/// Longest reason kept for a needs-human request.
const MAX_REASON_CHARS: usize = 2000;
const DEFAULT_REASON: &str = "El agente solicitó intervención humana";
/// Why a chat of a line attended only by people waits (S30). It also marks which waits end when
/// the customer moves to a line the assistant answers.
const PEOPLE_REASON: &str = "Este canal lo atienden solo personas";

/// Registers the chat bot handler on the runner.
pub fn register(runner: JobRunner, outbound: Outbound, turns: Arc<TurnSettings>) -> JobRunner {
    runner.register(BOT_QUEUE, move |ctx| {
        let outbound = outbound.clone();
        let turns = turns.clone();
        async move { answer(ctx, outbound, &turns).await }
    })
}

/// What a bot call needs to let the flow call back.
pub struct TurnSettings {
    /// The server's secret, from which the turn pass key is derived.
    pub secret: Secret,
    /// Where each company's addresses live, with `{slug}`.
    pub public_url_template: String,
}

/// What the bot said: reply texts in order, and a reason when it wants a human.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BotReply {
    pub texts: Vec<String>,
    pub needs_human: Option<String>,
}

/// The n8n answer: a JSON object (or an array whose first object counts). `replies`: array of
/// strings, each one message; otherwise the single text of `output` / `text` / `message` (the TS
/// chat-trigger unwrapping). `needsHuman: true` asks for a person; `needsHumanReason` (or
/// `errorSummary`) is the reason shown in the thread. Empty texts are dropped; no usable body is
/// "nothing to say".
pub fn parse_bot_reply(body: Option<&Value>) -> BotReply {
    let Some(body) = body else {
        return BotReply::default();
    };
    let object = match body {
        Value::Array(items) => items.iter().find(|i| i.is_object()),
        other => Some(other),
    };
    let Some(Value::Object(map)) = object else {
        return BotReply::default();
    };
    let clean = |s: &str| {
        let t: String = s.trim().chars().take(MAX_MESSAGE_CHARS).collect();
        (!t.is_empty()).then_some(t)
    };
    let texts = match map.get("replies").and_then(Value::as_array) {
        Some(list) => list
            .iter()
            .filter_map(Value::as_str)
            .filter_map(clean)
            .collect(),
        None => clean(&reply_text(object.unwrap_or(&Value::Null)))
            .into_iter()
            .collect(),
    };
    let needs_human = (map.get("needsHuman") == Some(&Value::Bool(true))).then(|| {
        ["needsHumanReason", "errorSummary"]
            .iter()
            .filter_map(|k| map.get(*k).and_then(Value::as_str))
            .find_map(|s| {
                let t: String = s.trim().chars().take(MAX_REASON_CHARS).collect();
                (!t.is_empty()).then_some(t)
            })
            .unwrap_or_else(|| DEFAULT_REASON.to_string())
    });
    BotReply { texts, needs_human }
}

/// The body posted to n8n, the inputs of the dapsa parent workflow (`WF-selliumwork-parent`:
/// `waId`, `displayName`, `wamids[]`, `userMsg`, `adjuntos[]`, `businessPhoneNumberId`) plus the
/// hub's own ids. `userMsg` joins the burst with a single `\n` (what the dapsa receiver sends; its
/// loop detector reads `[image]`-style lines with a multiline regex). `adjuntos` is always empty:
/// media is not downloaded by the hub yet. `entorno` is the tenant's bot environment (T70, S41,
/// D57; `prod` until it chooses).
pub fn bot_request(
    tenant_slug: &str,
    environment: &str,
    conversation: &ChatConversation,
    items: &[Value],
) -> Value {
    let strings = |key: &str| -> Vec<String> {
        items
            .iter()
            .filter_map(|i| i.get(key).and_then(Value::as_str))
            .map(str::to_string)
            .collect()
    };
    let phone_number_id = items
        .iter()
        .find_map(|i| i.get("phoneNumberId").and_then(Value::as_str));
    json!({
        "waId": conversation.session_key,
        "displayName": conversation.display_name,
        "wamids": strings("wamid"),
        "userMsg": strings("text").join("\n"),
        "adjuntos": [],
        "businessPhoneNumberId": phone_number_id,
        "channel": conversation.channel,
        "conversationId": conversation.id,
        "tenant": tenant_slug,
        "entorno": environment,
    })
}

pub(crate) fn human_has_it(c: &ChatConversation) -> bool {
    c.is_human_in_the_loop || c.needs_human_intervention
}

/// Routing of one stored inbound message, shared by every channel that enters the hub (the Meta
/// webhook and the public web chat): when a person has the conversation (HITL or needs-human,
/// read under the row lock the append took) or the line it came by is attended only by people,
/// nothing is enqueued and `true` is returned (the latter also asks for a person); otherwise
/// the message joins the conversation's debounced `chat.bot` job (`item`: `messageId`, `wamid` =
/// the message's external id, `text`, `phoneNumberId`) and `false` is returned. The caller
/// commits.
pub(crate) async fn route_inbound(
    state: &AppState,
    tx: &mut TenantTx,
    conversation_id: Uuid,
    item: Value,
) -> Result<bool, ApiError> {
    let current = tx
        .find_chat_conversation(conversation_id)
        .await
        .map_err(|e| internal(&e))?;
    let Some(current) = current else {
        return Ok(true);
    };
    if tx
        .chat_waits_for_people(conversation_id)
        .await
        .map_err(|e| internal(&e))?
    {
        if !human_has_it(&current) {
            flag_needs_human(tx, conversation_id, PEOPLE_REASON).await?;
        }
        return Ok(true);
    }
    if human_has_it(&current) {
        let ended = tx
            .end_chat_wait(conversation_id, PEOPLE_REASON)
            .await
            .map_err(|e| internal(&e))?;
        if !ended {
            return Ok(true);
        }
        tx.apply_chat_folder_rules(conversation_id)
            .await
            .map_err(|e| internal(&e))?;
    }
    tx.enqueue_debounced(&DebouncedItem {
        queue: BOT_QUEUE,
        group: &conversation_id.to_string(),
        item,
        window: state.config.chat_batch_window,
        mode: DebounceMode::Fixed,
        max_batch: BOT_MAX_BATCH,
        max_attempts: BOT_MAX_ATTEMPTS,
    })
    .await
    .map_err(|e| internal(&e))?;
    Ok(false)
}

/// Flags the conversation as needing a person: `needs_human_intervention` + `had_error` +
/// `InterventionRequest` event, and the thread line TS wrote (an agent message that is NOT
/// delivered to the channel), then re-files by the folder rules. Shared with the n8n tool route.
pub(crate) async fn flag_needs_human(
    tx: &mut TenantTx,
    conversation_id: Uuid,
    reason: &str,
) -> Result<bool, ApiError> {
    let now = Utc::now();
    let flagged = tx
        .mark_chat_needs_human(conversation_id, Some(reason), now)
        .await
        .map_err(|e| internal(&e))?;
    if flagged.is_none() {
        return Ok(false);
    }
    let note = NewMessage {
        text: format!("En este momento se requirió intervención humana. Motivo: {reason}"),
        is_inbound: false,
        is_agent_message: true,
        is_human_message: false,
        display_name: Some(BOT_DISPLAY_NAME.to_string()),
        sent_date: now,
        source: MessageSource::System,
    };
    tx.append_chat_message(conversation_id, &note)
        .await
        .map_err(|e| internal(&e))?;
    tx.apply_chat_folder_rules(conversation_id)
        .await
        .map_err(|e| internal(&e))?;
    Ok(true)
}

fn fail(what: &str, e: impl std::fmt::Display) -> JobError {
    JobError(format!("{what}: {e}"))
}

const CAPPED_REASON: &str = "Se llegó al tope mensual de IA de Sellium: el asistente no contesta hasta el mes próximo o hasta que un administrador amplíe el tope.";

/// The bot cannot answer: a person takes the chat. Once, because a chat that waits for a person
/// no longer reaches this job; the row lock keeps a concurrent takeover from being flagged.
async fn hand_over(
    store: &Store,
    tenant: &TenantContext,
    conversation_id: Uuid,
    reason: &str,
) -> Result<(), JobError> {
    let mut tx = store.begin_tenant(tenant).await?;
    let Some(fresh) = tx.lock_chat_conversation(conversation_id).await? else {
        return Ok(());
    };
    if human_has_it(&fresh)
        || tx
            .chat_contact_is_blocked(&fresh.channel, &fresh.session_key)
            .await?
    {
        return Ok(());
    }
    flag_needs_human(&mut tx, conversation_id, reason)
        .await
        .map_err(|e| fail("needs-human", e.detail))?;
    tx.commit().await?;
    Ok(())
}

/// Whether the gateway already stored the turn's spend. A failed read never fails the caller,
/// which would ask the flow again: the flow's answer is then stored as before.
pub(crate) async fn turn_recorded(store: &Store, tenant: &TenantContext, turn: Uuid) -> bool {
    let read = async {
        let mut tx = store.begin_tenant(tenant).await?;
        tx.ai_chat_turn_recorded(turn).await
    };
    read.await.unwrap_or_else(|e: StoreError| {
        tracing::error!(event = "chat.bot.turn_not_read", error = %e);
        false
    })
}

const GIVE_UP_REASON: &str = "El asistente no pudo contestar. Respondé vos al cliente.";

/// One turn; when its last attempt fails the conversation goes to a person instead of waiting
/// for an answer that will not come.
async fn answer(ctx: JobContext, outbound: Outbound, turns: &TurnSettings) -> Result<(), JobError> {
    let last = ctx.job.attempts >= ctx.job.max_attempts;
    let (store, tenant) = (ctx.store.clone(), ctx.tenant.clone());
    let conversation = ctx
        .job
        .dedupe_key
        .as_deref()
        .and_then(|k| Uuid::parse_str(k).ok());
    let result = handle(ctx, outbound, turns).await;
    if let (Err(_), true, Some(conversation)) = (&result, last, conversation)
        && let Err(e) = hand_over(&store, &tenant, conversation, GIVE_UP_REASON).await
    {
        tracing::error!(event = "chat.bot.not_handed_over", conversation = %conversation, error = %e);
    }
    result
}

async fn handle(ctx: JobContext, outbound: Outbound, turns: &TurnSettings) -> Result<(), JobError> {
    let JobContext { store, tenant, job } = ctx;
    let Some(conversation_id) = job
        .dedupe_key
        .as_deref()
        .and_then(|k| Uuid::parse_str(k).ok())
    else {
        // A job nobody can run: finish it instead of retrying forever.
        tracing::error!(event = "chat.bot.bad_job", job = %job.id);
        return Ok(());
    };
    let items: Vec<Value> = job.payload.as_array().cloned().unwrap_or_default();
    if items.is_empty() {
        return Ok(());
    }

    let mut tx = store.begin_tenant(&tenant).await?;
    let conversation = tx.find_chat_conversation(conversation_id).await?;
    let environment = tx.bot_environment().await?;
    let attendant = chat_assistant::attendant(&mut tx)
        .await
        .map_err(|e| fail("assistant setting", e.detail))?;
    let capped = crate::ai_usage::stopped(&mut tx, "sellium").await?;
    let person_marks = tx.chat_person_marks(conversation_id).await?;
    let for_people = tx.chat_waits_for_people(conversation_id).await?;
    let reply_line = tx.chat_reply_line(conversation_id).await?;
    drop(tx); // never hold a transaction across the n8n call
    let Some(conversation) = conversation.filter(|c| !human_has_it(c)) else {
        tracing::info!(event = "chat.bot.skipped", tenant = %tenant.slug(), conversation = %conversation_id);
        return Ok(());
    };
    if for_people {
        return hand_over(&store, &tenant, conversation_id, PEOPLE_REASON).await;
    }
    if capped {
        return hand_over(&store, &tenant, conversation_id, CAPPED_REASON).await;
    }

    let mut request = bot_request(tenant.slug(), &environment, &conversation, &items);
    if let Some(line) = reply_line.filter(|_| conversation.channel == "Whatsapp") {
        request["businessPhoneNumberId"] = line.external_line_id.into();
    }
    let pass = agent_auth::new_turn(&tenant, conversation_id);
    request["turnPass"] = turn_pass::sign(&pass, turns.secret.expose()).into();
    request["apiUrl"] = turns
        .public_url_template
        .replace("{slug}", tenant.slug())
        .into();
    request["botId"] = attendant.bot_id.into();
    request["assistantUserId"] = attendant.user_id.map(|u| u.to_string()).into();
    let client = outbound.n8n().map_err(|e| fail("n8n", e))?;
    let answer = client.post(&request).await.map_err(|e| fail("n8n", e))?;
    // A turn that used the gateway is already in the ledger with its real cost.
    if !turn_recorded(&store, &tenant, pass.turn_id).await {
        let spend = ai_ledger::CHAT_BOT.flow(answer.body.as_ref());
        ai_ledger::record(&store, &tenant, &[spend]).await;
    }
    let reply = parse_bot_reply(answer.body.as_ref());
    if reply.texts.is_empty() && reply.needs_human.is_none() {
        return Ok(());
    }

    let mut tx = store.begin_tenant(&tenant).await?;
    let Some(fresh) = tx.lock_chat_conversation(conversation_id).await? else {
        return Ok(());
    };
    // Asked again where the answer is stored: who answers may have changed while n8n thought.
    if tx.chat_waits_for_people(conversation_id).await? {
        if !human_has_it(&fresh)
            && !tx
                .chat_contact_is_blocked(&fresh.channel, &fresh.session_key)
                .await?
        {
            flag_needs_human(&mut tx, conversation_id, PEOPLE_REASON)
                .await
                .map_err(|e| fail("needs-human", e.detail))?;
        }
        tx.commit().await?;
        return Ok(());
    }
    // A conversation this same turn handed over, because nobody could load the order, still gets
    // the answer, unless the person already took it up: wrote in it or closed it meanwhile.
    let handover_turn = tx.agent_handover_turn(conversation_id).await? == Some(pass.turn_id);
    let taken_up = handover_turn && tx.chat_person_marks(conversation_id).await? != person_marks;
    let handed_over_here = handover_turn && !fresh.is_human_in_the_loop;
    if taken_up || (human_has_it(&fresh) && !handed_over_here) {
        // A person took over while the bot was answering: the human answers, not the bot.
        tracing::info!(event = "chat.bot.reply_dropped", tenant = %tenant.slug(), conversation = %conversation_id);
        return Ok(());
    }
    if tx
        .chat_contact_is_blocked(&fresh.channel, &fresh.session_key)
        .await?
    {
        tracing::info!(event = "chat.bot.blocked", tenant = %tenant.slug(), conversation = %conversation_id);
        return Ok(());
    }
    let now = Utc::now();
    for text in reply.texts {
        let message = NewMessage {
            text,
            is_inbound: false,
            is_agent_message: true,
            is_human_message: false,
            display_name: Some(BOT_DISPLAY_NAME.to_string()),
            sent_date: now,
            source: MessageSource::Bot,
        };
        tx.append_chat_message_for_delivery(conversation_id, &message)
            .await?;
    }
    if let Some(reason) = reply.needs_human.filter(|_| !handed_over_here) {
        flag_needs_human(&mut tx, conversation_id, &reason)
            .await
            .map_err(|e| fail("needs-human", e.detail))?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn reply(v: Value) -> BotReply {
        parse_bot_reply(Some(&v))
    }

    #[test]
    fn a_single_text_comes_from_output_text_or_message() {
        for key in ["output", "text", "message"] {
            let r = reply(json!({ key: "  Hola  " }));
            assert_eq!(r.texts, vec!["Hola".to_string()], "{key}");
            assert_eq!(r.needs_human, None);
        }
        assert_eq!(
            reply(json!([{ "output": "from array" }])).texts,
            ["from array"]
        );
    }

    #[test]
    fn replies_are_several_messages_in_order_without_blanks() {
        let r = reply(json!({ "replies": ["uno", "  ", "dos", 3, "tres"], "output": "ignored" }));
        assert_eq!(r.texts, ["uno", "dos", "tres"]);
    }

    #[test]
    fn nothing_usable_is_nothing_to_say() {
        assert_eq!(parse_bot_reply(None), BotReply::default());
        assert_eq!(reply(json!("plain string")), BotReply::default());
        assert_eq!(reply(json!({})), BotReply::default());
        assert_eq!(reply(json!({ "output": "   " })), BotReply::default());
        assert_eq!(reply(json!([1, "x"])), BotReply::default());
    }

    #[test]
    fn needs_human_takes_its_reason_or_a_default() {
        let r = reply(
            json!({ "needsHuman": true, "needsHumanReason": " pidió un asesor ",
                              "output": "Te paso con una persona" }),
        );
        assert_eq!(r.needs_human.as_deref(), Some("pidió un asesor"));
        assert_eq!(r.texts, ["Te paso con una persona"]);
        let r = reply(json!({ "needsHuman": true, "errorSummary": "no entiendo" }));
        assert_eq!(r.needs_human.as_deref(), Some("no entiendo"));
        assert_eq!(
            reply(json!({ "needsHuman": true })).needs_human.as_deref(),
            Some(DEFAULT_REASON)
        );
        // only the boolean true counts
        assert_eq!(reply(json!({ "needsHuman": "true" })).needs_human, None);
        assert_eq!(reply(json!({ "needsHuman": false })).needs_human, None);
    }

    #[test]
    fn the_request_is_the_dapsa_parent_contract() {
        let conversation = ChatConversation {
            id: Uuid::nil(),
            channel: "Whatsapp".into(),
            session_key: "5491155551234".into(),
            subscriber_id: None,
            display_name: Some("Ana".into()),
            is_human_in_the_loop: false,
            needs_human_intervention: false,
            had_human_intervention: false,
            had_error: false,
            is_closed: false,
            closed_at: None,
            follow_up_sent: false,
            last_message_date: Utc::now(),
            last_message_preview: None,
            folder_id: None,
            assigned_user_id: None,
            assignment_group_key: None,
            assigned_at: None,
            channel_line_id: None,
            segment: None,
            escalation_reason: None,
            created_at: Utc::now(),
        };
        let items = vec![
            json!({ "wamid": "w1", "text": "hola", "phoneNumberId": "PN1" }),
            json!({ "wamid": "w2", "text": "tengo una duda", "phoneNumberId": "PN1" }),
        ];
        let body = bot_request("acme", "dev", &conversation, &items);
        assert_eq!(
            body,
            json!({
                "waId": "5491155551234",
                "displayName": "Ana",
                "wamids": ["w1", "w2"],
                "userMsg": "hola\ntengo una duda",
                "adjuntos": [],
                "businessPhoneNumberId": "PN1",
                "channel": "Whatsapp",
                "conversationId": Uuid::nil(),
                "tenant": "acme",
                "entorno": "dev",
            })
        );
    }

    #[test]
    fn a_web_conversation_sends_channel_web_the_session_as_wa_id_and_no_phone_number_id() {
        let mut conversation = ChatConversation {
            id: Uuid::nil(),
            channel: "Web".into(),
            session_key: "3f2b-session".into(),
            subscriber_id: None,
            display_name: None,
            is_human_in_the_loop: false,
            needs_human_intervention: false,
            had_human_intervention: false,
            had_error: false,
            is_closed: false,
            closed_at: None,
            follow_up_sent: false,
            last_message_date: Utc::now(),
            last_message_preview: None,
            folder_id: None,
            assigned_user_id: None,
            assignment_group_key: None,
            assigned_at: None,
            channel_line_id: None,
            segment: None,
            escalation_reason: None,
            created_at: Utc::now(),
        };
        let items = vec![json!({
            "messageId": Uuid::nil(), "wamid": "key-1", "text": "hola", "phoneNumberId": null
        })];
        let body = bot_request("acme", "prod", &conversation, &items);
        assert_eq!(body["channel"], "Web");
        assert_eq!(body["waId"], "3f2b-session");
        assert_eq!(body["wamids"], json!(["key-1"]));
        assert_eq!(body["businessPhoneNumberId"], Value::Null);
        conversation.display_name = Some("Visitante".into());
        assert_eq!(
            bot_request("acme", "prod", &conversation, &items)["displayName"],
            "Visitante"
        );
    }
}
