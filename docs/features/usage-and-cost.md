# Usage & cost — credits, tokens and time

AI Project Studio shows the **AI credits (AIC)**, tokens and time each run
consumes, sourced from the telemetry the CLIs emit, and rolls them up across the
work hierarchy.

AIC comes from the provider's reported billing. When it isn't reported, amounts
show as **unavailable** or **partial** — never zero and never estimated from
tokens. Separately labelled USD estimates are not AIC.

## Where to find it

| Surface | Shows |
| --- | --- |
| Status bar | **IDE AI** credits (metasession overhead) and provider plan quota when reported. Unavailable quota is not zero usage. |
| Explorer rows | Usage badges on features and a **Usage breakdown** button on sessions and repositories. |
| Feature dashboard | KPIs, charts, usage tree and MCP server usage for one feature (below). |
| Repository dashboard | **Usage & cost** for one repository. |
| **Usage** view (activity bar) | Workspace-wide or IDE-metasession usage over time (below). |
| **Agents** view | Average credits per run for each agent. |

## Usage view

- Tabs: **Workspace** (your development work) and **IDE metasessions** (the
  app's own AI work).
- Time frame: **Day / Week / Month / Year** (UTC periods).
- **AIC: you vs background** (both tabs) splits AIC between user-invoked
  workspace sessions and background IDE metasessions: an overall split meter
  with percentages plus a stacked bar per period.
- Sections include **By period**, **By model**, **By provider**, **MCP
  servers**, prompt usage, skill telemetry, an activity calendar, and (IDE scope)
  **AIC by activity**, recent metasession captures and operation timing.
- **AIC by activity** groups background operations by what they were for
  (Review board, summaries, Task Tracker, agents…), with run counts, tokens and
  expandable per-step AIC (`GET /api/usage/ide/operations?from=&to=`).
- When some charges are unreported, AIC shows the known amount as a lower bound
  (`2.40+`) with the number of unreported charges, instead of hiding the total.
- KPI cards count up to compact values (for example `671.1M`; hover for the
  exact figure) with a per-period sparkline. Prompt usage shows summary tiles,
  a per-day activity column chart and smooth request charts with hover
  tooltips; every chart keeps a **Data table**. Missing values are gaps, never
  zero.

## Feature dashboard

Open a feature to see:

- **Overview** — PR summary (for PR-review features) and the AI **work summary**.
- **Usage & cost** — KPI cards (**AIC used**, **Total tokens**, **Sessions**,
  **Time spent**) and **AIC over time**, **AIC by model** and **Tokens over
  time** charts.
- **Usage tree** — nested usage per subcategory and session.
- **MCP servers** — observed MCP usage for the feature.
- **Feature skills** and **Shared context** — see [Skills](skills.md).

## What rolls up where

Usage aggregates across **feature → subcategory (group) → session**; workspace
totals include every feature. Moving sessions or features moves their usage.
Workspace totals can include retained usage from deleted features/sessions —
deleting work is not a billing reset. Session charges are not split between the
MCP tools or skills they used.

Every AI call is either:

- a **user session** — your interactive development work, or
- an **IDE metasession** — work the app runs for you: summaries, Task Tracker AI and
  tracking, repository analysis, PR reviews, agents and AI monitors.

Warm (pooled ACP) metasessions bill from the CLI's `session.usage_record`
events in `~/.copilot/session-state/<id>/events.jsonl` when the CLI session
store hasn't flushed them yet, so live warm work still gets AIC.

Metasession usage is itemized per operation and reported as **IDE AI**,
separate from feature development cost. Agent and automation usage is also
attributed to the originating feature when there is one. See
[Metasessions](../metasessions.md#internal-scope--ide-ai).

## Related

- [Sessions](sessions.md) — where live metrics originate.
- [Feature categories](feature-categories.md) — the hierarchy usage rolls up.
- [Architecture](../architecture.md#live-usage--cost--ui) — tail → normalize →
  credit → aggregate → SSE data flow.
