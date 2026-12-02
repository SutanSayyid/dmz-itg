-- Phase 7 (ADR-0014): a scope may name a saved query (read:query.<code>) as
-- well as a dataset. The format check stays in the database; the trigger from
-- 0009 still requires the named dataset or saved query to exist.
ALTER TABLE product_scopes DROP CONSTRAINT product_scopes_scope_check;
ALTER TABLE product_scopes ADD CONSTRAINT product_scopes_scope_check
  CHECK (scope ~ '^read:(dataset|query)\.[a-z][a-z0-9_]{0,62}$');
