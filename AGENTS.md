# AGENTS.md — Letterboxd Analysis

Canonical engineering instructions for AI coding agents working in `letterboxd-analysis`.
Derived from real historical failures across Antigravity, Codex, and GitHub Actions runs, and verified continuously by `scripts/agent-evals/run-evals.mjs`.

## 1. Repository Map & Architecture

- `frontend/` — Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS, Zustand, Framer Motion, Playwright E2E.
- `backend/` — Node.js >=20 ESM (`"type": "module"`), Express local server (`backend/server.js`), AWS Lambda handlers (`backend/src/handlers/`), services (`backend/src/services/`), games (`backend/src/games/`), Vitest (`backend/vitest.config.js`), Dockerfiles (`backend/docker/`).
- `infra/` — Terragrunt + Terraform modules (`infra/modules/`, `infra/envs/dev/`, `infra/envs/prod/`, `infra/shared/`).
- `.github/` — CI/CD workflows (`deploy-backend.yaml`, `deploy-frontend.yaml`, `terragrunt-apply.yaml`, `verify-dev.yaml`, `build-single-lambda.yaml`) and path filters (`.github/filters.yaml`).
- `scripts/agent-evals/` — Zero-dependency eval harness verifying agent guardrails and live repo contracts.

## 2. Shell & Tooling Environment (Windows PowerShell 5.1)

This workspace runs on **Windows 11 with Windows PowerShell 5.1**.

- **Never** use bash chaining (`&&`, `||`) or POSIX utilities (`grep`, `head -n`, `tail -n`, `rm -rf`, `cat`, `sed`, `awk`, `export`). Chain with `;` and check `$LASTEXITCODE`.
- **Never** use bash-style backslash quote escapes (`\'`, `\"`) inside PowerShell single-quoted strings (`'...'`).
- **Scope recursive searches** to source directories (`frontend/app`, `frontend/components`, `frontend/lib`, `frontend/store`, `backend/src`, `infra`) so `Get-ChildItem -Recurse` does not time out scanning `node_modules/`, `.next/`, or `package-lock.json`.

```powershell
# Fast scoped search in PowerShell 5.1
Get-ChildItem -Path frontend/app, frontend/components, frontend/lib, frontend/store -Recurse -File | Select-String -Pattern 'Taste Gap' | Select-Object -First 20
```

## 3. Linting, Formatting, Testing & CWD Rules

- **Never run `npx eslint` from the repo root.** Root has no `eslint` dependency, so `npx` downloads incompatible ESLint 10 or fails offline (`ENOTCACHED`). Always run ESLint and Prettier inside `frontend/` or `backend/`, or via `Makefile` targets.
- **Code lint without Docker:** Use `make lint-code` (or `make fe-lint; make be-lint`) instead of `make lint` unless Docker Desktop is running and Dockerfiles changed (`make lint` invokes 5 `hadolint` Docker containers).
- **Line endings (CRLF vs LF):** `.gitattributes` enforces `eol=lf` in Git/CI while `.prettierrc` tolerates local Windows worktrees; run `make format` before finalizing edits if formatting drifts.
- **Backend scripts require `backend/` as CWD:** Scripts such as `backend/scripts/cleanup_db.js` import `dotenv/config`, which loads `.env` from `process.cwd()`. Running them from the repo root causes missing-module errors or `undefined` table names.
- **Single-file Vitest:** `backend/package.json` maps `npm test` to `vitest run src`; avoid `npm test -- <file>` (which runs the entire `src` suite) and use `npx vitest run <file>` inside `backend/` instead.

```powershell
# Fast local verification (typecheck + frontend/backend lint + backend unit tests)
make check

# Targeted frontend lint/format
Push-Location frontend; npx prettier --write components/game/recap/JourneyRecap.tsx; npx eslint components/game/recap/JourneyRecap.tsx; Pop-Location

# Single backend Vitest file
Push-Location backend; npx vitest run src/handlers/__tests__/getAnalysisStatusHandler.test.js; Pop-Location

# Backend maintenance script (always from backend/ CWD)
Push-Location backend; node scripts/cleanup_db.js; Pop-Location
```

## 4. Frontend Rules (Design System, StateBridge, React 19, Playwright)

