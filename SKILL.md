---
name: rulebridge-agent-rules-sync
description: Audit, lint, auto-fix, and synchronize AI coding agent instruction files across AGENTS.md, CLAUDE.md, Cursor .cursor/rules/*.mdc, GitHub Copilot, Windsurf, and Gemini CLI from a single source of truth.
version: 1.1.0
license: MIT
---

# RuleBridge Agent Rules Sync

Keep multi-agent repository rules consistent, concise, and free of cross-tool syntax traps by treating `AGENTS.md` as the canonical source of truth.

## Workflow

1. **Audit existing rule files:** Run `node cli/rulebridge.mjs audit . --fail-on-error` (or inspect `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.mdc`, `.cursorrules`, `.github/copilot-instructions.md`, `.windsurfrules`, `GEMINI.md`).
2. **Fix blocking harness errors first:**
   - Wrap Cursor `.mdc` glob patterns in double quotes (`globs: "**/*.ts"`) so YAML parsers do not treat `*` as an alias token.
   - Keep `alwaysApply` as an unquoted YAML boolean (`true` or `false`).
   - Remove Claude-only `@file.md` imports and `/compact` commands from non-Claude files.
   - Replace hardcoded local filesystem paths and raw credentials with repo-relative paths and `${ENV_VAR}` placeholders.
3. **Standardize on one canonical file (`AGENTS.md`):**
   - Keep root `AGENTS.md` under 150 lines (~2,000 tokens). Link deep architecture specs from `docs/`.
   - Include exact runnable build, test, and lint commands for one package manager.
   - State protected paths (`.env`, applied migrations, lockfiles) explicitly.
4. **Sync downstream agent entry points:**
   - Run `node cli/rulebridge.mjs sync AGENTS.md --out .` to write:
     - `CLAUDE.md` (2-line `@AGENTS.md` bridge)
     - `.cursor/rules/agents-bridge.mdc` (`alwaysApply: true`)
     - `.github/copilot-instructions.md`
     - `.windsurfrules`
     - `GEMINI.md`
5. **Re-verify:** Run `node cli/rulebridge.mjs audit . --fail-on-error` and `node cli/rulebridge.mjs sync AGENTS.md --out . --check` to confirm zero errors and zero drift.
