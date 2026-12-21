# Email as a read-only Console channel

Emails that bring invoices appear in the single Console (Sellium's, also shown by Arconte) as a
receive-only «Correo» channel, cleanly formatted. Starts after arconte-field-permissions T1 lands
its migration (avoid duplicate migration numbers, AGENTS lesson 12). Own branch.

## Specs

- S1. "estos ingresos deberian de ingresar tambien por la Consola, porque claro Sellium deberia abarcar esto tambien" — a new receive-only console channel `Email` («Correo»): DB CHECKs, `ChatChannel`, dispatch (no outbound, no reply window), web filters/folder rules.
- S2. Only emails that created at least one Arconte document enter the Console (decision L2). One conversation per sender address per mailbox; each email is one inbound message headed by its subject; dedup by Message-ID.
- S3. "acordate de que debe estar bien formateado" — store only the cleaned plain text (decision L2): prefer text/plain, otherwise HTML converted to text server-side; never store or render raw HTML; strip quoted replies («El … escribió:», `>` lines) and signatures (`-- `); cap length. Attachments show as chips linking to their Arconte document.
- S4. Read-only (decision L2): no reply from the Console for email conversations.
- S5. Same access as the Console today (`tool.chat-console-read:execute` + licence), tenant-isolated by RLS; no mailbox credentials or infrastructure details exposed (AGENTS rule 8). Ingest stays idempotent per message.
- S6. Contract tests through the public API for S1–S5, including an HTML-only mail, a reply with quotes and signature, a mail without invoice (not in Console) and a duplicate Message-ID.

## Tasks

- T1 [S1,S2,S3,S5,S6] Backend: migration, channel, body cleaning, console write in intake, tests — route: worker — commit: pending
- T2 [S1,S3,S4] Web: channel in filters/folders, message rendering, attachment chips, no reply box — route: worker (after T1) — commit: pending
- T3 [S1–S6] Independent verification + review — route: gentle-ai-verify — commit: n/a

## Log

- L1 (user, verbatim): "Por otra parte, estos ingresos deberian de ingresar tambien por la Consola, porque claro Sellium deberia abarcar esto tambien, acordate de que debe estar bien formateado"
- L2 (user decisions): guardar "Texto limpio"; qué correos "Solo los que traen factura"; responder "No, solo lectura por ahora".
- L3 (evidence): no email channel (CHECKs in 0026/0027/0043, `ChatChannel` in core-store chat.rs:14-36); `email_messages` never stores the body (0076:43-58); precedent `arconte_whatsapp.rs`; `arconte_documents.conversation_id` exists (0040).
- L4 (T1 backend, evidence + decisions): covers S1 (backend: CHECKs, `ChatChannel::Email`, read-only), S2, S3, S5, S6; S4's backend half (409 `CHANNEL_READ_ONLY`); web parts of S1/S3/S4 are T2.
  - Migration `0079_console_email_channel.sql` (0078 reserved by arconte field grants): widens `console_conversations`, `chat_folder_rules.match_channel` and `chat_blocked_contacts` CHECKs to include `Email`. `channel_integrations` (0027) and `chat_outbound_messages` keep their lists on purpose (no line to configure, nothing delivered). No new column: subject is the first line of the text; no new table so RLS/grants/`rls_isolation` unchanged.
  - Conversation key: `session_key = <mailbox id simple>:<sha256(lowercase from)[..32 hex]>` (the column is VARCHAR(100), an address can be 320); `subscriber_id`/`display_name` = the address. Message `external_id` = Message-ID (or `h-<raw hash>`), `source='channel'`, `sent_date` = receipt time (not the Date header, so unread markers stay coherent). Written in the same transaction as the mailbox's list line, only when documents were created; documents are linked through `link_arconte_documents_to_conversation` (they are stored in earlier transactions); a blocked sender is not written; folder rules apply to a new message.
  - Body: `mail_parser` 1.0.6 `body_text(0)` already returns text/plain, or the HTML converted to text (drops style/script/head/comments, decodes entities): no new crate. `email_console::clean_body` drops `>` lines, cuts at `El … escribió:` / `On … wrote:` (also when `wrote:` wraps to its own line) and at a line exactly `-- `, collapses blank runs, caps to `MAX_MESSAGE_CHARS`.
  - Read-only: `send_message` refuses an `Email` conversation first with 409 `CHANNEL_READ_ONLY` (RFC 9457); `chat_provider` refuses `Email` as a channel; `chat_dispatch` already marks unknown channels dead; `claim_arconte_reply` never claims for an `Email` conversation (no automatic WhatsApp-style reply); reply window stays `null` (only Whatsapp has one). Console folder rules accept `Email`; conversation filter `channel=Email` works.
  - RED: `CONTRACT_SHARD=vantios_b` before the implementation: `email_intake_rust` 19 passed, 6 `console::*` FAILED (`channel must be Whatsapp, Instagram, TikTok or Web`). GREEN: same shard exit 0 (25 passed in email_intake_rust); `chat` and `core` shards exit 0; workspace unit tests incl. 10 `email_console` ones pass.
  - For T2 (web places with channel lists/labels): `apps/web/src/core/modules/chat/lib/conversationFilterCatalog.ts`, `conversationFilterMatch.ts`, `apps/web/src/core/setup/components/ChatFoldersPage.tsx` (rule channel list), `apps/web/src/core/modules/arconte/lib/console.ts`, `apps/web/src/core/modules/chat/pages/ChatInboxEmptyPane.tsx`, `apps/web/src/core/lib/format.ts` (contact formatting), plus fixtures `chat/components/__tests__/chatApiFixtures.ts` and the tests of those files. `packages/api-types` regenerated (doc comment only).