- **Design System first:** Before ANY UI, UX, styling, layout, component, or visual edit, read `frontend/DESIGN_SYSTEM.md` (enforced by `.agent/rules/design-guide.md`). Preserve the 3 font tokens (`--font-sans` DM Sans, `--font-serif` Lora, `--font-display` Playfair Display) and organic earth-tone HSL variables in `frontend/app/globals.css`.
- **Keep `StateBridge.tsx` in lockstep:** Whenever adding or renaming a game phase or score key in `frontend/lib/gameTypes.ts` or `frontend/store/core/experienceStore.ts`, update `frontend/components/debug/StateBridge.tsx` in the same change so production builds and E2E harnesses never drift.
- **React 19 ESLint hooks:** Avoid calling `setState` synchronously inside `useEffect` (`react-hooks/set-state-in-effect`); derive state during render or reset via component `key` / event handlers.
- **Playwright E2E stability:** Run Playwright from `frontend/` with `--workers=1` and wait for Zustand/`StateBridge` hydration; use `frontend/playwright.develop.config.ts` (`npm run test:develop`) for dev environment E2E checks.

```powershell
Push-Location frontend; npx playwright test tests/e2e/full-gameplay-develop.spec.ts --config=playwright.develop.config.ts --workers=1; Pop-Location
```

## 5. Backend, Docker, CI/CD & AWS/Terragrunt Guardrails

- **Sync `.github/filters.yaml` with Lambda imports:** Whenever adding, moving, or deleting a file imported by any Lambda entrypoint (`backend/src/handlers/apiRouterHandler.js`, `backend/src/handlers/getAnalysisStatusHandler.js`, `backend/src/handlers/listScraperHandler.js`, `backend/src/handlers/filmScraperWorker.js`), update `.github/filters.yaml` and verify with `node scripts/agent-evals/run-evals.mjs --strict-all`.
- **ARM64 Lambda Dockerfiles (`backend/docker/`):**
  - Base image (`backend/docker/base/Dockerfile`): uses Amazon Linux 2023 `dnf install --setopt=install_weak_deps=False`, installs Chromium via `npx --yes playwright-core@1.58.0 install chromium --no-shell`, and removes `/opt/browsers/ffmpeg-*` (no `apt-get` or `COPY package*.json`).
  - Lambda images (`backend/docker/lambdas/*/Dockerfile`): keep `FROM --platform=$BUILDPLATFORM node:24-slim AS builder` to avoid QEMU `target signal 4` crashes during `npm ci`, install `apt-get` tools (`--no-install-recommends`) before `COPY package*.json ./`, and keep `git config --global --add` (never overwrite without `--add`) for private `letterboxd-scraper-engine` SSH-to-HTTPS rewrites.
  - Keep `provenance: false` in container build/push actions (AWS Lambda rejects OCI attestation manifests).
  - Keep `backend/.dockerignore` excluding `src/**/__tests__`, `**/*.test.js`, `data`, `scripts`, and `scratch`.
  - Respect right-sized Lambda limits: `start`/`status` 256MB, `list-scraper` 3008MB (2048MB OOMs), `worker` `reserved_concurrent_executions = 5` and `sqs_batch_size = 2`.
- **AWS CLI on Windows PowerShell 5.1:**
  - Always pass `--no-cli-pager` and explicit `--region eu-west-1`.
  - Never pass inline single-quoted JSON like `'{"username":{"S":"..."}}'` to `--key` / `--item` in PowerShell 5.1 (quotes are stripped); use `file://path.json` or `--%`.
  - All DynamoDB tables and AWS resources are **env-suffixed** (`Films-dev`, `UserJobs-dev`, `Films-prod`, `UserJobs-prod` — never bare `Films` or `UserJobs`).
- **Terragrunt:** Run targeted individual `terragrunt apply` inside the specific module directory; **never** use `terragrunt run-all`.

```powershell
aws dynamodb get-item --no-cli-pager --region eu-west-1 --table-name UserJobs-dev --key file://key.json
```

## 6. Security & Public Repository Hygiene

- **`bcaglaraydin/letterboxd-analysis` is a PUBLIC repository.** Never hardcode 12-digit AWS account IDs, API keys, JWT secrets, or `.env` contents in tracked files, scripts, or docs.
- **Never push `backup*` or `unscrubbed*` branches** to `origin`.
- **Fail-closed auth:** Backend API routes require `SIGNING_SECRET` (JWT handshake via `GET /auth/token`); never weaken or bypass fail-closed secret checks.
- **Verify before finishing:** Run `node scripts/agent-evals/run-evals.mjs --strict` (and `--strict-all` when touching CI/Docker/Lambda/frontend contracts).
