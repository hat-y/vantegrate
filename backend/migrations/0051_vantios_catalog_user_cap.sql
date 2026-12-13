-- VantiOS model catalogue and per-person cap (T19, S14, S15, S18). Additive only: one nullable
-- column, one column default and one grant; nothing is dropped, narrowed or rewritten.
--
-- 1. `user_monthly_cap_cents`: optional monthly cap per person, in USD cents (money is integer
--    cents, never float). NULL means no cap per person (every row that exists today keeps that
--    behaviour). 0 is allowed and means nobody can spend (same reading as a budget of 0). It is
--    compared with the person's own cost since the start of the Buenos Aires month (the same
--    month as the tenant budget), and applies the tenant's `cap_policy`. The tenant budget is checked first.
ALTER TABLE ai_tenant_settings
    ADD COLUMN user_monthly_cap_cents BIGINT NULL CHECK (user_monthly_cap_cents >= 0);
GRANT UPDATE (user_monthly_cap_cents) ON ai_tenant_settings TO vantegrate_app;

-- 2. Platform default of the standard model: `openai/gpt-6-luna` (user decision: "Modelo estándar
--    por defecto: gpt-6-luna"). Only the DEFAULT of the column changes, which is what rows
--    created without a value get; the Rust default (`AiSettings::default`, used for a tenant that
--    has no row) says the same. Rows that already exist keep the model their admin saved. The
--    light and deep defaults stay as they are: light is the cheap fallback of the `degrade`
--    policy and `google/gemini-2.5-flash-lite` costs about the same as luna, deep is the premium
--    tier.
ALTER TABLE ai_tenant_settings
    ALTER COLUMN standard_model SET DEFAULT 'openai/gpt-6-luna';
