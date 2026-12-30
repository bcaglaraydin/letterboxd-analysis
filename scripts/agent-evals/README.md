# Agent Failure-to-Eval Harness (`scripts/agent-evals`)

Zero-dependency Node.js evaluation suite built from real historical agent failures mined from 64 Antigravity `letterboxd-analysis` sessions, 11 Codex rollout transcripts, and 108 GitHub Actions runs.

## Architecture (3 Tiers)

1. **Tier 1 — Historical Failure Detector Accuracy (`repro:*`, 12/12 cases)**
   Tests `validators.mjs` against verbatim historical bad commands and known-good replacements (9 command cases) plus synthetic mutated-artifact contract reproducers (`FE-01`, `CI-01`, `DOCKER-01`) so all 12 cases are verified with 0 silent drops.
2. **Tier 2 — Agent Tooling, Rules & Workflows (`tooling:*`)**
   Audits `AGENTS.md`, `CLAUDE.md`, `.agent/rules/*.md`, and `.agent/workflows/*.md` for structural quality, YAML frontmatter, executable command safety (every documented command validated against live `Makefile` / `package.json` / PS5 rules), referential integrity (gitignore-aware for clean CI clones unless `--require-local`), and polarity-verified guardrail coverage.
3. **Tier 3 — Live Repo-Wide Contract Monitors (`contract:*`)**
   Checks live repository invariants:
   - `frontend/DESIGN_SYSTEM.md` (when present locally) + `frontend/app/layout.tsx` & `frontend/app/globals.css` font & HSL palette tokens
   - `frontend/store/core/experienceStore.ts` score keys & `GAME_PHASES` vs `frontend/components/debug/StateBridge.tsx` `scores: { ... }` blocks
   - `.github/filters.yaml` existence + real static ES module import-graph coverage for all 4 Lambda entrypoints
   - Dangling relative ESM imports in `backend/src/` and `backend/scripts/`
   - ARM64 `--platform=$BUILDPLATFORM` and `git config --global --add` across all Lambda Dockerfiles
   - Zero hardcoded 12-digit AWS account IDs

## Commands (Windows PowerShell 5.1)

```powershell
# Run full deterministic eval suite (CI / clean-clone safe)
node scripts/agent-evals/run-evals.mjs

# Compare current repo against saved pre-fix baseline
node scripts/agent-evals/run-evals.mjs --compare-baseline

# Fail with non-zero exit code on Tier 1/2 failures (--strict-all includes Tier 3; --require-local enforces gitignored local files)
node scripts/agent-evals/run-evals.mjs --strict
node scripts/agent-evals/run-evals.mjs --strict-all
node scripts/agent-evals/run-evals.mjs --strict-all --require-local

# Run unit tests for the validators, polarity checks, and clean-clone behavior
node --test scripts/agent-evals/validators.test.mjs

# Live LLM pipeline smoke-check (discovers claude.exe/codex.exe & tests --version, NOT an LLM score)
node scripts/agent-evals/run-evals.mjs --live --dry-run --provider=claude
node scripts/agent-evals/run-evals.mjs --live --dry-run --provider=codex

# Optional live LLM behavioral A/B eval (passes full prompt via stdin, no shell: true)
node scripts/agent-evals/run-evals.mjs --live --provider=claude --no-context
node scripts/agent-evals/run-evals.mjs --live --provider=claude
```
