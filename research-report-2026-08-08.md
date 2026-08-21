# Research Report — AgenteVardpri fork scope analysis

**Date:** 2026-08-08
**Repo:** `AgenteVardpri` (Next.js 16 + React 19, Supabase, YCloud, OpenRouter, HighLevel)
**Scope:** Feasibility of bulk WhatsApp campaigns, sales-agent setup, Zoho CRM switch, VPS + Caddy + PostgreSQL architecture, product-catalog context for the AI agent, and multi-agent human handoff.

---

## Executive summary

| Question | Verdict | Effort |
| --- | --- | --- |
| 1. Bulk WhatsApp ad campaigns | **Not built.** Building blocks exist (template engine, `opt_in`, `custom_fields`, delivery webhooks) but there is no CSV import, campaign scheduler, segmentation UI, or contact-first outbound path. | Medium–high (new feature area) |
| 2. Set the agent purpose | **Built and simple.** Settings → Agentes → pick the **Setter** agent, write its prompt, configure qualification questions and the post-action (`handoff`), and enable the scheduling tools. Human handoff is a core feature. | Low (configuration) |
| 3. Switch CRM to Zoho | **Medium–high.** HighLevel is well-isolated in one client module + 2 tools + 1 setter action + 1 webhook, but Zoho uses a different auth model (OAuth2 vs static token) and has no native calendar booking like HighLevel. | 1–3 weeks of focused work |
| 4. VPS + Caddy + PostgreSQL | **Viable, two paths.** Path A (self-host the Supabase suite on the VPS) = near-zero code change. Path B (vanilla Postgres, replace auth/realtime/storage) = essentially a rewrite. | A: days. B: weeks. |
| 5. Product catalog + agent selling | **Partially.** No products table exists. The agent gets context via (a) small static `business_info` always sent, (b) **RAG on a pgvector Knowledge Base** (per-turn, top-3 chunks — NOT full context), and (c) tool/function calling (only for scheduling/webhooks today, no product-search tool). A `products` catalog + a `search_products` tool is the fork work. | Medium |
| 6. Human handoff + two sales agents | **Built for one-to-many manually.** Team = multiple users (roles admin/manager/agent/viewer); any `handoff_pending` conversation sits in a shared inbox and the first agent to click "take" gets it (`assigned_to`). **No auto-routing/round-robin/queues/notifications** — that's the gap to scale fairly. | Low–medium (configuration today; routing = new feature) |
| Context7 MCP | **Available.** Resolved + fetched YCloud and Zoho CRM docs successfully. | — |

---

## 1. Bulk WhatsApp ad campaign (broadcast to a client database)

### Current state: NOT ready for bulk out of the box

There is no campaign / bulk / broadcast / import feature anywhere in the codebase (verified by searching for `csv`, `xlsx`, `bulk`, `campaign`, `broadcast`, `import`). The only "campaign"/"segment" references are future-scaffolding:

- `prompt_scope` enum already reserves `'campaign'` and `'segment'` scopes — `supabase/migrations/20260608000000_foundation.sql:70`.
- The prompt resolver already has a scope priority `mode > segment > campaign > number > global` — `src/features/inbox/services/prompt-resolver.ts:23`.

So per-campaign prompts were anticipated, but the campaign machinery was never built.

### Building blocks that DO exist (reusable for a campaign engine)

1. **Template sending (the core primitive).** `sendTemplate()` calls `POST /v2/whatsapp/messages` with `type: template` — `src/features/inbox/services/ycloud-client.ts:111`. Template messages bypass the 24h window by design (Meta rule), and the DB trigger explicitly allows `type='template'` through — `src/features/inbox/services/dispatch.ts:265` (`dispatchTemplate`).
2. **Template management is complete.** List, sync from YCloud (`templates.ts:116`), submit for Meta approval (`createYCloudTemplate`), library, AI-assisted generation (`/api/workspace/[id]/templates/generate`).
3. **The CRM data model already supports segmentation + custom data.**
   `contacts` has: `phone`, `name`, `email`, `source`, `stage` (new/engaged/qualified/customer/lost), `tags TEXT[]`, **`custom_fields JSONB`**, `opt_in` — `supabase/migrations/20260608000000_foundation.sql:172`. There are **GIN indexes on `tags` and `custom_fields`** plus `stage` and trigram-name indexes, so PostgreSQL can filter/segment efficiently:
   - `idx_contacts_tags_gin` — foundation.sql:195
   - `idx_contacts_custom_fields_gin` — foundation.sql:196
   - `idx_contacts_name_trgm`, `idx_contacts_stage` — foundation.sql:197,193
