#!/usr/bin/env node
/**
 * RuleBridge CLI — Zero-dependency AI coding agent rules converter,
 * 12-check harness linter, and single-source context sync.
 *
 * Supports: AGENTS.md, CLAUDE.md, .cursor/rules/*.mdc, .cursorrules,
 * .github/copilot-instructions.md, .windsurfrules, GEMINI.md
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const FORMAT_META = {
  agents: { id: "agents", label: "AGENTS.md", defaultPath: "AGENTS.md", supportsFrontmatter: false, supportsImports: false },
  claude: { id: "claude", label: "CLAUDE.md", defaultPath: "CLAUDE.md", supportsFrontmatter: false, supportsImports: true },
  "cursor-mdc": { id: "cursor-mdc", label: "Cursor .mdc", defaultPath: ".cursor/rules/project.mdc", supportsFrontmatter: true, supportsImports: false },
  cursorrules: { id: "cursorrules", label: "Legacy .cursorrules", defaultPath: ".cursorrules", supportsFrontmatter: false, supportsImports: false },
  copilot: { id: "copilot", label: "GitHub Copilot", defaultPath: ".github/copilot-instructions.md", supportsFrontmatter: false, supportsImports: false },
  windsurf: { id: "windsurf", label: "Windsurf", defaultPath: ".windsurfrules", supportsFrontmatter: false, supportsImports: false },
  gemini: { id: "gemini", label: "GEMINI.md", defaultPath: "GEMINI.md", supportsFrontmatter: false, supportsImports: false },
};

export function estimateTokens(text) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return 0;
  const words = cleaned.split(/\s+/).length;
  return Math.max(Math.ceil(cleaned.length / 4), Math.ceil(words * 1.3));
}

export function parseFrontmatter(raw) {
  const text = String(raw || "").replace(/\r\n/g, "\n");
  const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { hasFrontmatter: false, rawFrontmatter: "", fields: {}, body: text };

  const rawFrontmatter = match[1];
  const fields = {};
  for (const line of rawFrontmatter.split("\n")) {
    const kv = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return {
    hasFrontmatter: true,
    rawFrontmatter,
    fields,
    body: text.slice(match[0].length),
  };
}

export function detectFormat(raw, filePath = "") {
  const lower = String(filePath || "").toLowerCase().replace(/\\/g, "/");
  if (lower.endsWith("agents.md")) return "agents";
  if (lower.endsWith("claude.md")) return "claude";
  if (lower.endsWith("gemini.md")) return "gemini";
  if (lower.endsWith(".mdc")) return "cursor-mdc";
  if (lower.endsWith(".cursorrules")) return "cursorrules";
  if (lower.endsWith("copilot-instructions.md")) return "copilot";
  if (lower.endsWith(".windsurfrules")) return "windsurf";

  const text = String(raw || "");
  const fm = parseFrontmatter(text);
  if (fm.hasFrontmatter && ("globs" in fm.fields || "alwaysApply" in fm.fields)) return "cursor-mdc";
  if (/^@[A-Za-z0-9_./-]+\.md\b/m.test(text) || /^\/compact\b/m.test(text)) return "claude";
  if (/#\s*AGENTS\.md/i.test(text)) return "agents";
  if (/#\s*GEMINI\.md/i.test(text)) return "gemini";
  return "agents";
}

export function lintRules(raw, options = {}) {
  const text = String(raw || "").replace(/\r\n/g, "\n");
  const filePath = options.filePath || "";
  const format = options.format || detectFormat(text, filePath);
  const fm = parseFrontmatter(text);
  const lines = text.split("\n");
  const lineCount = lines.length;
  const estTokens = estimateTokens(text);
  const findings = [];

  const add = (id, severity, title, detail, fixable = false) => {
    findings.push({ id, severity, title, detail, fixable });
  };

  // 1. Line & token budget
  if (lineCount > 150 || estTokens > 2000) {
    add(
      "RB-01",
      "warn",
      "Root instruction file exceeds context budget",
      `${lineCount} lines (~${estTokens} tokens). Keep root rules under 150 lines (~2,000 tokens) and link deep specs in docs/.`
    );
  }

  // 2. Broken Cursor .mdc unquoted globs YAML alias
  if (fm.hasFrontmatter && fm.fields.globs !== undefined) {
    const g = fm.fields.globs;
    const isQuoted = (g.startsWith('"') && g.endsWith('"')) || (g.startsWith("'") && g.endsWith("'"));
    if (g && !isQuoted && g.startsWith("*")) {
      add(
        "RB-02",
        "error",
        "Unquoted YAML glob alias in .mdc frontmatter",
        `\`globs: ${g}\` starts with \`*\`, which YAML parsers treat as an alias token. Wrap globs in quotes: \`globs: "${g}"\`.`,
        true
      );
    }
  }

  // 3. Non-boolean alwaysApply in .mdc frontmatter
  if (fm.hasFrontmatter && fm.fields.alwaysApply !== undefined) {
    const val = fm.fields.alwaysApply;
    if (val !== "true" && val !== "false") {
      add(
        "RB-03",
        "error",
        "Non-boolean alwaysApply value in .mdc frontmatter",
        `Found \`alwaysApply: ${val}\`. Cursor expects a strict unquoted boolean (\`true\` or \`false\`).`,
        true
      );
    }
  }

  // 4. Leaked Claude-only @imports or slash commands in non-Claude targets
  const claudeImports = fm.body.match(/^@[A-Za-z0-9_./-]+\.(?:md|txt|json|yml|yaml)\b/gm) || [];
  const slashCmds = fm.body.match(/(?:^|\s)\/(?:compact|clear|init|memory)\b/g) || [];
  if (format !== "claude" && (claudeImports.length > 0 || slashCmds.length > 0)) {
    add(
      "RB-04",
      "error",
      "Claude-specific @import or slash command in cross-agent file",
      `Found ${claudeImports.length} @import(s) and ${slashCmds.length} slash command(s). Non-Claude clients (Codex, Cursor, Copilot, Gemini CLI) ignore or treat these literally.`,
      true
    );
  }

  // 5. Conflicting package managers
  const pkgManagers = [];
  if (/\bnpm\s+(?:run|install|ci|test)\b/.test(fm.body)) pkgManagers.push("npm");
  if (/\bpnpm\s+(?:run|install|add|test)\b/.test(fm.body)) pkgManagers.push("pnpm");
  if (/\byarn\s+(?:run|install|add|test)\b/.test(fm.body)) pkgManagers.push("yarn");
  if (/\bbun\s+(?:run|install|add|test)\b/.test(fm.body)) pkgManagers.push("bun");
  if (pkgManagers.length > 1) {
    add(
      "RB-05",
      "warn",
      "Conflicting package managers referenced",
      `Detected mixed commands for ${pkgManagers.join(", ")}. Standardize on one package manager so agents do not corrupt lockfiles.`
    );
  }

  // 6. Duplicate H2 sections
  const h2Counts = new Map();
  for (const line of fm.body.split("\n")) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) {
      const key = m[1].toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      h2Counts.set(key, (h2Counts.get(key) || 0) + 1);
    }
  }
  const dupH2 = [...h2Counts.entries()].filter(([, c]) => c > 1).map(([k]) => k);
  if (dupH2.length > 0) {
    add(
      "RB-06",
      "warn",
      "Duplicate H2 sections risk contradictory rules",
      `Repeated headings: ${dupH2.join(", ")}. Merge duplicate sections so agents do not oscillate between conflicting instructions.`,
      true
    );
  }

  // 7. Missing runnable verification commands (skip short 2-line @AGENTS.md bridge files)
  const isClaudeBridge = format === "claude" && claudeImports.some((x) => /@AGENTS\.md/i.test(x)) && lineCount <= 12;
  const hasVerifyCmd = /\b(npm\s+test|pnpm\s+test|yarn\s+test|bun\s+test|pytest|cargo\s+test|go\s+test|node\s+--test|tsc\b|eslint\b|ruff\b|vitest\b|jest\b)/i.test(fm.body);
  if (!isClaudeBridge && !hasVerifyCmd) {
    add(
      "RB-07",
      "warn",
      "No runnable build, test, or lint command found",
      "Include exact verification commands (for example `npm test`, `pytest`, or `cargo test`) so coding agents can validate their own edits."
    );
  }

  // 8. Missing safety / protected-path guardrails
  const hasSafety = /\b(\.env|secret|credential|migration|force[- ]push|rm\s+-rf|never\s+commit|do\s+not\s+modify|protected)\b/i.test(fm.body);
  if (!isClaudeBridge && !hasSafety) {
    add(
      "RB-08",
      "info",
      "No explicit safety or protected-path guardrail",
      "State protected paths (like `.env`, lockfiles, or production migrations) and forbidden destructive commands."
    );
  }

  // 9. Vague non-actionable fluff
  const fluffMatches = fm.body.match(/\b(write clean code|follow best practices|be careful|ensure high quality|make sure it works well)\b/gi) || [];
  if (fluffMatches.length > 0) {
    add(
      "RB-09",
      "info",
      "Vague, non-actionable instruction phrasing",
      `Found generic filler (${[...new Set(fluffMatches.map((s) => s.toLowerCase()))].join(", ")}). Replace with concrete linter, formatter, or architectural rules.`
    );
  }

  // 10. Hardcoded machine-specific local paths
  const localPaths = fm.body.match(/(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Z]:\\Users\\[A-Za-z0-9._-]+)/g) || [];
  if (localPaths.length > 0) {
    add(
      "RB-10",
      "error",
      "Hardcoded machine-specific local filesystem path",
      `Found ${localPaths.length} personal path(s) (${localPaths[0]}). Replace with repository-relative paths or environment variables.`
    );
  }

  // 11. Potential embedded credential or key assignment
  const secretRegex = /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key|bearer)\s*[:=]\s*["']?[A-Za-z0-9_\-]{20,}["']?/i;
  if (secretRegex.test(fm.body)) {
    add(
      "RB-11",
      "error",
      "Possible hardcoded credential or token in rule file",
      "Never place real tokens inside tracked rule files. Reference environment variables like `${API_KEY}` instead."
    );
  }

  // 12. Legacy monolithic .cursorrules
  if (format === "cursorrules") {
    add(
      "RB-12",
      "warn",
      "Legacy monolithic .cursorrules format detected",
      "Migrate to scoped `.cursor/rules/*.mdc` files (or a single-source `AGENTS.md` + `agents-bridge.mdc`) so subsystem rules only load when relevant.",
      true
    );
  }

  const penalties = { error: 18, warn: 9, info: 3 };
  let score = 100;
  for (const f of findings) score -= penalties[f.severity] || 0;
  score = Math.max(0, score);

  return {
    format,
    lineCount,
    estTokens,
    score,
    errors: findings.filter((f) => f.severity === "error").length,
    warnings: findings.filter((f) => f.severity === "warn").length,
    infos: findings.filter((f) => f.severity === "info").length,
    findings,
  };
}

export function autoFixRules(raw, targetFormat) {
  const text = String(raw || "").replace(/\r\n/g, "\n");
  const fm = parseFrontmatter(text);
  let body = fm.body;
  const format = targetFormat || detectFormat(text);

  // Strip Claude-only @imports and slash commands for non-Claude targets
  if (format !== "claude") {
    body = body
      .replace(/^@([A-Za-z0-9_./-]+\.(?:md|txt|json|yml|yaml))\s*$/gm, "See `$1` for additional guidelines.")
      .replace(/(?:^|\s)\/(?:compact|clear|init|memory)\b/g, "");
  }

  // Merge duplicate H2 headings by keeping first occurrence and folding subsequent content
  const lines = body.split("\n");
  const out = [];
  const seenH2 = new Set();
  for (const line of lines) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) {
      const key = m[1].toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (seenH2.has(key)) continue;
      seenH2.add(key);
    }
    out.push(line);
  }
  body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";

  if (format === "cursor-mdc") {
    const desc = (fm.fields.description || "Repository engineering guidelines").replace(/^["']|["']$/g, "");
    const globs = (fm.fields.globs || "").replace(/^["']|["']$/g, "");
    const alwaysApply = fm.fields.alwaysApply === "false" ? "false" : "true";
    const fmLines = [
      "---",
      `description: "${desc.replace(/"/g, '\\"')}"`,
      ...(globs ? [`globs: "${globs}"`] : []),
      `alwaysApply: ${alwaysApply}`,
      "---",
      "",
    ];
    return fmLines.join("\n") + body;
  }

  return body;
}

export function convertRules(raw, targetFormat, options = {}) {
  if (!FORMAT_META[targetFormat]) {
    throw new Error(`Unsupported target format: ${targetFormat}`);
  }
  const fixedBody = parseFrontmatter(autoFixRules(raw, targetFormat)).body.trim();

  if (targetFormat === "cursor-mdc") {
    const desc = (options.description || "Repository rules synced from AGENTS.md").replace(/"/g, '\\"');
    const globs = options.globs ? `globs: "${options.globs.replace(/^["']|["']$/g, "")}"\n` : "";
    const alwaysApply = options.globs ? "false" : "true";
    return `---\ndescription: "${desc}"\n${globs}alwaysApply: ${alwaysApply}\n---\n\n${fixedBody}\n`;
  }

  if (targetFormat === "claude" && options.bridgeToAgents) {
    return `@AGENTS.md\n\n<!-- Claude Code automatically imports AGENTS.md above. Keep Claude-only overrides minimal below. -->\n`;
  }

  return `${fixedBody}\n`;
}

export function buildSyncBundle(raw) {
  const canonical = convertRules(raw, "agents");
  return {
    "AGENTS.md": canonical,
    "CLAUDE.md": "@AGENTS.md\n\n<!-- Single-source bridge: canonical repo rules live in AGENTS.md. -->\n",
    ".cursor/rules/agents-bridge.mdc": [
      "---",
      'description: "Canonical repository rules synced from AGENTS.md"',
      "alwaysApply: true",
      "---",
      "",
      canonical.trim(),
      "",
    ].join("\n"),
    ".github/copilot-instructions.md": `<!-- Synced from AGENTS.md via RuleBridge -->\n\n${canonical}`,
    ".windsurfrules": `<!-- Synced from AGENTS.md via RuleBridge -->\n\n${canonical}`,
    "GEMINI.md": `<!-- Synced from AGENTS.md via RuleBridge -->\n\n${canonical}`,
  };
}

export function checkSyncDrift(raw, outDir) {
  const bundle = buildSyncBundle(raw);
  const root = resolve(outDir);
  const drifted = [];
  for (const [relPath, expected] of Object.entries(bundle)) {
    const dest = join(root, relPath);
    if (!existsSync(dest)) {
      drifted.push({ path: relPath, reason: "missing" });
      continue;
    }
    const actual = readFileSync(dest, "utf8").replace(/\r\n/g, "\n");
    if (actual !== expected) {
      drifted.push({ path: relPath, reason: "out-of-sync" });
    }
  }
  return { inSync: drifted.length === 0, checked: Object.keys(bundle).length, drifted };
}

export function discoverRuleFiles(targetPath) {
  const full = resolve(targetPath);
  if (!existsSync(full)) throw new Error(`Path not found: ${targetPath}`);
  const st = statSync(full);
  if (st.isFile()) return [full];

  const staticCandidates = [
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".cursorrules",
    ".windsurfrules",
    ".github/copilot-instructions.md",
  ];
  const found = staticCandidates.map((rel) => join(full, rel)).filter((p) => existsSync(p));

  // Dynamically discover all .cursor/rules/*.mdc files (not just hardcoded filenames)
  const cursorRulesDir = join(full, ".cursor", "rules");
  if (existsSync(cursorRulesDir) && statSync(cursorRulesDir).isDirectory()) {
    const mdcFiles = readdirSync(cursorRulesDir)
      .filter((name) => name.toLowerCase().endsWith(".mdc"))
      .sort()
      .map((name) => join(cursorRulesDir, name));
    found.push(...mdcFiles);
  }

  return [...new Set(found)];
}

const VALUE_FLAGS = new Set(["--to", "--out", "--format", "--min-score", "--globs", "--description"]);
const BOOL_FLAGS = new Set(["--json", "--fail-on-error", "--bridge", "--in-place", "--check", "--help", "-h"]);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (BOOL_FLAGS.has(tok)) {
      flags[tok.replace(/^-+/, "")] = true;
    } else if (VALUE_FLAGS.has(tok)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error(`Missing value for ${tok}`);
      }
      flags[tok.slice(2)] = next;
      i += 1;
    } else if (tok.startsWith("--") && tok.includes("=")) {
      const eq = tok.indexOf("=");
      const key = tok.slice(0, eq);
      const val = tok.slice(eq + 1);
      if (!VALUE_FLAGS.has(key)) throw new Error(`Unknown option: ${key}`);
      flags[key.slice(2)] = val;
    } else if (tok.startsWith("-")) {
      throw new Error(`Unknown option: ${tok}`);
    } else {
      positionals.push(tok);
    }
  }
  return { positionals, flags };
}

function printHelp() {
  console.log(`RuleBridge CLI v1.1.0 — AI Coding Agent Rules Linter, Converter & Sync

Usage:
  rulebridge audit <file-or-dir> [--json] [--fail-on-error] [--min-score <0-100>]
  rulebridge fix <file> [--format <fmt>] [--in-place | --out <file>]
  rulebridge convert <file> --to <agents|claude|cursor-mdc|copilot|windsurf|gemini> [--bridge] [--globs <pat>] [--description <text>] [--out <file>]
  rulebridge sync <AGENTS.md> --out <dir> [--check]

Examples:
  rulebridge audit . --fail-on-error --min-score 85
  rulebridge fix .cursor/rules/api.mdc --in-place
  rulebridge convert .cursorrules --to cursor-mdc --globs "**/*.ts" --out .cursor/rules/project.mdc
  rulebridge sync AGENTS.md --out . --check
