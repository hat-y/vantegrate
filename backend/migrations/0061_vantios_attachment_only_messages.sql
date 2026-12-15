-- VantiOS messages of files only (vantios-knowledge S9, T9): a user message may have no text.
--
-- Until now `ai_messages.content` needed 1..20000 characters (0046). A person can now send files
-- without writing anything, so the message that carries them is stored with an empty `content`.
-- Only a user message may be empty: assistant and tool messages keep requiring text. The upper
-- bound stays. The check is replaced, not dropped: `ai_messages_content_check` is the name
-- PostgreSQL gave to the column check of 0046.

ALTER TABLE ai_messages DROP CONSTRAINT ai_messages_content_check;
ALTER TABLE ai_messages
    ADD CONSTRAINT ai_messages_content_check
        CHECK (char_length(content) <= 20000 AND (char_length(content) >= 1 OR role = 'user'));
