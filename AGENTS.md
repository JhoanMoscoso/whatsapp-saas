# AGENTS.md — WhatsApp Agent (Vardpri fork)

Instructions for coding agents (OpenCode, Claude Code, Codex).
Read this file in full before writing any code. Rules marked **FORBIDDEN** are
blocking: if a task appears to require one, stop and ask.

---

## 1. What this project is

Multi-tenant WhatsApp inbox SaaS with an AI agent. Each customer is a
`workspace`. Private fork — **never** merged back with the upstream repo.

| Layer | Technology |
| --- | --- |
| Framework | Next.js 16 (App Router) + React 19 + TypeScript |
| Styling | Tailwind CSS + shadcn/ui |
| Data / Auth | Supabase (PostgreSQL + GoTrue + RLS + Realtime + Storage) |
| AI | OpenRouter (AI SDK `ai` v6) |
| WhatsApp | YCloud |

**This project does NOT use n8n.** All automation lives inside the app
(`/api/cron/*` routes scheduled with pg_cron + pg_net).

---

## 2. Commands

```bash
npm run dev         # development (turbopack)
npm run build       # production build
npm run lint        # eslint src/ middleware.ts
npm run typecheck   # tsc --noEmit
npm run test:e2e    # playwright
supabase db push    # apply migrations
```

**Before declaring any task complete** you must run `npm run typecheck` and
`npm run lint` and **paste the real output** in your response. Never claim
something compiles without having executed it.

---

## 3. Hard rules

### 3.1 Supabase portability (the most important one)

This project will migrate from Supabase Cloud to self-hosted Supabase. That
migration stays cheap **only if** the code never bypasses the Supabase layer.

- All data access goes through `@supabase/supabase-js`.
- **FORBIDDEN:** `pg`, `postgres`, Drizzle, Prisma, or any direct DB driver.
- **FORBIDDEN:** building SQL by string interpolation.
- **FORBIDDEN:** creating or calling RPC functions that execute arbitrary SQL
  (e.g. `execute_sql`). If a query cannot be expressed in PostgREST, create a
  **specific, typed-parameter** SQL function in a migration.
- The service-role client (`svc()`) is server-only: `src/features/*/services`
  and `src/app/api/*`. **FORBIDDEN** in client components.

### 3.2 Multi-tenancy

- Every new table gets `workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`.
- Every new table gets `ENABLE ROW LEVEL SECURITY` plus policies built on the
  existing helpers: `auth_workspace_ids()` and `auth_has_role(workspace, roles[])`.
  Copy the `contacts` pattern from `20260608000000_foundation.sql`.
- Every query filters by `workspace_id`, including service-role queries.
- **FORBIDDEN:** hardcoding a `workspace_id`, phone number, tenant id, or
  customer id anywhere in the code. Those belong in `integrations`,
  `tool_configs`, or `business_info`.

### 3.3 Secrets and credentials

- Third-party credentials (YCloud, WooCommerce, CRM) live **per workspace** in
  `integrations.credentials`, encrypted at rest. They are not env vars.
- **FORBIDDEN:** writing a literal secret in code, tests, or logs.
- **FORBIDDEN:** logging the contents of `credentials`, `oauth_tokens`, or
  authorization headers. Use the `sanitizeArgs()` pattern from
  `src/features/tools/registry.ts`.
- **FORBIDDEN:** committing `.env.local` or any `*.filled.sql`.

### 3.4 Outbound paths

- **Every outbound WhatsApp message goes through `dispatchText()` or
  `dispatchTemplate()`** (`src/features/inbox/services/dispatch.ts`). These are
  the single exit point (SEC-04).
- **FORBIDDEN:** calling `sendText()` / `sendTemplate()` from `ycloud-client.ts`
  directly from any other module.
- **Every conversation state change goes through `applyTransition()`**
  (`src/features/inbox/services/decision-engine.ts`).
- **FORBIDDEN:** `UPDATE conversations SET state = ...` anywhere else.

---

## 4. Structure and conventions

```
src/
├── app/         # App Router: (auth), (main), api/
├── features/    # Feature-first: inbox, agents, settings, crm, tools, kb, catalog…
│   └── <feature>/
│       ├── components/   # feature UI
│       ├── services/     # server logic + data access
│       ├── lib/          # pure helpers
│       └── types/
└── shared/      # reusable components, lib, types
supabase/
├── migrations/  # schema
└── cron/        # post-deploy SQL (pg_cron)
```