`);
}

export function runCli(argv) {
  const { positionals, flags } = parseArgs(argv);
  const [cmd, ...rest] = positionals;
  if (!cmd || flags.h || flags.help) {
    printHelp();
    return 0;
  }

  if (cmd === "audit") {
    const target = rest[0] || ".";
    const asJson = Boolean(flags.json);
    const failOnError = Boolean(flags["fail-on-error"]);
    let minScore = null;
    if (flags["min-score"] !== undefined) {
      minScore = Number.parseInt(flags["min-score"], 10);
      if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) {
        throw new Error("--min-score must be an integer between 0 and 100.");
      }
    }

    const files = discoverRuleFiles(target);
    if (files.length === 0) {
      console.error(`No agent rule files found in ${target}`);
      return 1;
    }

    const reports = files.map((file) => {
      const content = readFileSync(file, "utf8");
      return { file, ...lintRules(content, { filePath: file }) };
    });

    if (asJson) {
      console.log(JSON.stringify(reports, null, 2));
    } else {
      for (const r of reports) {
        console.log(`\n${basename(r.file)} (${r.format}) — Score: ${r.score}/100 | ${r.lineCount} lines | ~${r.estTokens} tokens`);
        if (r.findings.length === 0) {
          console.log("  PASS: Zero harness issues found.");
        } else {
          for (const f of r.findings) {
            console.log(`  [${f.severity.toUpperCase()}] ${f.id} ${f.title}: ${f.detail}`);
          }
        }
      }
    }

    const totalErrors = reports.reduce((sum, r) => sum + r.errors, 0);
    const belowMin = minScore !== null && reports.some((r) => r.score < minScore);
    return (failOnError && totalErrors > 0) || belowMin ? 1 : 0;
  }

  if (cmd === "fix") {
    const file = rest[0];
    if (!file) {
      console.error("Usage: rulebridge fix <file> [--format <fmt>] [--in-place | --out <file>]");
      return 1;
    }
    const srcPath = resolve(file);
    const raw = readFileSync(srcPath, "utf8");
    const targetFormat = flags.format || detectFormat(raw, srcPath);
    if (!FORMAT_META[targetFormat]) {
      throw new Error(`Unsupported format: ${targetFormat}`);
    }
    const fixed = autoFixRules(raw, targetFormat);
    if (flags["in-place"]) {
      writeFileSync(srcPath, fixed, "utf8");
      console.log(`Fixed ${srcPath} in place (${targetFormat}).`);
    } else if (flags.out) {
      const dest = resolve(flags.out);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, fixed, "utf8");
      console.log(`Wrote fixed ${targetFormat} rules to ${dest}`);
    } else {
      process.stdout.write(fixed);
    }
    return 0;
  }

  if (cmd === "convert") {
    const file = rest[0];
    const targetFormat = flags.to || null;
    const outPath = flags.out || null;
    const bridgeToAgents = Boolean(flags.bridge);

    if (!file || !targetFormat) {
      console.error("Usage: rulebridge convert <file> --to <format> [--bridge] [--globs <pat>] [--description <text>] [--out <file>]");
      return 1;
    }
    const raw = readFileSync(resolve(file), "utf8");
    const converted = convertRules(raw, targetFormat, {
      bridgeToAgents,
      globs: flags.globs,
      description: flags.description,
    });
    if (outPath) {
      const dest = resolve(outPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, converted, "utf8");
      console.log(`Wrote ${targetFormat} rules to ${dest}`);
    } else {
      process.stdout.write(converted);
    }
    return 0;
  }

  if (cmd === "sync") {
    const file = rest[0];
    const outDir = flags.out || ".";
    if (!file) {
      console.error("Usage: rulebridge sync <AGENTS.md> --out <dir> [--check]");
      return 1;
    }
    const raw = readFileSync(resolve(file), "utf8");
    if (flags.check) {
      const res = checkSyncDrift(raw, outDir);
      if (res.inSync) {
        console.log(`PASS: All ${res.checked} synced agent rule files match ${basename(file)}.`);
        return 0;
      }
      console.error(`DRIFT: ${res.drifted.length} of ${res.checked} agent rule file(s) out of sync:`);
      for (const item of res.drifted) {
        console.error(`  - ${item.path} (${item.reason})`);
      }
      return 1;
    }
    const bundle = buildSyncBundle(raw);
    const root = resolve(outDir);
    for (const [relPath, content] of Object.entries(bundle)) {
      const dest = join(root, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, "utf8");
    }
    console.log(`Synced ${Object.keys(bundle).length} agent rule files into ${root}`);
    return 0;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  return 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  try {
    process.exitCode = runCli(process.argv.slice(2));
  } catch (err) {
    console.error(`RuleBridge error: ${err.message}`);
    process.exitCode = 1;
  }
}
