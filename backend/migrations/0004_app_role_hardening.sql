-- Hardens the app role against SQL-injection escalation (T18, L17 follow-up).
--
-- 1. No temporary tables. `pg_temp` is searched first, so a temp table named `users` would
--    shadow the real table for the rest of the session and sidestep the RLS-protected one.
--    TEMP is granted to PUBLIC by default, which the app role inherits, so revoke it from PUBLIC
--    and from the app role itself (the owner keeps it as owner; migrations/tooling are unaffected).
-- 2. Pinned search_path for the app role in THIS database, so it cannot be redirected by a
--    cluster-wide or per-user default. Scoped with IN DATABASE because roles are cluster-wide.
--
-- Database name is dynamic (throwaway databases in tests, a real name in production), hence
-- EXECUTE format(...) with %I quoting.
DO $$
BEGIN
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM vantegrate_app', current_database());
    EXECUTE format(
        'ALTER ROLE vantegrate_app IN DATABASE %I SET search_path = public',
        current_database()
    );
END
$$;
