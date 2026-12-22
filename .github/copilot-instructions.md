# Copilot coding agent instructions

This repository is **AI Project Studio** — an Electron/React/Express monorepo (workspaces: `backend/`, `ui/`, `desktop/`).

**Read [`AGENTS.md`](../AGENTS.md) first** — it is the canonical working agreement, including the "Do not break" runtime invariants. Use [`docs/`](../docs/) for details; `docs/releases/` are historical notes, not current behavior.

Non-negotiables:
- **100% coverage gates** for the backend and all UI source — add tests for every change.
- Backend follows **ports & adapters**; all wiring happens in `backend/src/main.ts`. Inject dependencies via `*Deps` objects; no globals.
- Each module owns its config (`<module>/config.ts`: namespace + zod schema + defaults).
- Keep the core **provider-agnostic** — Copilot, optional Agency, and Claude are adapters behind `IAIProvider` (see `docs/adding-a-provider.md`).
- Never block the API thread (no sync `child_process`/fs scans on request paths); every headless CLI goes through the shared `ProcessAdmission`.
- UI: one shared SSE, poll only via `startVisibleInterval`, long calls in `LONG_REQUEST_METHODS`.
- `ui/src/App.tsx` mounts **workspace, planner, skills, MCP, automations, usage, agents, and settings**.
- Use the **Node 24.20.0** source-build/CI pin; packaged desktop builds provision their own backend runtime.

Validate before finishing:
```bash
npm run build
npm run lint
npm run test:coverage --workspace backend
npm run test:coverage --workspace ui
npm run test:desktop:harness   # if desktop/ changed
```
