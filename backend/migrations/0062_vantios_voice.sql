-- VantiOS voice notes (vantios-knowledge S8, T8): a user message that came from a voice note.
--
-- The audio itself is never stored anywhere: the API sends it once to the transcription provider
-- and drops it (the Setup copy says "Se transcriben una sola vez y el audio se descarta"). All that
-- remains of a voice note is its transcript, which is the message `content`, and this mark: how
-- many seconds it lasted, so the chat can show «Nota de voz · 0:12» above the transcript.
--
-- `ai_messages` is insert-only for the app role, so the mark is set by the INSERT of the message
-- and cannot be changed afterwards. Only a user message can be a voice note. The ledger already
-- accepts `source = 'voice'` (0046): the transcription call is one row of `ai_usage_ledger`.

ALTER TABLE ai_messages
    ADD COLUMN voice_seconds INTEGER
        CHECK (voice_seconds IS NULL OR (voice_seconds BETWEEN 1 AND 600 AND role = 'user'));
