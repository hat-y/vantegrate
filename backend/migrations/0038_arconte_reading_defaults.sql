-- T7 (arconte-os, S5): the n8n workflow "POC Factura a JSON (OpenRouter)" takes OpenRouter ids and
-- its own default model is google/gemini-3.1-flash-lite, so that is the default reading model.
-- Rows still holding the old default (never customised) follow it; a chosen model is untouched.
ALTER TABLE arconte_settings
    ALTER COLUMN reading_models SET DEFAULT '{google/gemini-3.1-flash-lite}';
UPDATE arconte_settings
   SET reading_models = '{google/gemini-3.1-flash-lite}'
 WHERE reading_models = '{google/gemini-2.5-flash}';
