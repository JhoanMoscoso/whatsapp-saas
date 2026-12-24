/**
 * How many knowledge base chunks a turn retrieves, per workspace (`kb_top_k`
 * in the WhatsApp integration config).
 *
 * Pure module (no `@/`, no Supabase) so it runs under `node --test`.
 */

// Below 3 the model is starved of context on a single-topic question; above 10
// the chunks crowd the prompt. 6 until a workspace has a reason to tune it.
const MIN_KB_TOP_K = 3;
const MAX_KB_TOP_K = 10;
const DEFAULT_KB_TOP_K = 6;

/** The workspace's depth clamped to [3, 10]; 6 when absent or not a number. */
export function resolveKbTopK(
  config: Record<string, unknown> | null | undefined,
): number {
  const raw = config?.kb_top_k;
  // Number() would read null, "" and booleans as 0 or 1: those are absent.
  const value =
    typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")
      ? Number(raw)
      : Number.NaN;
  if (!Number.isFinite(value)) return DEFAULT_KB_TOP_K;
  // match_kb_chunks takes an integer count.
  return Math.min(MAX_KB_TOP_K, Math.max(MIN_KB_TOP_K, Math.trunc(value)));
}