4. **Opt-out enforcement already exists.** `dispatchTemplate` blocks outbound to `opt_in = false` contacts (SEC-10) — `dispatch.ts:283`. Inbound messages auto-set `opt_in = true` — `src/features/inbox/services/normalizer.ts:74`.
5. **Delivery/read/open tracking is already wired.** YCloud status webhooks (`whatsapp.message.updated`) update `messages.status` monotonically (queued → sent → delivered → read → failed) — `src/app/api/webhooks/ycloud/route.ts:38`.
6. **Phone normalization** exists (`normalizePhone`, E.164, per-workspace default country code) — `normalizer.ts:21`.

### What is missing (the gaps to build)

| Gap | Detail |
| --- | --- |
| **CSV/XLSX upload** | No parser, no upload UI, no server route. Needs a client upload + a server parser (`papaparse` + `xlsx`, or `csv-parse`), phone normalization, dedupe on the existing `UNIQUE (workspace_id, phone)` constraint, and upsert into `contacts`. |
| **Campaign entity + scheduler** | New tables (e.g., `campaigns`, `campaign_recipients`) + a runner that loops `dispatchTemplate` per recipient. YCloud has **no bulk endpoint** — you must call `POST /v2/whatsapp/messages` per recipient. |
| **Contact-first outbound path** | Today `dispatchTemplate` is bound to a `conversationId` (it loads the phone from the conversation) — `dispatch.ts:279`. Campaigns must target contacts that may **not** have a conversation yet, so either conversations must be created for recipients or a new contact-first send function added. |
| **Segmentation/filter UI** | `custom_fields`/`tags`/`stage` are queryable in SQL, but there is no filter-builder UI to define a target audience. |
| **Throttling / rate-limit handling** | Meta enforces throughput limits per phone number (WABA tier) and quality-based limits. YCloud surfaces these as error `130429` (throughput rate limit), `131048` (spam rate limit hit), `131000`. A campaign engine needs backoff/retry + quality monitoring. See YCloud docs (fenced via Context7, section 6). |
| **Opt-out (STOP keyword) handling** | Explicitly documented as *"future work"* — `normalizer.ts:70`. Important for marketing sends compliance. |
| **Campaign dashboard/metrics** | Aggregated send/delivered/read rates per campaign (raw data exists in `messages` + `events`). |

### Verdict

**Not ready** — this is a new feature area, not a config toggle. But the platform's foundation is unusually well-suited for it: template approval workflow, opt-in flag, filterable custom fields, and delivery webhooks are already production-grade. A first campaign MVP (import → upsert → filter → send approved template → track status) is a realistic fork milestone. Plan for a separate "Campaigns" module with new DB migrations, an upload flow, a segmented audience builder, and a send queue with Meta rate-limit awareness.

---

## 2. How to set the agent purpose (sales agent + human handoff)

### Where it lives

Settings → **Agentes** tab — `src/features/settings/components/settings-shell.tsx:58`, `src/features/agents/components/agents-tab.tsx`. Each workspace has exactly **3 agents**: `setter`, `soporte`, `agendamiento` — `supabase/migrations/20260609000003_agents.sql:11`. **Exactly one can be active** (DB-enforced partial unique index `uq_agents_one_active`).

### The setup steps for your use case (sales agent + handoff on buying interest)

