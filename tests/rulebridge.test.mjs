import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  autoFixRules,
  buildSyncBundle,
  convertRules,
  detectFormat,
  lintRules,
} from "../cli/rulebridge.mjs";

test("detectFormat identifies all 7 agent rule formats by filename or content", () => {
  assert.equal(detectFormat("# Rules", "AGENTS.md"), "agents");
  assert.equal(detectFormat("# Rules", "CLAUDE.md"), "claude");
  assert.equal(detectFormat("# Rules", "GEMINI.md"), "gemini");
  assert.equal(detectFormat("# Rules", ".cursor/rules/api.mdc"), "cursor-mdc");
  assert.equal(detectFormat("# Rules", ".cursorrules"), "cursorrules");
  assert.equal(detectFormat("# Rules", ".github/copilot-instructions.md"), "copilot");
  assert.equal(detectFormat("# Rules", ".windsurfrules"), "windsurf");
  assert.equal(detectFormat("---\nglobs: \"*.ts\"\nalwaysApply: true\n---\n# Hi"), "cursor-mdc");
  assert.equal(detectFormat("@AGENTS.md\nUse /compact"), "claude");
});

test("lintRules flags unquoted .mdc globs, non-boolean alwaysApply, leaked @imports, mixed pkg managers, dup H2, and local paths", () => {
  const fakeSecret = ["api", "_key=", "demo", "Placeholder", "Value1234567890"].join("");
  const broken = [
    "---",
    "description: Broken rules",
    "globs: **/*.tsx",
    'alwaysApply: "yes"',
    "---",
    "@docs/spec.md",
    "## Testing",
    "Run npm test and pnpm test.",
    "## Testing",
    "Write clean code.",
    "Path: /Users/alice/dev/repo",
    fakeSecret,
  ].join("\n");

  const report = lintRules(broken, { filePath: ".cursor/rules/ui.mdc" });
  const ids = new Set(report.findings.map((f) => f.id));

  assert.ok(ids.has("RB-02"), "Should flag unquoted YAML glob alias");
  assert.ok(ids.has("RB-03"), "Should flag non-boolean alwaysApply");
  assert.ok(ids.has("RB-04"), "Should flag leaked Claude @import in .mdc");
  assert.ok(ids.has("RB-05"), "Should flag mixed npm + pnpm");
  assert.ok(ids.has("RB-06"), "Should flag duplicate H2 headings");
  assert.ok(ids.has("RB-09"), "Should flag vague fluff");
  assert.ok(ids.has("RB-10"), "Should flag hardcoded /Users/ path");
  assert.ok(ids.has("RB-11"), "Should flag hardcoded credential pattern");
  assert.ok(report.score < 50, `Expected low score, got ${report.score}`);
});

test("lintRules scores a clean canonical AGENTS.md at 100/100", () => {
  const clean = [
    "# AGENTS.md",
    "",
    "## Commands",
    "- Run `pnpm test` and `tsc --noEmit` before committing.",
    "",
    "## Safety",
    "- Never commit `.env` or edit applied files in `migrations/`.",
  ].join("\n");

  const report = lintRules(clean, { filePath: "AGENTS.md" });
  assert.equal(report.score, 100);
  assert.equal(report.findings.length, 0);
});

test("autoFixRules quotes .mdc globs, normalizes alwaysApply, strips @imports, and deduplicates H2", () => {
  const broken = [
    "---",
    "description: API rules",
    "globs: *.ts",
    'alwaysApply: "yes"',
    "---",
    "@docs/api.md",
    "## Testing",
    "Run `pnpm test`.",
    "## Testing",
    "Never commit `.env`.",
  ].join("\n");

  const fixed = autoFixRules(broken, "cursor-mdc");
  assert.ok(fixed.includes('globs: "*.ts"'), "Should quote glob pattern");
  assert.ok(fixed.includes("alwaysApply: true"), "Should normalize boolean");
  assert.ok(!fixed.includes("@docs/api.md"), "Should convert @import for non-Claude target");
  assert.equal((fixed.match(/^## Testing$/gm) || []).length, 1, "Should deduplicate H2 heading");

  const recheck = lintRules(fixed, { filePath: ".cursor/rules/api.mdc" });
  assert.equal(recheck.errors, 0, `Expected 0 errors after auto-fix, got ${JSON.stringify(recheck.findings)}`);
});

test("convertRules and buildSyncBundle generate valid 6-agent single-source bridges", () => {
  const agents = "# AGENTS.md\n\n## Verification\nRun `npm test`.\n\n## Safety\nNever commit `.env`.\n";
  const claudeBridge = convertRules(agents, "claude", { bridgeToAgents: true });
  assert.ok(claudeBridge.startsWith("@AGENTS.md"), "Claude bridge must start with @AGENTS.md");
  assert.equal(lintRules(claudeBridge, { filePath: "CLAUDE.md" }).score, 100);

  const bundle = buildSyncBundle(agents);
  assert.deepEqual(Object.keys(bundle).sort(), [
    ".cursor/rules/agents-bridge.mdc",
    ".github/copilot-instructions.md",
    ".windsurfrules",
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
  ]);
  for (const [relPath, content] of Object.entries(bundle)) {
    const res = lintRules(content, { filePath: relPath });
    assert.equal(res.errors, 0, `Bundle file ${relPath} should have 0 lint errors`);
  }
});

test("CLI audit and sync subcommands execute cleanly end-to-end", () => {
  const dir = mkdtempSync(join(tmpdir(), "rulebridge-test-"));
  try {
    const agentsFile = join(dir, "AGENTS.md");
    writeFileSync(agentsFile, "# AGENTS.md\n\n## Checks\nRun `npm test`.\n\n## Safety\nNever commit `.env`.\n", "utf8");

    execFileSync("node", [resolve(process.cwd(), "cli/rulebridge.mjs"), "sync", agentsFile, "--out", dir], {
      encoding: "utf8",
    });

    const out = execFileSync(
      "node",
      [resolve(process.cwd(), "cli/rulebridge.mjs"), "audit", dir, "--json", "--fail-on-error"],
      { encoding: "utf8" }
    );
    const parsed = JSON.parse(out);
    assert.ok(Array.isArray(parsed) && parsed.length >= 6, "Audit should discover all synced files");
    assert.ok(parsed.every((r) => r.errors === 0), "All synced files must pass audit with 0 errors");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("index.html has zero external CDN dependencies and valid inline JS syntax", () => {
  const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
  assert.equal(/<script[^>]+src=["']https?:/i.test(html), false, "No external script CDNs allowed");
  assert.equal(/<link[^>]+href=["']https?:/i.test(html), false, "No external stylesheet CDNs allowed");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "Inline script block must exist");
  new Function(match[1]);
});
