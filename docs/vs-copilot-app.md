# AI Project Studio and the AI coding CLIs

AI Project Studio does not replace the GitHub Copilot CLI (or Agency / Claude
Code). It runs the real CLI in an embedded terminal and adds a project-centric,
instrumented workspace around it. The CLI remains the engine: its sign-in,
models, permissions and native configuration stay CLI-owned.

## What the app adds

| Area | AI Project Studio |
| --- | --- |
| Organization | Repository → feature → subcategory → session hierarchy ([feature categories](features/feature-categories.md)). |
| Providers | Copilot, Agency (Microsoft internal only) and native Claude Code v2 behind one provider abstraction; one active CLI at a time. |
| Usage | Provider-reported AIC, tokens and time persisted per session/feature, with dashboards and an IDE AI figure for the app's own metasessions ([usage & cost](features/usage-and-cost.md)). |
| Reusable guidance | Skills and layered Shared Context seeded into session launch ([skills](features/skills.md)). |
| Planning | Task Tracker with imports, exports, AI summaries, launches and automatic work tracking ([Task Tracker](features/task-tracker.md)). |
| PR review | Review Board perspectives, change graph, inline comments and provider-backed approval ([PR reviews](features/pr-reviews.md)). |
| Feature agents | New Task and Bug Bash agent teams on warm metasessions ([agents](agents.md)). |
| Background work | Monitors with checks, conditions, actions and tracked subagents ([monitors](features/automations.md)). |
| MCP | Per-provider configuration with capability-gated edits and independent tool inspection ([MCP servers](features/mcp-servers.md)). |
| IDE control | CLI consoles can drive the IDE through the built-in MCP server ([console control](features/console-control.md)). |
| History | Capability-based import of native CLI sessions. |
| Persistence | Local-first SQLite (`node:sqlite`). |

AIC and plan quota come from the provider and can be unavailable; separately
labelled USD estimates never substitute for AIC.

## When to use which

- Use a **CLI directly** for a one-off task you don't need to organize, measure
  or review.
- Use **AI Project Studio** to group related runs, track their cost, reuse
  guidance, review pull requests, run agent teams or monitors, or switch between
  CLI providers.

## Learn more

- [Feature guide](features/README.md)
- [Architecture](architecture.md)