1. **Activate the Setter agent** (its tagline is literally *"Califica leads y agenda citas"*) — `src/features/agents/lib/agent-meta.ts:14`. Only one agent is active at a time.
2. **Write the sales prompt.** Use the guided prompt editor: the prompt is stored as a `scope='mode'`, `scope_ref='setter'` prompt and resolved at runtime (`guided-prompt-editor.tsx:43`, `prompt-resolver.ts`). Add **rules/restrictions** guardrails (e.g., "if the customer expresses buying interest, transfer to a human").
3. **Configure the qualification engine** (Setter Advanced Config): questions with weights, knockout rules, scoring threshold, and the **post-action** — `src/features/agents/components/setter-advanced-config.tsx`. Post-action options: `send_template`, `create_hl_opportunity`, **`handoff`**, `add_tag` (line 18).
   - For your goal, set **post-action = `handoff`**: when the LLM scores a lead above the threshold, the engine automatically transitions the conversation to `handoff_pending` → your team takes over — `src/features/inbox/services/buffer.ts:722` (`executeSetterPostAction` → `applyTransition(..., "handoff_pending")`).
4. **Enable the tools** it needs: Settings → Tools → `schedule_highlevel`, `check_availability`, `schedule_link` — `src/features/settings/components/tools-catalog.tsx`. (Or just `schedule_link` if you prefer a generic booking link.)
5. **Connect HighLevel** for real calendar booking + deal creation (Settings → Integraciones) — `src/features/settings/components/integrations-tab.tsx` (`HighLevelSection`).

### How the runtime decides

- The active agent's `type` selects the prompt **mode** — `src/features/inbox/services/buffer.ts:336-342`.
- Setter scoring runs only when the active agent is a **setter** — `buffer.ts:477`. It persists `lead_score`, `lead_qualified`, `lead_summary`, `setter_knocked_out` into `contacts.custom_fields`, and moves the CRM stage to `qualified`/`lost` — `buffer.ts:633-652`.

### Human handoff mechanics (already a first-class feature)

- State machine with `ai_active / human_active / handoff_pending / waiting_reply / paused / closed` — `src/features/inbox/services/state-machine.ts`.
- Handoff triggers:
  1. **Keyword detection** in the contact's message ("hablar con", "agente humano", "con una persona", …) — `state-machine.ts:69`, wired in `decision-engine.ts:69`.
  2. **Setter post-action `handoff`** when a lead qualifies.
  3. **Manual takeover** — agents click "take" in the inbox (`/api/conversations/[id]/take`) or toggle the AI off (`/api/conversations/[id]/toggle-ai`).
- All transitions funnel through a single chokepoint `applyTransition()` — `decision-engine.ts:124` — which sends the contact an acknowledgement ("someone will be with you shortly") — `src/features/inbox/services/handoff-notifier.ts:131`.

### One caveat to plan for

**Notifying your TEAM over WhatsApp is NOT implemented** (team numbers have no open 24h window, and that requires an approved HSM template) — `handoff-notifier.ts:9`. The escalation channel today is the **in-app inbox** (a human agent sees the conversation and takes it). If you need WhatsApp push notifications to your sales reps, that's a small addition built on the template engine.

### Verdict

Your use case (sales setter + human handoff on buying interest) is exactly what the **Setter** agent type was built for. It's configuration, not development — aside from the optional team-WhatsApp notification.

---

## 3. Switching to Zoho CRM — how hard, and what you'd rebuild

### Today's HighLevel integration surface (everything that references a CRM)

