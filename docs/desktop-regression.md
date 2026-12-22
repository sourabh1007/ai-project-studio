# Packaged desktop regression

Two layers protect the Electron shell:

| Layer | Command | What it proves |
| --- | --- | --- |
| Harness | `npm run test:desktop:harness` (`node --test desktop/tests/*.test.cjs`) | Lifecycle, preload, clipboard, provisioning, packaging, update and shutdown logic with fakes/fixtures. Runs in `ci.yml` and `release.yml`. |
| Packaged smoke | `npm run test:desktop:smoke` (`desktop/scripts/smoke.cjs`) | The real packaged shell, BrowserWindow and preload start against a **synthetic** backend/document and acknowledge version IPC. Manual; not run in CI. |

The smoke is a shell smoke, not native-input or production-readiness
certification: it never imports the production backend, renders the production
UI, runs a provider or injects keys.

## Running the smoke

From the repository root (Node ≥ 24.20.0, dependencies installed). Build a
candidate first if needed:

```powershell
npm run build
npm run stage --workspace desktop
npm run pack:dir --workspace desktop      # → desktop/release/<platform>-unpacked
npm run test:desktop:smoke
npm run test:desktop:smoke -- --exe "C:\candidate\AI Project Studio.exe"
npm run test:desktop:smoke -- --ready-delay-ms 500 --timeout-ms 30000 --seed 42
```

| Option | Meaning |
| --- | --- |
| `--exe` / `CW_TEST_EXE` | Unpacked or installed executable (not an installer). Default `desktop/release/win-unpacked/AI Project Studio.exe`. On macOS pass the binary inside `Contents/MacOS`; Linux needs an unpacked executable with adjacent `resources/app.asar`. |
| `--out` | Results parent (default `desktop/test-results`, git-ignored). Each run creates a fresh child directory; never point it at a live profile. |
| `--timeout-ms` | 1,000–60,000 (default 30,000); includes cleanup. Startup probes use up to 15 s of it; CDP calls keep 5 s limits. |
| `--ready-delay-ms` | 0–5,000 synthetic backend readiness delay. |
| `--seed` | Recorded for reproducibility; inputs are not randomized. |
| `--clipboard` | Opt-in real clipboard IPC scenario (below). |
| `--baseline-clipboard` | Source-only check of `isClipboardText` at 32,768/32,769 code units; never touches the OS clipboard. |

Exit codes: **0** pass, **1** failed or interrupted, **2** unsupported. Before
launch the harness hashes the package and compares its shell/fixture sources
with the checkout; a stale or pre-isolation package is unsupported and never
launched. The harness never builds, installs, updates or rewrites an artifact.

## Isolation

- Each run gets a fresh cwd, HOME/USERPROFILE, APPDATA/LOCALAPPDATA, XDG dirs,
  Chromium profile and scratch directory. The child environment is
  allow-listed: no inherited tokens, CLI shims, `CW__*`, `NODE_OPTIONS`,
  dev-mode switches or updater simulation flags.
- `CW_DESKTOP_SMOKE_ROOT` plus a generated marker/token select the desktop test
  seam, which validates cwd, profile environment and fixture bytes before the
  shell reads its theme or takes the single-instance lock. Providers are empty
  and the updater is a no-op. Normal launches are unaffected.
- Backend and CDP use loopback only; ports and PIDs are discovered at runtime.
- On Windows the app starts suspended inside a kill-on-close Job Object
  (`desktop/scripts/owned-process.ps1`, PowerShell 7 preferred, Windows
  PowerShell fallback, `-NoProfile`), so descendants can't escape. POSIX uses a
  process group; abrupt controller SIGKILL cleanup is not qualified there.
- Cleanup retries transient Windows profile locks; a removal failure fails the
  run. Only `manifest.json` is retained.

`manifest.json` records source HEAD/dirty state, source/lockfile/harness hashes,
executable and `app.asar` SHA-256, OS/Node/CDP/app identity, configuration and
seed, outcomes and scope exceptions. HEAD identifies the checkout, not the
commit an older artifact was built from. Renderer output, commands, clipboard
content and credentials are never retained.

## Clipboard IPC scenario (opt-in)

Run only on an **idle, dedicated desktop**:

```powershell
npm run test:desktop:smoke -- --exe "C:\candidate\AI Project Studio.exe" --clipboard --timeout-ms 60000
```

It exercises the real packaged main/preload clipboard IPC (still with the
synthetic document): round-trips 32,768, 32,769, 65,536, 1,048,576 and 4,194,304
UTF-16 code units including emoji and CRLF, checks that over-limit and empty
writes leave a known baseline untouched, and checks explicit clear. Original
text/HTML/RTF/PNG formats are restored best effort while the synthetic marker
still owns the clipboard; unknown/custom/file formats are reported unsupported
before mutation. An interruption can leave synthetic text, and the manifest
reports failed or skipped restoration. Only sizes and outcomes are recorded.
This is not physical paste/focus qualification.

## Clipboard and paste rules

Keep these invariants when changing `desktop/clipboard.cjs`, `ipc-input.cjs`,
`preload.cjs` or terminal paste handling:

- Desktop pins **Electron 44.9.3** (64-bit; macOS 13+ is an Electron 44
  requirement). Await native reads and bound app-owned materialization of lazy
  clipboard items; PNG checks before decode don't bound OS-side extraction.
- Windows file lists use Electron's `text/uri-list` → `CF_HDROP` mapping. The
  raw-buffer fallback accepts validated UTF-16 and ASCII ANSI paths; non-ASCII
  ANSI is rejected, never decoded with a guessed codepage.
