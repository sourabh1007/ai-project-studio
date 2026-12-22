# MCP servers — Model Context Protocol

The **MCP Servers** view shows and, where the source supports it, edits each
provider's MCP configuration. It is not a complete inventory of the tools an
active CLI has loaded.

## Where to find it

Click **MCP Servers** in the activity bar and choose a provider tab: **Copilot**,
**Agency** (Microsoft internal only), **Claude**, or **This App** (the app's own
`ai-project-studio` server). Choosing a tab does not change the active CLI.

Cards show the server's name, source scope/provenance and connection status
(**Not checked**, **Checking…**, **Auth required**, **Connection failed**,
**Disabled**). Workspace trust, overlays, inherited configuration and managed
policy can change what the CLI actually loads.

## Supported operations

Every operation is gated per source. Open **Supported operations and
limitations** on a card to see which apply and why others are unavailable:

| Operation | Notes |
| --- | --- |
| Add servers / Edit configuration / Remove configuration | Read-only sources (inherited, resolved, app-owned) refuse edits. Agency built-ins can't be added or deleted, only disabled. |
| Enable / disable | Only where the source has a supported enabled field or native toggle. |
| Inspect tools | Independent discovery connection (see below). |
| Enable / disable tools | Only where the provider supports a tools allow-list; otherwise use native tool permissions. |
| Reconnect live sessions | Where supported, sends the provider's live-reload command to open sessions. |

**Add server** and **Edit** take a structured specification (transport,
command and separate arguments, or URL). Keep each argument separate, including
Windows paths with spaces. Don't put credentials in command text; use the
source's environment/auth mechanism. Empty files load as unconfigured; UTF-8 BOM
JSON is accepted; malformed non-empty files produce a repairable error rather
than a silent reset. Writes atomically replace the whole file.

## When changes apply

Saved changes apply to **new** CLI sessions. When running sessions still use the
previous configuration, the view says how many and offers **Restart running
sessions** (or **Later** / **Keep them running**). Restarting interrupts any
running turn in those sessions.

## Inspect tools and sign-in

**Inspect tools** opens a dialog that connects independently and requests
`tools/list`; **Refresh tools** (or **Retry discovery**) repeats it. This probe
does not restart a running CLI or prove that a native session enabled those
tools. Inspection is bounded by the backend's discovery budget; a timeout is a
failed inspection, not an authentication verdict.

Authentication stays provider/server-owned. When a server reports sign-in is
required, the dialog can open a supported sign-in page or device-code flow; the
app never collects credentials. Complete sign-in, then **Check again**. For
Agency, **Check all configured servers** runs the check across every configured
server.

On Windows, stdio servers launch only native `.exe`/`.com` executables. Installed
`npm`/`npx` shims are resolved to npm's JavaScript entry point and run with
native Node; other `.cmd`/`.bat` launchers require an explicit trusted
`cmd /d /s /c` command or the underlying executable. No implicit shell is used.

## Related

- [Sessions](sessions.md) — active CLI selection and native authentication.
- [Console control](console-control.md) — the app's own MCP tools.
- [Backend module reference](../backend-modules.md) — MCP service boundaries.
- [Integration qualification](../integration-qualification.md) — deterministic
  coverage versus real server/authentication qualification.
