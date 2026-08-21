-- KB search hardening: eliminate the arbitrary-SQL fallback path.
--
-- src/features/inbox/services/kb-service.ts had a searchKbFallback() that
-- built a SQL string by interpolating workspace_id and a raw embedding
-- literal directly into query text, then executed it via an execute_sql RPC.
-- That is a SQL-injection vector and a tenant-isolation bypass on the
-- service-role client, sitting directly in the RAG path every inbound
-- WhatsApp message goes through. AGENTS.md 3.1 explicitly forbids both
-- string-interpolated SQL and RPCs that execute arbitrary SQL.
--
-- This migration:
--   1. Re-creates match_kb_chunks (originally added in
--      20260615000000_kb_match_function.sql) as SECURITY DEFINER with a
--      pinned search_path, so it no longer depends on the caller's RLS
--      context.
--   2. Because it is now SECURITY DEFINER with a caller-supplied
--      workspace_id, execution is restricted to service_role only —
--      previously `authenticated` also had EXECUTE, which would have been a
--      cross-tenant read once the function bypasses RLS.
--   3. Drops execute_sql if present. The application no longer calls it
--      (searchKbFallback was deleted); no migration ever defined it either,
--      so this is a defensive no-op unless it was created out-of-band.

CREATE OR REPLACE FUNCTION public.match_kb_chunks(
  p_workspace_id UUID,
  p_query_embedding vector(1536),
  p_match_count INT DEFAULT 3
)
RETURNS TABLE (
  chunk_content TEXT,
  document_title TEXT,
  document_id UUID,
  similarity FLOAT
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT kc.content,
         kd.title,
         kc.document_id,
         1 - (kc.embedding <=> p_query_embedding) AS similarity
  FROM kb_chunks kc
  JOIN kb_documents kd ON kd.id = kc.document_id
  WHERE kc.workspace_id = p_workspace_id
    AND kc.embedding IS NOT NULL
  ORDER BY kc.embedding <=> p_query_embedding
  LIMIT p_match_count;
$$;

REVOKE ALL ON FUNCTION public.match_kb_chunks(UUID, vector, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.match_kb_chunks(UUID, vector, INT) FROM anon;
REVOKE ALL ON FUNCTION public.match_kb_chunks(UUID, vector, INT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.match_kb_chunks(UUID, vector, INT) TO service_role;

DROP FUNCTION IF EXISTS public.execute_sql(TEXT);
