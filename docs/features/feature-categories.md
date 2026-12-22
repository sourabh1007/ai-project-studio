# Feature categories — how work is organized

AI Project Studio groups every AI CLI run into a hierarchy so related work stays
together and its cost rolls up.

```
Repository            (optional git checkout the work targets)
└─ Feature            (can contain nested features)
   ├─ Subcategory     (optional session grouping)
   │  └─ Session      (one interactive CLI run)
   └─ Agent tab       (Review Board, New Task or Bug Bash)
```

Only the **feature** is required; add the other levels when they help. Features
without a repository live under **Scratchpad**.

## Where to find it

Click **Explorer** at the top of the activity bar (Ctrl+B toggles the sidebar).
The Explorer tree sits on the left of the Workspace view; drag its edge to resize.

## Repository (optional)

A saved git checkout that features can target.

- **Add:** click **Add repository** in the Explorer header, choose the
  **GitHub** or **Azure DevOps** tab (sign in if prompted) and pick a
  repository. Then choose **Clone to folder**
  (**Clone in background** starts the clone and closes the dialog; a
  notification reports when it is ready or shows git's error) or **Use existing
  checkout** (**Add repository**).
- **Context badge:** each repository is analyzed in the background into a
  **repository context** fed to sessions started under it. The badge shows
  **Pending → Analyzing → Ready** (or **Refreshing** / **Failed**). A pending or
  failed context does not block new sessions. Click the badge or **View
  context** for the summary, steps and errors.
- **Repository dashboard:** click the repository name (or **Agent readiness**
  in its `⋯` menu) for **Overview**, **Agent readiness**, **Skills**, **Custom
  agents**, **Docs & TSGs** and **Usage & cost**.
- The `⋯` menu also has **Usage breakdown** and **Remove repository**.

## Feature

The main organizing unit: a task, ticket or area of work, attached to a
repository or repo-less.

- **Create:** the `+` on a repository row → **New feature** (or **Open Pull
  Request** to create a PR-review feature, see [PR reviews](pr-reviews.md)).
- The feature's `⋯` menu: **Rename**, **Add subcategory**, **Move to…**, **Open
  Pull Request**, **Import session**, **Add agent**, **Delete feature**.
- **Agents:** **Add agent** attaches an available agent (Review Board, New Task,
  Bug Bash); each opens as a workspace tab. Availability depends on
  prerequisites such as a linked repository or PR. See [Agents](../agents.md).
- Opening a feature shows its **dashboard**: overview, usage charts, usage tree,
  MCP servers, **Feature skills** and **Shared context**. See
  [Usage & cost](usage-and-cost.md#feature-dashboard).

## Subcategory (optional)

Groups sessions (and nested features) within a feature. Create one with **Add
subcategory** in the feature's `⋯` menu; rename or delete it from its own menu.
The API and usage roll-ups call subcategories **groups**.

## Session

One interactive CLI run in the embedded terminal, created with the feature's
**New session** (`+`) button. See [Sessions](sessions.md).

## Reorganizing

Drag sessions, subcategories and features to a new place in the Explorer, or use
**Move to…**. Usage history moves with them.

## Related

- [Sessions](sessions.md) — run work inside a feature.
- [Usage & cost](usage-and-cost.md) — how cost rolls up.
- [Architecture](../architecture.md#repository-context-generation) — repository
  context and session bootstrap internals.
