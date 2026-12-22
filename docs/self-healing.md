# Self-healing

The IDE repairs environment problems and recoverable session failures itself
where that is safe, and explains them when it is not. These mechanisms are
separate and each is bounded; none replays uncertain work.

| Mechanism | Where | What it does |
| --- | --- | --- |
| **Healer catalog** | `backend/src/self-heal/` (`selfHeal` config) | Verify → heal → re-verify registered healers, streaming progress. |
| **Session self-recovery** | `terminal/session-auto-retry.ts`, `self-recovery/` (`selfRecovery` config) | Escalates recoverable failures in live interactive sessions. |
| **Terminal launch heal** | `terminal/terminal-launch-heal.ts` | Narrates and repairs failed PTY launches. |
| **MCP connection heal** | `mcp/mcp-connection-heal.ts` | Retries, remediates and diagnoses failing MCP server connections. |
| **Metasession recovery** | `meta/meta-recovery.ts` | Heals the warm pool; see [backend-modules.md](backend-modules.md#metasession-recovery). |

## Healer catalog

`self-heal/self-heal-service.ts` runs a `Healer` (`self-heal-contract.ts`):
`verify()` first (skip when already resolved), then `heal(log)`, then
`verify()` again. It never throws; failures are `error` events. Phases are
`idle`, `checking`, `healing`, `done`, `error`; strategies are `install`,
`config` or `metasession`.

Healers registered in `main.ts`:

| Id | Strategy | Fix |
| --- | --- | --- |
| `github-cli` | `install` | Installs GitHub CLI with the platform plan from `self-heal/gh-install.ts` (`selfHeal.wingetExecutable` `winget`, `selfHeal.brewExecutable` `brew`). |
| `assistant-model` | `config` | Auto-selects an available model when no AI model is configured. |

API: `GET /self-heal` (catalog, `api/self-heal-controller.ts`) and
`GET /self-heal/:target/run` (SSE stream, wired in `main.ts`, bounded by the
`sse` namespace).

To add a healer: implement `Healer` with an idempotent `verify`, keep the fix
in a pure plan/helper with tests, and add it to `createSelfHealService({ healers })`.

## Session self-recovery

`terminal/session-auto-retry.ts` detects recoverable failures in interactive
output (transient upstream errors; `self-recovery/recoverable-error.ts` adds
corrupted-conversation `400 Bad Request` and slow MCP handshakes). When
in-session retries are exhausted, `self-recovery-coordinator.ts` optionally asks
a metasession for a diagnosis (`useMetaAnalysis`), then restarts the session as
a last resort, and reports to the status bar only if the restart cannot run.

`selfRecovery` defaults: `enabled` true, `maxRestartCycles` 1 (0–5, reset by
fresh user activity), `useMetaAnalysis` true.

Rule: automatic re-submission requires a provider-confirmed replay-safe
request; current providers supply none, so the user gets manual retry guidance.
`selfRecovery.enabled` never grants replay permission (see
[terminal transport](backend-modules.md#terminal-transport-and-recovery)).

## Terminal launch heal

When the CLI cannot spawn — usually because the session's working directory was
deleted (Windows node-pty "error code: 267") — the terminal narrates
"Self-healing…", recreates the missing directory when that is the cause, and
otherwise asks a metasession to explain the failure before showing a clear
final message. Logic is pure over injected filesystem/launch/diagnosis ports.

## MCP connection heal

`mcp-service.ts` probes a server through `healMcpConnection`: bounded retries,
then optional agentic remediation (following the fix the error prescribes) with
a re-probe, then a short AI diagnosis if it still fails. Probes go through the
shared inspection gate and process admission.

## Not implemented

There is no automatic detection or repair of provider format drift (changed CLI
usage/history database schemas, telemetry formats or flags). A schema change in
a provider store can therefore leave usage or history unavailable. If you build
this, follow these rules:

- Keep the core provider-agnostic: key any learned descriptor by provider and
  expose checks through optional `IAIProvider` capabilities.
- Model output is untrusted. Adopt a repair only after code validates it
  against live data; never execute model-emitted SQL or commands.
- Run probes and repairs in bounded background workers, single-flight per
  capability, with debounce, a circuit breaker and a global off switch; tag
  self-heal operations so their own failures never re-enter the loop.
- Show unavailable usage as unavailable, never as `0`.
- Persist through config overrides and record every attempt; keep 100% backend
  coverage with IO-only adapters excluded.
