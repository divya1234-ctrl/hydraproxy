#!/usr/bin/env node
/**
 * Keeps the Deno mirror of the rule engine in step with the source of truth.
 *
 * The edge function runs on Deno and cannot import from `src/`, so the engine is
 * duplicated at `supabase/functions/mcp-proxy/ruleEngine.ts` — beside the function,
 * because the deployer bundles each function from its own directory. PRD requirement:
 * the proxy and the replay harness must apply rules *identically*, which only holds if
 * the two files never drift.
 *
 *   node scripts/sync-rule-engine.mjs           # write the mirror
 *   node scripts/sync-rule-engine.mjs --check   # fail if the mirror is stale (CI)
 *
 * The comparison ignores whitespace-only differences so a formatter touching either
 * file does not trip CI; any change to the code itself still does.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "src/shared/ruleEngine.ts");
const mirror = resolve(root, "supabase/functions/mcp-proxy/ruleEngine.ts");

const banner = [
  "// ⚠️ GENERATED FILE — DO NOT EDIT.",
  "// Kept in step with src/shared/ruleEngine.ts by `npm run sync:rules`, so the",
  "// `mcp-proxy` edge function (Deno, cannot import from src/) interprets repair rules",
  "// exactly as the dashboard and the replay harness do. Edit the source instead.",
].join("\n");

/** Whitespace-insensitive fingerprint: ignore CRLF, trailing spaces and blank lines. */
function normalize(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .join("\n");
}

const sourceText = readFileSync(source, "utf8");
const payload = `${sourceText.replace(/\s+$/, "")}\n`;
const generated = `${banner}\n\n${payload}`;
const checkOnly = process.argv.includes("--check");

if (checkOnly) {
  const current = existsSync(mirror) ? readFileSync(mirror, "utf8") : "";
  // Drop the banner from the mirror before comparing bodies.
  const currentBody = current.split("\n").slice(banner.split("\n").length).join("\n");

  if (normalize(currentBody) !== normalize(payload)) {
    console.error(
      "✖ supabase/functions/mcp-proxy/ruleEngine.ts has drifted from src/shared/ruleEngine.ts.\n" +
        "  Run `npm run sync:rules` and commit the result.",
    );
    process.exit(1);
  }
  console.log("✔ rule engine mirror is in sync");
} else {
  writeFileSync(mirror, generated);
  console.log("✔ wrote supabase/functions/mcp-proxy/ruleEngine.ts");
}
