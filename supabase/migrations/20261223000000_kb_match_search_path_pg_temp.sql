-- Pin match_kb_chunks to search_path = public, pg_temp.
--
-- 20260809000000_kb_search_hardening recreated the function as SECURITY
-- DEFINER with `SET search_path = public`, dropping the pin set by
-- 20260615000002. Without pg_temp listed, PostgreSQL searches the temporary
-- schema first for relations, so a temp table could shadow kb_chunks or
-- kb_documents inside a definer function. Listing it last closes that.
-- Body, signature and grants are unchanged. Idempotent.

ALTER FUNCTION public.match_kb_chunks(UUID, vector, INT)
  SET search_path = public, pg_temp;