1. **`src/features/inbox/services/highlevel-client.ts`** — the entire client: contact upsert/sync (both directions), opportunity creation, pipeline listing, appointment creation. Auth = a **long-lived Private Integration Token (PIT)**, no OAuth, no refresh.
2. **Tools** — `src/features/tools/tools/schedule-highlevel.ts` (book in HL calendar), `src/features/tools/tools/check-availability.ts` (HL free-slots). `schedule-link.ts` is generic (static URL) and CRM-agnostic.
3. **Setter post-action `create_hl_opportunity`** — `buffer.ts:772`, backed by `createHLOpportunity` (`highlevel-client.ts:388`).
4. **Contact sync call sites** — `syncContactToHL` fired from `contact-actions.ts` (updateContact, manual sync) and from the setter `add_tag` action; plus an inbound sync webhook — `src/app/api/webhooks/highlevel/route.ts`.
5. **Schema** — `integrations.provider` enum contains `'highlevel'` (foundation.sql:82); `contacts.hl_contact_id` column (foundation.sql:185); `appointments.hl_appointment_id` column (foundation.sql:540); credentials/config keys `highlevel_pit`, `location_id`, `calendar_id`, `pipeline_id`, `pipeline_stage_id`.
6. **Settings UI** — the HighLevel section with PIT / Location / Calendar / Pipeline selectors — `integrations-tab.tsx:520`.

### What switching to Zoho CRM actually requires

