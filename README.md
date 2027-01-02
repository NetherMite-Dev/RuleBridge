# RuleBridge

Offline AI coding agent rules converter, 12-check harness linter, and single-source context sync for `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.mdc`, `.cursorrules`, `.github/copilot-instructions.md`, `.windsurfrules`, and `GEMINI.md`.

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](./LICENSE)
[![Node.js >= 18.18](https://img.shields.io/badge/Node.js-%3E%3D18.18-111827?style=flat-square)](./package.json)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-10b981?style=flat-square)](./cli/rulebridge.mjs)
[![AI Agent Skill](https://img.shields.io/badge/AI%20Agent-SKILL.md-334155?style=flat-square)](./SKILL.md)

## Why RuleBridge

Repositories with multiple coding agents quickly drift into conflicting rule files:

- Unquoted globs in Cursor `.mdc` frontmatter (`globs: **/*.ts`) fail YAML parsing because `*` starts a YAML alias.
- Claude-only `@file.md` imports and `/compact` directives break silently when copied into Codex, Cursor, Copilot, or Gemini CLI.
- Mixed `npm`, `pnpm`, `yarn`, and `bun` commands cause agents to corrupt lockfiles.
- Duplicate `##` sections and 300-line root instruction files burn context tokens on every turn.

RuleBridge keeps `AGENTS.md` as the single source of truth, audits every rule file deterministically, and generates clean bridge files for all six coding agents.

```mermaid
flowchart LR
    A["AGENTS.md (Canonical Source)"] --> B["RuleBridge Linter (12 Checks)"]
    B --> C["CLAUDE.md (@AGENTS.md bridge)"]
    B --> D[".cursor/rules/agents-bridge.mdc"]
    B --> E[".github/copilot-instructions.md"]
    B --> F[".windsurfrules & GEMINI.md"]
```

## Features

- **100% offline web workbench (`index.html`):** Inline CSS and Vanilla JS with zero external CDNs. Drag and drop any rule file, view the 0–100 harness score, run one-click auto-fixes, convert between 6 formats, or preview and download the full single-source sync bundle.
- **Zero-dependency Node.js CLI (`cli/rulebridge.mjs`):** Run `audit`, `fix`, `convert`, and `sync` in local terminals, pre-commit hooks, or GitHub Actions (`--fail-on-error`, `--min-score`, `--check`, `--json`). Automatically discovers all `.cursor/rules/*.mdc` files in a repository.
- **12 deterministic harness checks:**

| Check | Severity | What It Catches |
| :--- | :--- | :--- |
| `RB-01` | warn | Root rule file exceeds 150 lines or ~2,000 estimated context tokens |
| `RB-02` | error | Unquoted YAML glob alias (`globs: *.tsx`) in Cursor `.mdc` frontmatter |
| `RB-03` | error | Non-boolean `alwaysApply` value in `.mdc` frontmatter |
| `RB-04` | error | Leaked Claude `@import` or `/slash` command in non-Claude rule files |
| `RB-05` | warn | Conflicting package managers (`npm`, `pnpm`, `yarn`, `bun`) in one file |
| `RB-06` | warn | Duplicate `##` headings that risk contradictory agent instructions |
| `RB-07` | warn | Missing runnable test, build, or lint verification commands |
| `RB-08` | info | Missing safety or protected-path guardrails (`.env`, migrations, force-push) |
| `RB-09` | info | Vague non-actionable fluff ("write clean code", "follow best practices") |
| `RB-10` | error | Hardcoded machine-specific paths (`/Users/...`, `/home/...`, `C:\Users\...`) |
| `RB-11` | error | Possible hardcoded credential or token assignment in tracked rules |
| `RB-12` | warn | Legacy monolithic `.cursorrules` file needing `.cursor/rules/*.mdc` migration |

## Quick Start

### Browser Workbench
Open `index.html` directly in any browser (no build step or `npm install` needed).

### CLI (Node >= 18.18)
```bash
git clone https://github.com/NetherMite-Dev/RuleBridge.git
cd RuleBridge

# Audit all agent rule files (including all .cursor/rules/*.mdc) with CI thresholds
node cli/rulebridge.mjs audit . --fail-on-error --min-score 85

# Auto-fix broken .mdc frontmatter, leaked @imports, and duplicate H2 sections in place
node cli/rulebridge.mjs fix .cursor/rules/api.mdc --in-place

# Convert legacy .cursorrules to scoped Cursor .mdc with glob targeting
node cli/rulebridge.mjs convert .cursorrules --to cursor-mdc --globs "**/*.ts" --out .cursor/rules/project.mdc

# Generate single-source bridge files for all 6 agents from AGENTS.md
node cli/rulebridge.mjs sync AGENTS.md --out .

# Verify in CI that no synced agent rule files have drifted out of sync
node cli/rulebridge.mjs sync AGENTS.md --out . --check

# Run test suite
npm test
```

## AI Agent Integration

Drop [`SKILL.md`](./SKILL.md) into your coding agent's skills folder so it automatically audits and syncs repository rule files before committing changes.

## License

MIT — see [LICENSE](./LICENSE).
