-- Email as a receive-only Console channel (odd/tasks/email-console-channel.md, T1).
--
-- Mail that brought at least one Arconte document appears in the single Console as a `Email`
-- conversation (one per sender per mailbox). Only the channel lists widen: the subject is the
-- first line of the message text, so no column is added and tables, grants and RLS stay as they
-- are. `channel_integrations` (0027) and `chat_outbound_messages` (0026) keep their lists on
-- purpose: Email has no line to configure and nothing is ever delivered through it.

ALTER TABLE console_conversations DROP CONSTRAINT console_conversations_channel_check;
ALTER TABLE console_conversations ADD CONSTRAINT console_conversations_channel_check
    CHECK (channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web', 'Email'));

ALTER TABLE chat_folder_rules DROP CONSTRAINT chat_folder_rules_match_channel_check;
ALTER TABLE chat_folder_rules ADD CONSTRAINT chat_folder_rules_match_channel_check
    CHECK (match_channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web', 'Email'));

ALTER TABLE chat_blocked_contacts DROP CONSTRAINT chat_blocked_contacts_channel_check;
ALTER TABLE chat_blocked_contacts ADD CONSTRAINT chat_blocked_contacts_channel_check
    CHECK (channel IN ('Whatsapp', 'Instagram', 'TikTok', 'Web', 'Email'));
