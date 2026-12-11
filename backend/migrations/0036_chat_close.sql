-- The close column existed since 0026 with no writer (the TS close routes had no caller and
-- were not ported). The console header closes and reopens a conversation, so the app role may
-- now update `is_closed` and `closed_at`. `updated_at` was already granted.

GRANT UPDATE (is_closed, closed_at) ON console_conversations TO vantegrate_app;
