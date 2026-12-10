// Repo code rules checked mechanically (spec v12 R3); used by guard-staged.mjs and runnable alone.
//   node scripts/code-rules.mjs            every src/**/*.ts file, one finding per line, exit 1 if any
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Model and cloud vendor SDKs; CLAUDE.md: "No vendor SDK import outside src/providers/". */
export const VENDOR_SDKS = ["@anthropic-ai/sdk", "@google/genai", "google-auth-library", "voyageai", "openai"];

const COMMENT_RULE = 'CLAUDE.md: "Comments: one line"; reasons go to docs/design-notes.md';
const VENDOR_RULE = 'CLAUDE.md: "No vendor SDK import outside src/providers/"';

/** Multi-line comments (a block comment over several lines, or two or more // lines in a row) and vendor imports. */
export function codeRuleFindings(file, text) {
  const path = file.replace(/\\/g, "/");
  if (!/^src\/.*\.ts$/.test(path)) return [];
  const findings = [];
  const lines = text.split(/\r?\n/);
  let run = 0;
  let inBlock = -1;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (inBlock >= 0) {
      if (t.includes("*/")) { findings.push(`${path}:${inBlock + 1}: multi-line comment (${COMMENT_RULE})`); inBlock = -1; }
      return;
    }
    if (/^\/\*/.test(t) && !t.includes("*/")) { inBlock = i; return; }
    if (/^\/\//.test(t)) {
      run += 1;
      if (run === 2) findings.push(`${path}:${i}: multi-line comment (${COMMENT_RULE})`);
    } else run = 0;
    if (!path.startsWith("src/providers/")) {
      const m = /^\s*import\b.*from\s+["']([^"']+)["']/.exec(line) ?? /\bimport\(\s*["']([^"']+)["']\s*\)/.exec(line);
      if (m && VENDOR_SDKS.some((v) => m[1] === v || m[1].startsWith(`${v}/`))) findings.push(`${path}:${i + 1}: ${m[1]} imported outside src/providers (${VENDOR_RULE})`);
    }
  });
  return findings;
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const findings = walk("src").flatMap((f) => codeRuleFindings(f, readFileSync(f, "utf8")));
  for (const f of findings) console.log(f);
  console.log(`${findings.length} findings`);
  process.exit(findings.length ? 1 : 0);
}
