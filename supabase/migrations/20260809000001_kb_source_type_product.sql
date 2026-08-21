-- Add 'product' to kb_documents.source_type so WooCommerce catalog sync can
-- tag synced products distinctly from hand-authored docs/faq/url/snippet
-- content, letting them be purged and re-synced independently.
--
-- The original CHECK (in 20260608000000_foundation.sql) is inline/unnamed,
-- so Postgres auto-generated its name. Rather than hardcode a guessed name,
-- this looks it up dynamically and drops whatever is actually there before
-- adding the replacement with an explicit name.

DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'kb_documents'::regclass
    AND contype = 'c';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE kb_documents DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE kb_documents
  ADD CONSTRAINT kb_documents_source_type_check
  CHECK (source_type IN ('doc', 'faq', 'url', 'snippet', 'product'));