- macOS Edit menu Copy/Paste/Paste and Match Style use Electron's native roles.
  Windows/Linux menus use accelerator-free custom clicks so keyboard paste has
  one dispatcher. Terminal keyboard paste never reads the clipboard itself; the
  trusted paste event is the single owner.
- `desktop.copyText(text)` resolves `{ ok: true }` after a native write and
  supported verification, else `{ ok: false, error, writeState }` with
  `writeState` `not-written | unknown | written`. macOS skips programmatic
  readback so copy doesn't need paste permission.
- URL/path validation is capped at 32 Ki code units; clipboard text has a
  separate **4 Mi UTF-16 code unit / 8 MiB** budget, checked after terminal
  normalization. No truncation or size bypass.
- Empty copy is rejected (`empty-text`). `desktop.clearClipboard()` is the only
  intentional clear; ordinary UI gestures never call it.
- Native throws/IPC rejections are ambiguous and failed readback means the write
  happened: neither permits a second writer. Only definite pre-write
  unavailability may fall back, and only while the original target owns input.
- Copy buttons wait for the final result; failures surface in the app alert.
  `studio:clipboard-result` carries outcome codes only, never content. Chromium
  owns cut; don't race a second async write against it.
- Paste text is passed to xterm unchanged. One capture listener owns each
  native paste event; event identity (not content or timing) rejects repeated
  handling of the same event, so deliberate identical pastes are both accepted.
  Don't add a content/timing debounce — it drops intentional repeats.
- Async right-click/image reads are bound to the mounted terminal, input target
  and focus generation; focus change, blur or unmount invalidates them.
  Untrusted (script-dispatched) paste events are rejected.
- Terminal font/size changes must go through the shared guarded
  fit/resize/repaint path (with bounded measurement retries and
  `document.fonts` re-measure), never a bare `fit.fit()`, or xterm and the PTY
  disagree on geometry.

## Physical input qualification

Handler-fixture tests verify single payloads, deliberate repeats, separate Enter,
large UTF-8, IME passthrough, async ownership and resize guards, but cannot
reproduce native insertion or ConPTY/provider rendering. Physical qualification
uses the installed candidate with the production UI/backend on a dedicated
machine. Record candidate SHA/artifact hash, OS and Electron versions,
architecture, keyboard/IME, display scale and provider CLI version. Use
synthetic markers only; keep counts, timing and geometry — never prompts,
clipboard content, file paths or transcripts.

### Windows

Enable **Session diagnostics → Record terminal input metadata (opt-in)** in the
terminal, then return focus to it. The per-view recorder keeps the last **128**
records in memory only (relative times, operation IDs, source/trust, focus
epoch, terminal generation, byte counts, transport sequence numbers, grid size,
composition/paste flags) — no text, paths, hashes or output, no persistence or
export. Disabling or closing the view erases it. Operation IDs identify handler
operations, not physical gestures.

1. One physical Ctrl+V, then a separate Enter. Compare accepted `paste-event`,
   `paste-call`, `xterm-data` and `transport-input` counts/sequences (large
   pastes span several frames; `submit-key` is separate). Test Edit menu paste
   and right-click separately.
2. Two deliberate identical pastes, including fast pairs. Same operation ID plus
   `duplicate-event` means repeated handler invocation; two accepted events do
   not prove two gestures. Note any trailing DOM `input`/`beforeinput` with its
   trust/composition flags.
3. LF/CRLF, emoji/wide/combining characters, > 64 KiB UTF-8, IME composition,
   modal focus, tab changes, blur/refocus, pending image/right-click reads and
   reconnect: no stale read may reach a new owner. Repeat font changes, resize
   and monitor/DPI moves while composing; renderer and PTY sizes must agree.
4. Disable recording when done.

### macOS

1. Edit menu Copy/Paste/Paste and Match Style have native Command equivalents.
   Test physical Cmd+C/Cmd+V and menu clicks in an input, textarea, modal field
   and focused terminal; input must never cross between them.
2. At a ready CLI prompt: ASCII, LF/CRLF multiline, emoji, combining/wide
   characters and > 64 KiB. One action inserts one payload and paste never
   submits; a separate Enter submits once. Repeat identical pastes. Ctrl+C
   interrupts without a selection, Cmd+C copies a selection, Shift variants add
   no second paste owner; Cmd+Option+Shift+V goes through the menu role.
3. Paste/copy during and right after Japanese/Chinese IME composition; switch
   tabs, open/close a modal, refocus and reconnect during a pending image or
   right-click read — no stale paste, redirected fallback or focus theft.
4. Resize while typing/pasting; change font and theme; move between Retina and
   non-Retina displays; sleep/resume. Counts stay unchanged, PTY and xterm
   geometry agree, and uncertain input is not replayed after reconnect (a notice
   explains discards).
5. Check text, image and file clipboard formats separately; failed or cancelled
   reads never fall back to stale text or auto-retry. Repeat text cases in a
   browser on macOS to separate Electron menu routing from browser input.

CI and release builds on macOS do not establish physical keyboard, focus or PTY
behavior.

## Release gate

`release.yml`'s `verify` job checks out the exact `github.sha` and runs
`npm run build`, `npm run test:desktop:harness` and both coverage gates on
ubuntu-latest, windows-latest, macos-15 and macos-15-intel. Installer builds
(Windows x64, macOS arm64/x64) depend on it and record candidate provenance with
`desktop/scripts/release-candidate.cjs`. This gates packaging on source
verification; it is not native or physical-input qualification. See
[integration qualification](integration-qualification.md).