- New functionality goes in **new files** under a new `src/features/` module.
  Existing files are touched only at the minimum registration point (one line in
  a registry, one settings tab entry, one seed row).
- Identifiers, filenames, types, comments, and all documentation: **English**.
- Text shown to end users and sent to WhatsApp contacts: **Colombian Spanish**.
- Strict TypeScript. **FORBIDDEN:** `any` and `@ts-ignore`. Use `unknown` plus
  narrowing.
- Validate input with `zod` in every `/api` route and every tool.

---

## 5. Migrations

- Naming: `supabase/migrations/YYYYMMDDHHMMSS_short_description.sql`.
- Idempotent: `CREATE TABLE IF NOT EXISTS`, `ON CONFLICT DO UPDATE`,
  `DO $$ BEGIN IF NOT EXISTS ... END $$` for columns.
- Header comment explaining **what** changes and **why**.
- **FORBIDDEN:** editing an already-applied migration. Write a new one.
- **Enum caveat:** `ALTER TYPE ... ADD VALUE` cannot coexist with usage of the
  new value in the same transaction. A new enum value goes in its **own
  migration file**, alone. When in doubt, prefer `TEXT + CHECK`.
- Every new table includes, in the same migration: `workspace_id` indexes, the
  `update_updated_at()` trigger if it has `updated_at`, RLS, and policies.

---

## 6. How to add an agent tool

A tool does not work until **all three pieces** exist. If one is missing the
agent will never see it — see `20260617000001_seed_check_availability_tool.sql`,
which exists precisely because someone skipped step 3.

1. **Implementation:** `src/features/tools/tools/<name>.ts`, exporting an object
   satisfying `Tool<Args>` from `src/features/tools/core/tool.ts`. Clean
   reference: `schedule-link.ts`. Define `schema` with zod, `sensitivity`
   (`read` | `write` | `sensitive`), and `enabledFor`.
2. **Registration:** one line in `src/features/tools/index.ts`.
3. **Catalog seed:** a migration with `INSERT INTO public.tools (key, name,
   description, schema, sensitivity) ... ON CONFLICT (key) DO UPDATE`.
   Without this row the tool never appears in Settings → Tools and
   `getEnabledTools()` will not return it.

Notes:
- `sensitivity: 'sensitive'` makes the registry **refuse to execute** the tool
  and return `requiresConfirmation`. Only use it when that is the intent.
- `ToolContext` (`workspaceId`, `conversationId`, `contactId`) is set
  server-side. **FORBIDDEN:** accepting any of those three as an LLM argument.
- Per-workspace tool settings go in `tool_configs.config` / `.credentials`.

---

## 7. UI

Read **`COMPONENT_RULES.md`** before creating or modifying any component.
Non-negotiable summary:

- Semantic tokens only — never hex, never `bg-white` / `text-black` / `bg-gray-*`.
- Fonts: `font-display` (Space Grotesk), `font-body` (Geist Sans), `font-mono`
  (Geist Mono) for phone numbers, IDs, wamid.
- Icons: `lucide-react` only.
- Every data-loading component implements all four states: loading (skeleton),
  error (+ retry), empty (+ CTA), data.
- **FORBIDDEN:** inline CSS and embedded `<style>`. Tailwind classes only.
- Accessibility: `aria-label` on icon-only buttons, `<Label htmlFor>` on inputs,
  focus always visible.

---

## 8. WhatsApp compliance (do not break this)

- Meta's 24-hour window is enforced by `dispatchText()` and a DB trigger.
  Outside the window, only an **approved template** may be sent.
- `contacts.opt_in = false` blocks all outbound sends (SEC-10). **FORBIDDEN:**
  adding any path that skips that check, including bulk campaigns.
- Bulk sends require throttling. **FORBIDDEN:** a loop that calls the YCloud API
  with no rate control and no backoff.

---

## 9. When a task is finished

Report in this order:

1. Files created and files modified (exact paths).
2. Real output of `npm run typecheck` and `npm run lint` (pasted, not summarized).
3. Runtime verification where applicable: the SQL query you ran and its result,
   or the HTTP response from the endpoint. **Do not claim something works based
   on reading the code.**
4. Assumptions you made and decisions left open.

If something fails or an instruction is ambiguous: **stop and ask.** Do not
invent a schema, a column name, or an endpoint. Do not move to the next step
with an unresolved error.
