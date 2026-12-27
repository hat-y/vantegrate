-- S30: who answers the customers of a line; the lines that already exist keep the assistant.
ALTER TABLE channel_lines
    ADD COLUMN responder TEXT NOT NULL DEFAULT 'assistant'
        CHECK (responder IN ('assistant', 'people')),
    -- Whether the running operation depends on the line's account, keys and activity.
    ADD COLUMN operation_blocks_edits BOOLEAN NOT NULL DEFAULT FALSE;

GRANT UPDATE (responder, operation_blocks_edits) ON channel_lines TO vantegrate_app;
