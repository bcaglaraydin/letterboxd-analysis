# CLAUDE.md

See `AGENTS.md` at the repository root for all project instructions, Windows PowerShell 5.1 rules, verification commands, CI/Docker/AWS invariants, and security guardrails.

For any UI, UX, styling, layout, or component change in `frontend/`, also read `frontend/DESIGN_SYSTEM.md` first (see `.agent/rules/design-guide.md`).

Run the agent guardrail suite before wrapping up:

```powershell
node scripts/agent-evals/run-evals.mjs --strict
```