| HighLevel concept | Zoho CRM equivalent | Rebuild required |
| --- | --- | --- |
| Auth: static PIT token | **OAuth2** (grant token → refresh token rotation; scopes like `ZohoCRM.modules.ALL`) | New auth flow + token refresh + storage (`integrations.oauth_tokens` JSONB column already exists — foundation.sql:437). **This is the biggest auth difference.** |
| Contact upsert by phone | Leads/Contacts modules; upsert uses duplicate-check fields (default: **Email** for Leads/Contacts) | Map `firstName/lastName/phone` → Zoho fields; phone-based dedup needs a custom unique field or the `X-EXTERNAL` external-ID header. |
| Opportunity in pipeline/stage | **Deals** module with Deal Pipelines/Stage picklists | Rewrite `createHLOpportunity` → create Zoho Deal. |
| Calendar booking + free-slots | **No native equivalent** in Zoho CRM (there's an Appointments module for CRM-side records, but real-time slot booking is Zoho **Bookings**/**Meeting** or a third-party calendar) | Biggest functional gap. Either integrate Zoho Bookings or keep a generic booking link (`schedule_link` tool) — no code for a link. |
| Inbound contact-sync webhook | Zoho webhooks (different payload + signing) | Rewrite the webhook route + verification. |
| API base + version | `services.leadconnectorhq.com` / v2021-07-28 → `www.zohoapis.com/crm/v8` | New client module. |

Per Zoho CRM v8 docs (fetched via Context7, section 6): creating records supports up to **100 records per call** (`POST /{module}` returns 200/207), custom fields are created via `POST /settings/fields`, and upsert honors per-module duplicate-check fields.

### Good news

- The CRM is **optional per workspace** (`integrations.enabled`); the inbox, agent engine, templates, KB, and handoff all work without it.
- The integration surface is **well-isolated**: one client module + two tools + one setter action + one webhook + one settings section. It does not leak across the agent engine.

### Recommended approach

Introduce a **thin CRM provider interface** behind the existing client's shape (`getConfig`, `syncContact`, `createOpportunity`, `bookAppointment`, `getAvailability`, `verifyWebhook`) and implement two backends (HighLevel + Zoho). That keeps the agent/inbox untouched and lets you ship Zoho incrementally.

**Verdict: medium–high.** Realistically 1–3 weeks of focused work, dominated by (a) Zoho OAuth2 token management and (b) the calendar-booking gap (plan to use Zoho Bookings or a booking link instead of HL calendars).

---

## 4. VPS + Caddy + PostgreSQL (replacing Supabase and Vercel) — viability

**Verdict: fully viable, with a crucial fork in the road.** There are two very different paths, and they differ by *weeks* of work.

### What the app actually depends on from Supabase/Vercel today

1. **Postgres + PostgREST** — all data access goes through `@supabase/supabase-js` (browser `createBrowserClient`, server `createServerClient` with cookie auth, and a **service-role** client `createSbClient(URL, SERVICE_ROLE_KEY)` used across `src/features/*/services`).
2. **Auth = Supabase Auth (GoTrue)** — `auth.users`, `auth.uid()` inside RLS policies, `auth_workspace_ids()`/`auth_has_role()` SECURITY DEFINER helpers (foundation.sql:135-153), cookie-session refresh in `src/lib/supabase/server.ts` and `middleware.ts` (`supabase.auth.getUser()`), plus the login/signup/forgot/reset flows.
3. **Realtime** — inbox subscribes to `postgres_changes` over the Supabase Realtime websocket (`use-realtime-messages.ts`, `use-realtime-conversations.ts`); `supabase_realtime` publication + `REPLICA IDENTITY FULL` in foundation.sql:572. CSP allows `wss://*.supabase.co` (next.config.ts:10).
4. **Storage** — private `whatsapp-media` bucket with RLS policies + signed URLs for inbound media (`media-handler.ts`; migration `20260608000007_media_storage.sql`).
5. **Extensions** — `pgcrypto`, `vector` (pgvector), `pg_trgm`, `pg_cron`, `pg_net`. All are plain-Postgres or easily installable except **`pg_net`** (Supabase-authored; compiles from GitHub `supabase/pg_net`).
6. **Vercel-specific runtime bits** — `export const schedule` (Vercel Cron) in `src/app/api/cron/buffer-flush/route.ts`, and `after()` (best-effort post-response work) in the YCloud webhook. Note: the buffer-flush cron is **already implemented inside Postgres** with `pg_cron + pg_net → net.http_get(/api/cron/buffer-flush)` (`supabase/cron/schedule-buffer-flush.sql`), so it runs identically on a VPS without Vercel Cron.

### Path A — Self-host the Supabase suite on the VPS (recommended, minimal code change)

Run the same stack on Ubuntu via Docker Compose: **PostgreSQL + GoTrue (auth) + PostgREST + Realtime + Storage**, with the extensions above. Because the app speaks to Supabase over HTTP (PostgREST), Auth, Realtime, and Storage, pointing env vars at your own domains keeps `auth.uid()`, RLS, cookie sessions, realtime, and buckets working with **near-zero application changes**.

Changes required:

- **Infra (new):** `docker-compose.yml` for the Supabase stack, a `Caddyfile` (reverse proxy + automatic HTTPS), a systemd unit or container for the Next.js app (`next start`, or `output: 'standalone'`).
- **`next.config.ts`:** update the CSP `connect-src` (remove `*.supabase.co` / `wss://*.supabase.co`, add your domains); consider `output: 'standalone'`.
- **`.env`:** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` now point to your self-hosted endpoints; keep `OPENROUTER_*`, `ENCRYPTION_KEY`, `BUFFER_PROCESS_SECRET`, `CRON_SECRET`, `NEXT_PUBLIC_APP_URL=https://your-domain`.
- **Cron:** run `supabase/cron/schedule-buffer-flush.sql` (filled with your VPS URL + CRON_SECRET) — pg_cron hits your own domain.
- **Webhooks:** the YCloud webhook URL is built from `window.location.origin`, so it becomes `https://your-domain/api/webhooks/ycloud?wsid=…` automatically — TLS handled by Caddy.
- **Background processing:** the webhook's `after()` fast-path works on a persistent Node process; you can additionally run a tiny worker (`setInterval`/`node-cron` calling `/api/internal/buffer/process` or importing `processNextBatch`) for reliability.
- **`scripts/setup.mjs`:** the Vercel/Supabase CLI bits become optional; the mechanical steps (env, migrations via `psql`, cron SQL) are trivial to do manually.

Install notes: Next.js 16 needs Node 20.9+/22+ (Ubuntu 24.04 ships 18.x — install via nvm). `pg_cron` is packaged with PostgreSQL on Ubuntu; `pgvector` and `pg_net` install from source. Give the DB a dedicated RAM/SSD since it runs embeddings (pgvector HNSW) and the whole inbox.

### Path B — Vanilla PostgreSQL + replace each Supabase service (high effort, near-rewrite)

Replace PostgREST/supabase-js with a Postgres driver (node-postgres / Drizzle / Prisma), GoTrue with Auth.js/Lucia/custom JWT, Realtime with polling/SSE, and Storage with S3/MinIO. This means reworking:

- Every data-access call site (hundreds of `supabase.from(...)` chains, RPC calls like `claim_next_batch`/`cancel_batch`, and the FK-join `.select("... prompt_versions!active_version_id(...)")` shapes).
- RLS: policies keyed on `auth.uid()` and the SECURITY DEFINER helpers become meaningless → either drop RLS and enforce in the app layer, or emulate the GoTrue `auth` schema (`auth.uid()` reads JWT claims) — both are significant.
- The service-role bypass pattern (`svc()` in every service) → a connection pool with a privileged DB role.
- The realtime inbox (live messages) and the media storage pipeline.

**Verdict: Path A is the sane choice** for a fork (days of infra work, no app rewrite). Choose Path B only if you explicitly want zero Supabase code and are prepared for a multi-week refactor.

---

## 5. Product catalog, pricing, and how the agent gets company context

### Can you store products/services in the DB today?

**No dedicated catalog exists.** The schema (foundation migration) has 20 tables — workspaces, users, memberships, permissions, contacts, conversations, message_batches, messages, business_info, prompts, prompt_versions, templates, tools, tool_configs, integrations, kb_documents, kb_chunks, setter_configs, schedules, appointments, events — but **no `products` / `services` / `inventory` table**. There is no place to store name, variations, price, or stock/state as structured data.

The two closest existing containers:

- **Knowledge Base** (`kb_documents` / `kb_chunks` + pgvector) — where you'd put product descriptions, pricing sheets, and catalog text today. Searchable semantically, but **not structured** (no price fields, no stock logic, no filter on variations).
- **`business_info.structured` JSONB** — a small bag for business profile data; fine for company name/address/hours, too small for a catalog.

### Which context strategy is implemented here? (important)

The platform deliberately does **NOT** send "full company context" on every interaction. It uses a layered approach:

1. **Small static context — always sent (every turn).** Into every system prompt goes:
   - Current date/time + timezone (`buildNowContext`) — `src/features/inbox/services/business-info.ts:61`.
   - **`business_info`** (structured JSONB + free_text) — `business-info.ts:77`. This is the only "company" blob that is fully injected every time; keep it small.
   - The **agent's mode-scoped prompt** + guardrails (rules/restrictions).
   - The rolling **conversation summary** — `buffer.ts:365`.

2. **RAG — retrieved per turn, NOT sent wholesale.** This is the primary mechanism for broad company knowledge:
   - Every inbound turn calls `searchKb(workspaceId, mergedText, 3)` — `src/features/inbox/services/buffer.ts:344`. The **customer's current message** is embedded (`text-embedding-3-small` via OpenRouter) and a pgvector cosine search (`match_kb_chunks` RPC) returns the **top-3 chunks**, which are the only KB content injected — `src/features/inbox/services/kb-service.ts:157`.
   - Documents are ingested with chunking (500 chars / 50 overlap) + embeddings into `kb_chunks` — `kb-service.ts:29`, and URLs can be scraped into the KB (`url-scraper.ts`).
   - So the answer to "is the full context sent every time?": **No.** Only the most relevant snippets are fetched on demand, per turn.

3. **Tool / function calling — on-demand side effects.** The agent runs with AI SDK tool-calling over OpenRouter (`generateWithTools` — `src/features/inbox/services/openrouter.ts:283`). The LLM *decides* when to call a tool. Today's catalog is: `schedule_highlevel`, `check_availability`, `schedule_link`, `custom_webhook`, `echo` (`src/features/tools/registry.ts`, `src/features/tools/index.ts`). **There is no tool that queries a product database.** The closest is `custom_webhook`, which can POST to any external system you configure (e.g., your own product-search endpoint) — `src/features/tools/tools/custom-webhook.ts`.

### So, which strategy would you use for selling?

For a catalog + price + state, the **function-calling** approach is the right fit (matches what's already built for scheduling):

- Add a `products` table (name, SKU, description, category, variations/options JSONB, price, currency, `active`/stock state, images) — a new migration.
- Add a **`search_products` tool** (`src/features/tools/tools/`) with a schema like `{ query: string, category?, max_price? }` that queries Postgres and returns matching products with prices/stock. Register it in the tool registry + seed it in `tools` so it appears in Settings → Tools.
- Keep the **KB as the semantic layer**: embed product descriptions/pricing docs so RAG surfaces them even when the customer describes a product in their own words; the structured tool then confirms price/availability.

You can also lean on **RAG alone** for a quick win (upload a catalog document to the KB and the agent will answer from it), but without structured price/stock fields the agent can't reliably filter "under X price" or check stock — that needs the tool.

### Verdict

Products/services with details, variations, price and state are **not supported today**; they belong in a new `products` table + a `search_products` tool (function calling), with the KB as a complementary semantic layer. This is medium effort and reuses the existing tool-calling machinery — the pattern is already proven by `check_availability`/`schedule_highlevel`.

---

## 6. Human handoff and scaling to two (or more) sales agents

### How handoff works today (recap + exact mechanics)

- **State machine:** `ai_active → handoff_pending → human_active`, plus `waiting_reply / paused / closed` — `src/features/inbox/services/state-machine.ts`.
- **Three ways a conversation enters `handoff_pending`:**
  1. **Keyword trigger** — the customer writes "hablar con…", "agente humano", "con una persona", etc. (`detectsHandoffTrigger`, hard-coded Spanish phrases) — `state-machine.ts:69`, wired in `decision-engine.ts:69`.
  2. **Setter post-action `handoff`** — when the setter scores a lead above threshold — `buffer.ts:722`.
  3. **Manual** — a human requests it from the UI.
- **All transitions funnel through one chokepoint** `applyTransition()` — `decision-engine.ts:124` — which flips `ai_enabled`, logs an `events` row, and fires the contact acknowledgement ("someone will be with you shortly") — `handoff-notifier.ts:131`.
- **Taking the conversation:** `POST /api/conversations/[id]/take` — valid **only** from `handoff_pending`, transitions to `human_active`, and assigns the conversation to the **user who took it** (`assigned_to = user.id`) — `src/app/api/conversations/[id]/take/route.ts:47`. The AI stays off while `human_active`.
- An agent can also **toggle the AI off/on** per conversation (`/api/conversations/[id]/toggle-ai`) and reply directly; every human message marks the conversation `human_active`.

### Can you add two human sales agents and split traffic?

**Yes at the team level — but it's manual, shared-queue, first-come-first-served.**

- **Multiple humans per workspace is fully supported:** add as many users as you like with role `agent` (or `manager`) via Settings → Equipo (`src/features/settings/components/team-tab.tsx`; `memberships` table, roles `admin/manager/agent/viewer` — foundation.sql:74).
- **Shared inbox:** the inbox lists *all* workspace conversations (no per-agent filter), with tabs `All / AI / Human / Handoff` — `src/app/(main)/inbox/page.tsx:53`, `inbox-layout.tsx:16`. Every agent sees the same `handoff_pending` queue.
- **Assignment is contention-based:** a conversation is bound to a single `assigned_to` (one human). Whichever agent clicks **Take** first wins that conversation; there is no conflict (the route only accepts `handoff_pending`, so once taken it's gone from the queue). Two agents *can* therefore share the load, but there is **no automatic distribution**.

### Gaps to scale fairly (what a fork would add)

1. **Round-robin / load-balanced auto-assignment** of `handoff_pending` conversations across the team (e.g., assign on transition, or a "next available" claim).
2. **Per-agent queues and filters** (`assigned_to = me`, unassigned, etc.) in the inbox.
3. **Re-assignment / release** — today there's no "release back to pool" or "assign to colleague" endpoint (the take route only allows `handoff_pending → human_active`).
4. **Human-availability/status** (online/away) and busy-notification routing.
5. **Team notifications** — as noted in section 2, there's no WhatsApp push to the sales team when a conversation lands in handoff; escalation is in-app only.

### Verdict

Adding two (or more) sales agents is **today just configuration** (invite them with `agent` role; they share the inbox and take conversations manually). It works for a small team, but true "AI scales conversations to both agents" (automatic distribution, fair queues, notifications, reassignment) is **not built** — that's a low–medium effort feature on top of the existing state machine and `assigned_to` model.

---

## 7. Context7 MCP — access and YCloud / Zoho docs

**Yes, the Context7 MCP server is available and working in this environment.**

- `list_mcp_resources` / `list_mcp_resource_templates` return no file-like resources (Context7 is a doc-fetching server, not a resource server) — but the **`resolve-library-id`** and **`query-docs`** tools work.
- Resolved library IDs:
  - **YCloud API** → `/websites/ycloud_reference` (Source reputation: High, 2,062 code snippets; also `/websites/ycloud`). Use the reference ID for accurate API details.
  - **Zoho CRM** → `/websites/zoho_crm_developer_api_v8` (Source reputation: High, 9,104 snippets).
- Docs I pulled during this research (cited in sections above):
  - **YCloud:** sending a WhatsApp template with variables (`POST /v2/whatsapp/messages`, `components` → `parameters` must be flat text entries), async enqueueing, `filterUnsubscribed`/`filterBlocked` flags, `whatsapp.message.updated` delivery/read webhook examples, and WhatsApp error codes (`130429` throughput rate limit, `131048` spam rate limit, `131000`). This directly informs the campaign throttling design in section 1.
  - **Zoho CRM v8:** create records (`POST /Leads`), up to **100 records per call**, 200/207 multi-status responses, custom fields (`POST /settings/fields`), upsert duplicate-check fields (default Email for Leads/Contacts), and external-ID lookups via the `X-EXTERNAL` header. This directly informs the Zoho switch in section 3.

Recommended: keep Context7 (YCloud reference + Zoho v8) pinned for future implementation work on the fork.

---

## 8. Recommended fork scope & priorities

Based on this analysis, a sensible sequencing for the fork:

1. **P0 — Deployment architecture (Q4, Path A).** Self-hosted Supabase stack + Caddy on Ubuntu. Low code risk, unblocks everything else, and removes Vercel/Supabase-hosted dependencies. (Days.)
2. **P1 — Campaigns MVP (Q1).** CSV upload → upsert contacts (with `opt_in` + consent) → audience filter on `tags`/`stage`/`custom_fields` → select approved template → queued sends with Meta rate-limit backoff → status dashboard. Reuses `dispatchTemplate` + existing webhooks. (New feature area; ~2–4 weeks.)
3. **P1 — Sales-agent polish (Q2).** Mostly configuration: activate the Setter, write the sales prompt, wire qualification → `handoff` post-action, enable scheduling tools. Optionally add team-WhatsApp handoff notifications. (Days; small features.)
4. **P1 — Product catalog + `search_products` tool (Q5).** New `products` table (variations/price/stock) + a function-calling tool that queries it; keep the KB as the semantic layer for product descriptions. Reuses the existing tool-calling machinery. (~1–2 weeks.)
5. **P2 — Multi-agent handoff routing (Q6).** Round-robin/auto-assignment of `handoff_pending` conversations, per-agent queues, reassignment, and (optionally) team WhatsApp notifications. (~1 week.)
6. **P2 — Zoho CRM adapter (Q3).** Add a CRM provider interface; implement Zoho (OAuth2 + Deals + Bookings/link calendar) alongside HighLevel. (1–3 weeks when reached.)

**Risks to plan for:** Meta spam/quality thresholds during bulk sends (mitigate with consent, opt-out handling, throttling, and per-number quality monitoring); the Zoho calendar gap; product data freshness/duplication between the catalog, the KB and any CRM; and — if Path B is ever chosen — the auth/RLS/realtime rewrite.
