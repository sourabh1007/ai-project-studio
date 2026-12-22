# Integration qualification

This matrix maps user-facing capability groups to executable tests. Unit and
component tests cover individual branches; the suites below exercise their named
service, persistence, transport and renderer boundaries. External cloud services
and installed AI CLIs are replaced with deterministic ports unless a row names a
native smoke test, so these suites do not prove the assembled native path.

## Capability matrix

| Capability group | Integration coverage |
| --- | --- |
| Repository, feature and nested-feature organization | `backend/src/integration/workspace-session.integration.test.ts` uses real SQLite repositories and services to create repositories/features, persist nested placement and reject cyclic moves. |
| Subcategories and session movement | `workspace-session.integration.test.ts` moves sessions and subcategory trees between features. `backend/src/integration/usage-move.integration.test.ts` verifies usage follows moved sessions, groups and features (with rollback on failure). Renderer drag is covered by `ui/src/features/workspace/feature-tree.test.tsx`; move-target rules by `ui/src/lib/feature-move-targets.test.ts`. |
| Shared context, prior-session memory, skills and session bootstrap | `workspace-session.integration.test.ts` verifies ordered composition into launch context. Terminal delivery/reconnect: `backend/src/terminal/terminal-ws-server.integration.test.ts`, `backend/src/terminal/node-pty-spawner.integration.test.ts`. |
| Session and PR checkouts | `backend/src/integration/session-checkout.integration.test.ts` covers orphaned PR directory import and checkout reuse without copies or lost edits. |
| Provider wiring and headless policy | `backend/src/integration/main-provider-wiring.test.ts` covers provider registration, native Agency/Claude readiness, isolation for unknown providers, configured Agency executable and bounded version probes without batch shims. |
| Automation checks, conditions, actions, reports and subagents | `backend/src/integration/automation.integration.test.ts` runs scheduled/manual checks, report and subagent actions, lifecycle controls, events and cleanup on real scheduling and SQLite. |
| Automation restart recovery | `automation.integration.test.ts` reopens a file-backed workspace and verifies interrupted-run recovery without duplicate execution. Uncertainty acknowledgement: `backend/src/automation/automation-scheduler.persistence.test.ts`. |
| PR feature, analysis, change graph and cleanup | `backend/src/integration/pr-review-journey.integration.test.ts` creates/reopens a PR feature, stores its review and deterministic graph, records usage and verifies deletion cleanup. Language analyzers: `backend/src/pr-review/*-analyzer.test.ts`. |
| Review Board | `pr-review-journey.integration.test.ts` analyzes multiple perspectives and proves the final retry escapes an unhealthy warm session via the forced-cold route. Renderer sign-off/identity: `ui/src/features/review-board-page/*.test.*`. |
| PR comments, approval and description export | `pr-review-journey.integration.test.ts` drives provider-neutral services through deterministic gateways. GitHub/Azure contracts: `backend/src/repo/*-pr-comments.test.ts`, `*-pr-approval.test.ts`, `*-pr-description.test.ts`. |
| MCP configuration | `backend/src/integration/mcp-management.integration.test.ts` exercises the session MCP service (`mcp/mcp-service.ts`) with deterministic inspection/reload ports. The MCP Servers view's source/capability behavior is covered by `backend/src/mcp/mcp-category-service.test.ts`, its controller tests and `ui/src/features/mcp/` tests. |
| Usage, credits, aggregation, IDE AI and SSE | `backend/src/integration/usage-meta.integration.test.ts` records usage through real credit calculation and SQLite, reads aggregate/detail state and verifies live event forwarding. Renderer stream: `ui/src/hooks/use-usage-stream.test.tsx`. |
| Saved metasession operations | `usage-meta.integration.test.ts` persists an operation through completion. Renderer: `ui/src/features/meta-operations/meta-operations-section.test.tsx`. |
| Shared warm metasession pool | `backend/src/integration/warm-pool.integration.test.ts` verifies warm/forced-cold routing, live resize and status with deterministic ACP clients. Pool mechanics: `backend/src/meta/acp/`. |
| Settings, appearance, diagnostics, retained images and worktrees | `ui/src/integration/settings-diagnostics.integration.test.tsx` mounts real settings sections, persists appearance across remount, removes worktrees and exercises crash evidence, copy, clear and restart-retry flows. |
| Navigation, command palette, quick open, sidebar and shortcuts | `ui/src/integration/app-navigation.integration.test.tsx` exercises the assembled `App`. |
| Electron preload | `desktop/tests/preload-integration.test.cjs` loads the real preload and exercises retained-image, diagnostics, clipboard, relaunch, update and subscription-cleanup bridges. |
| Desktop lifecycle, packaging and clipboard ownership | `desktop/tests/*.test.cjs` (`npm run test:desktop:harness`). `npm run test:desktop:smoke` launches an already-built packaged app against an isolated synthetic backend; see [desktop regression](desktop-regression.md). |

## Qualification commands

From the repository root:

```powershell
npm run build
npm run test:coverage --workspace backend
npm run test:coverage --workspace ui
npm run test:desktop:harness
npm run stage --workspace desktop
npm run pack:dir --workspace desktop
npm run test:desktop:smoke
```

The smoke fails closed (exit 2) when the package doesn't match source; rebuild
with `stage` and `pack:dir` rather than bypassing the preflight. CI (`ci.yml`)
and the release `verify` job run build, both coverage gates and the harness on
Linux, Windows and macOS; they do not run the packaged smoke.

## Boundaries requiring environment qualification

Deterministic tests cannot prove third-party availability or local machine
configuration. Release qualification must separately exercise:

- live GitHub and Azure DevOps authentication, listing, comments, approval and
  description updates against non-production resources;
- installed Copilot, Agency (Microsoft network) and native Claude v2: launch,
  active-CLI selection/switch and **Remember me**, native model selection,
  history import, usage emission and a real warm turn;
- `mcp.headlessPolicies` in both modes: native Agency/Claude automated turns,
  and `isolated` refusals (Copilot inventory ambiguity, unverifiable Agency
  overlays, Claude managed MCP policy or missing API/cloud credentials) failing
  closed with actionable guidance;
- Claude interactive subscription sign-in versus API/cloud credentials, and
  unavailable native AIC/plan quota;
- the assembled MCP Servers view against real servers: discovery, native
  authentication and invocation, Windows spaced arguments, configured Agency
  executable detection, discovery deadlines and confirmed cancellation;
- OS confirmation dialogs, file reveal, credential stores and clipboard formats;
- Windows update manifest/hash/signer enforcement and installer handoff, macOS
  guided installation, and upgrade/restore on every shipped OS;
- Electron 44.9.3 native clipboard permission/format handling and
  architecture-specific packaged runtime behavior, including the physical input
  matrix in [desktop regression](desktop-regression.md#physical-input-qualification).

These are explicit environment checks. The backend and UI 100% coverage gates
use fakes for native/IO boundaries (with explicit exclusions in
`backend/vitest.config.ts` and `ui/vite.config.ts`), so neither certifies native
paths. Record exact source/artifact hashes and actual results before declaring
release qualification.
