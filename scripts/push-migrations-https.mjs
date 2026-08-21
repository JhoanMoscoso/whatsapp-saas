#!/usr/bin/env node
/**
 * push-migrations-https.mjs
 *
 * Applies supabase/migrations/*.sql through the Supabase Management API over
 * HTTPS (port 443), for networks where outbound 5432/6543 is blocked.
 *
 * This is a fallback for `supabase db push`. It uses the same Management API
 * channel that scripts/setup.mjs already uses for site-url and cron-apply.
 *
 * Usage:
 *   export SUPABASE_ACCESS_TOKEN='sbp_...'     # dashboard → account → tokens
 *   export SUPABASE_PROJECT_REF='amwnvpwaeckkyzcbpeke'
 *   node scripts/push-migrations-https.mjs --dry-run
 *   node scripts/push-migrations-https.mjs
 *
 * Place in scripts/. Delete once direct DB access works — `supabase db push`
 * is the supported path and this is a workaround.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
const REF = process.env.SUPABASE_PROJECT_REF;
const DRY_RUN = process.argv.includes("--dry-run");
const MIGRATIONS_DIR = "supabase/migrations";

if (!TOKEN || !REF) {
  console.error("Missing SUPABASE_ACCESS_TOKEN or SUPABASE_PROJECT_REF.");
  process.exit(1);
}

const API = `https://api.supabase.com/v1/projects/${REF}/database/query`;

async function runSql(query) {
  const res = await fetch(API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Parses "20260608000000_foundation.sql" → { version, name }. */
function parseFilename(file) {
  const m = file.match(/^(\d+)_(.+)\.sql$/);
  if (!m) return null;
  return { version: m[1], name: m[2] };
}

async function main() {
  console.log(`Project: ${REF}`);
  console.log(`Endpoint: ${API}`);
  console.log(DRY_RUN ? "MODE: dry run\n" : "MODE: apply\n");

  // Connectivity check — fails fast with a clear message if the token is wrong.
  try {
    await runSql("select 1 as ok;");
    console.log("Management API reachable.\n");
  } catch (err) {
    console.error("Cannot reach the Management API.");
    console.error(String(err.message).slice(0, 400));
    process.exit(1);
  }

  // Ensure the migration ledger exists (a fresh project has no history table).
  await runSql(`
    create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (
      version text primary key,
      name    text,
      statements text[]
    );
  `);

  // Which versions are already recorded?
  const appliedRows = await runSql(
    "select version from supabase_migrations.schema_migrations;",
  );
  const applied = new Set(
    (Array.isArray(appliedRows) ? appliedRows : []).map((r) => r.version),
  );

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  console.log(`Found ${files.length} migration files.`);
  console.log(`Already applied: ${applied.size}\n`);

  for (const file of files) {
    const parsed = parseFilename(file);
    if (!parsed) {
      console.log(`SKIP  ${file} (filename does not match <version>_<name>.sql)`);
      continue;
    }

    if (applied.has(parsed.version)) {
      console.log(`OK    ${file} (already applied)`);
      continue;
    }

    if (DRY_RUN) {
      console.log(`WOULD ${file}`);
      continue;
    }

    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    process.stdout.write(`APPLY ${file} ... `);

    try {
      await runSql(sql);

      // Record it. Escape single quotes in the name defensively.
      const safeName = parsed.name.replace(/'/g, "''");
      await runSql(`
        insert into supabase_migrations.schema_migrations (version, name)
        values ('${parsed.version}', '${safeName}')
        on conflict (version) do nothing;
      `);

      console.log("done");
    } catch (err) {
      console.log("FAILED");
      console.error(`\n  ${String(err.message).slice(0, 1200)}\n`);
      console.error(
        "Stopped. Fix this migration before continuing — later migrations\n" +
          "assume it applied. Nothing after this file was attempted.",
      );
      process.exit(1);
    }
  }

  console.log("\nAll migrations processed.");
  console.log("Verify with F0_VERIFICATION.sql Section B.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
