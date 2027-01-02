import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import {
  autoFixRules,
  buildSyncBundle,
  checkSyncDrift,
  convertRules,
  detectFormat,
  discoverRuleFiles,
  lintRules,
} from "../cli/rulebridge.mjs";

const CLI_PATH = resolve(process.cwd(), "cli/rulebridge.mjs");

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

test("discoverRuleFiles dynamically finds custom .cursor/rules/*.mdc files", () => {
  const dir = mkdtempSync(join(tmpdir(), "rulebridge-discover-"));
  try {
    mkdirSync(join(dir, ".cursor", "rules"), { recursive: true });
    writeFileSync(join(dir, "AGENTS.md"), "# AGENTS.md\n", "utf8");
    writeFileSync(join(dir, ".cursor", "rules", "frontend.mdc"), "# FE\n", "utf8");
    writeFileSync(join(dir, ".cursor", "rules", "backend.mdc"), "# BE\n", "utf8");
    writeFileSync(join(dir, ".cursor", "rules", "README.txt"), "ignore\n", "utf8");

    const found = discoverRuleFiles(dir);
    assert.equal(found.length, 3);
    assert.ok(found.some((p) => p.endsWith("frontend.mdc")));
    assert.ok(found.some((p) => p.endsWith("backend.mdc")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI audit, sync --check, fix --in-place, --min-score, and convert --globs execute end-to-end", () => {
  const dir = mkdtempSync(join(tmpdir(), "rulebridge-test-"));
  try {
    const agentsFile = join(dir, "AGENTS.md");
    const canonical = "# AGENTS.md\n\n## Checks\nRun `npm test`.\n\n## Safety\nNever commit `.env`.\n";
    writeFileSync(agentsFile, canonical, "utf8");

    execFileSync("node", [CLI_PATH, "sync", agentsFile, "--out", dir], { encoding: "utf8" });

    // sync --check passes when all 6 files match
    const checkOk = spawnSync("node", [CLI_PATH, "sync", agentsFile, "--out", dir, "--check"], { encoding: "utf8" });
    assert.equal(checkOk.status, 0, checkOk.stderr);

    // Mutating one synced file causes sync --check to fail with drift details
    writeFileSync(join(dir, "GEMINI.md"), "# Stale rules\n", "utf8");
    const drift = checkSyncDrift(canonical, dir);
    assert.equal(drift.inSync, false);
    assert.deepEqual(drift.drifted, [{ path: "GEMINI.md", reason: "out-of-sync" }]);
    const checkFail = spawnSync("node", [CLI_PATH, "sync", agentsFile, "--out", dir, "--check"], { encoding: "utf8" });
    assert.equal(checkFail.status, 1);
    assert.match(checkFail.stderr, /GEMINI\.md/);

    // Re-sync and verify audit + --min-score 95 passes
    execFileSync("node", [CLI_PATH, "sync", agentsFile, "--out", dir], { encoding: "utf8" });
    const out = execFileSync(
      "node",
      [CLI_PATH, "audit", dir, "--json", "--fail-on-error", "--min-score", "95"],
      { encoding: "utf8" }
    );
    const parsed = JSON.parse(out);
    assert.ok(Array.isArray(parsed) && parsed.length >= 6, "Audit should discover all synced files");
    assert.ok(parsed.every((r) => r.errors === 0 && r.score >= 95));

    // CLI fix --in-place repairs broken .mdc frontmatter
    const brokenMdc = join(dir, ".cursor", "rules", "custom-api.mdc");
    writeFileSync(
      brokenMdc,
      '---\ndescription: API\nglobs: **/*.ts\nalwaysApply: "yes"\n---\nRun `npm test`.\nNever commit `.env`.\n',
      "utf8"
    );
    const lowScore = spawnSync("node", [CLI_PATH, "audit", brokenMdc, "--min-score", "90"], { encoding: "utf8" });
    assert.equal(lowScore.status, 1, "Broken .mdc should fail --min-score 90");

    execFileSync("node", [CLI_PATH, "fix", brokenMdc, "--in-place"], { encoding: "utf8" });
    const fixedAudit = spawnSync("node", [CLI_PATH, "audit", brokenMdc, "--fail-on-error", "--min-score", "95"], {
      encoding: "utf8",
    });
    assert.equal(fixedAudit.status, 0, fixedAudit.stderr);

    // CLI convert supports --globs and --description
    const converted = execFileSync(
      "node",
      [CLI_PATH, "convert", agentsFile, "--to", "cursor-mdc", "--globs", "**/*.ts", "--description", "TS rules"],
      { encoding: "utf8" }
    );
    assert.match(converted, /description: "TS rules"/);
    assert.match(converted, /globs: "\*\*\/\*\.ts"/);
    assert.match(converted, /alwaysApply: false/);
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
