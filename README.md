# Nawi

A screen capture and recording studio — capture, record, annotate, edit, library, export.

Electron + React + TypeScript. Windows-first, but the codebase is cross-platform.

## Download

**There are no installers to download yet.** The only release, `v0.1.0`, is a
pre-release with no files, so the `releases/latest` link below answers 404. Until
the first full release, build Nawi from source (see [Quick start](#quick-start)).

Releases are listed at <https://github.com/AlexanderVegazo26/nawi/releases>;
[releases/latest](https://github.com/AlexanderVegazo26/nawi/releases/latest) is
the newest one. Each release is tagged `v<version>` — version 0.1.1 is `v0.1.1`.
In the table, `<v>` is the version number.

| Platform | File to pick | Notes |
|---|---|---|
| Windows | `Nawi-Setup-<v>.exe` | One NSIS installer for both x64 and arm64; it installs the build matching your machine. |
| macOS, Apple Silicon | `Nawi-<v>-arm64.dmg` | |
| macOS, Intel | `Nawi-<v>.dmg` | |
| Linux, Debian/Ubuntu | `nawi_<v>_amd64.deb` or `nawi_<v>_arm64.deb` | Preferred over the AppImage — see [AppImage and the Chromium sandbox](#appimage-and-the-chromium-sandbox). |
| Linux, Fedora/RHEL | `nawi-<v>.x86_64.rpm` | x64 only. |
| Linux, other | `Nawi-<v>.AppImage` (x64) or `Nawi-<v>-arm64.AppImage` | No install step; may need a workaround on Ubuntu 24.04 and later. |

A release also carries `Nawi-<v>-mac.zip` and `Nawi-<v>-arm64-mac.zip` (the
macOS app zipped instead of in a disk image), and `latest*.yml` and `.blockmap`
files. The last two are update metadata, not something to download.

**Every build is unsigned**: no Windows code-signing certificate, no Apple
Developer ID, no notarization. Windows SmartScreen warns before the installer
runs, and macOS Gatekeeper blocks a downloaded copy until its quarantine flag is
cleared. The steps for each are under [Windows](#windows), [macOS](#macos) and
[Linux](#linux) in [Installing and first run](#installing-and-first-run).

## System requirements

- **A 64-bit x64 or arm64 machine.** Those are the only architectures built
  (`electron-builder.yml`).
- **Windows 10 or later; macOS 13 (Ventura) or later.** These are the minimums
  the bundled Electron states for itself in its README's *Platform
  support* section. Nawi adds no check of its own and has not been tested at
  those minimums.
- **Linux:** Electron gives no version number — it supports major distributions
  (Ubuntu, Fedora, Debian) in releases still supported by both Chromium and the
  distribution. Screen capture and recording need a desktop session; see
  [Linux](#linux) for the sandbox note that applies to the AppImage.
- **macOS permissions:** Screen Recording for any capture, and Microphone if you
  record with the microphone track on. Both are granted in System Settings; the
  walk-through is under [macOS](#macos).
- **Node.js, for the `nawi` CLI and the MCP stdio bridge — even with the
  packaged app.** Both are plain scripts unpacked next to the app and run by
  *your* `node`, not by the app's own runtime (`asarUnpack` in
  `electron-builder.yml` exists for exactly that). Node 26 is the version this
  repo declares (`engines` in `package.json`, `.nvmrc`) and the only one CI runs
  them on; older versions are untested. The app itself needs no Node installed.
- **Building from source:** Node 26 or later and npm.
- **Android tooling** (`mobile_*` tools) needs adb from the Android SDK;
  `nawi mobile-doctor` reports what is missing. `nawi mobile-inspect` reads an
  `.apk` with no SDK installed.

## Where your data lives, and uninstalling

Everything Nawi stores is in one per-user folder, Electron's `userData`
directory:

| OS | Folder |
|---|---|
| Windows | `%APPDATA%\nawi` |
| macOS | `~/Library/Application Support/nawi` |
| Linux | `$XDG_CONFIG_HOME/nawi`, or `~/.config/nawi` when that is unset |

The folder name is the lowercase package name, not "Nawi". These are the paths
the CLI and the MCP bridge themselves use to find the running app
(`src/mcp/endpoint.ts`). Starting the app or `nawi serve` with
`--user-data-dir <dir>` uses another folder instead.

| Inside it | What |
|---|---|
| `settings.json` | Settings, including the global hotkeys |
| `library/index.json` | The library's records (one flat JSON array) |
| `library/assets/` | The captured images and finished recordings |
| `library/captures/<id>/v<n>/` | Per-capture sidecar revisions |
| `library/recordings/<id>/` | Recordings in progress, and interrupted ones awaiting recovery |
| `runs/`, `studies/`, `explorations/` | Saved flow runs, `mobile_study` and `mobile_explore` results |
| `ai/` | The model access layer's response cache and outbound log |
| `mcp.json` | The agent endpoint's address and token; present only while Nawi runs |

**Uninstalling the app does not delete this folder.** Remove the app the usual
way for your system (Windows: *Settings → Apps*; macOS: move `Nawi.app` to the
Trash; Linux: remove the `nawi` package, or delete the AppImage), then delete the
folder above yourself if you also want your captures and settings gone.

**If the library comes up empty after a crash or a hand edit:** when
`library/index.json` cannot be parsed, Nawi does not overwrite it. It renames it
to `index.json.corrupt-<timestamp>` in the same `library` folder and starts with
an empty library. Your files are still in `library/assets/`, and the renamed
index still names them. To get the library back, quit Nawi, repair the JSON in
the `.corrupt-` file and put it back as `index.json` — merging in any records
from a new `index.json` if you have captured since.

## Known limitations

The ones a new user meets first. Feature-level gaps are in
[Known gaps](#known-gaps).

- **No application icon.** `resources/` holds only the macOS entitlements file,
  so every build shows the default Electron icon.
- **Unsigned builds** on every platform; see [Download](#download).
- **No auto-update.** `electron-updater` is a dependency but nothing in `src/`
  imports it, and `publish` is unset in `electron-builder.yml`. To update,
  download a newer release and install it over the old one.
- **Webcam on macOS** is declared (camera entitlement and usage string, as for
  the microphone) but has not been tested on a Mac.

## Quick start

For contributors building from source. If you just want to *use* Nawi, go to
[Installing and first run](#installing-and-first-run).

```bash
npm install
npm run install-electron   # Electron (44+) fetches its binary separately
npm run dev
```

> **Note on `npm install`:** Since Electron 44, Electron no longer downloads its binary from a
> `postinstall` hook — `npm run install-electron` (which runs
> `node node_modules/electron/install.js`) does it, once.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Runs the app with HMR against the Vite dev server |
| `npm run build` | Production build into `out/` |
| `npm run typecheck` | `tsc --noEmit` over both the node and web projects |
| `npm run typecheck:node` / `typecheck:web` | One project at a time |
| `npm run test:unit` | Vitest unit suite (no app launch, no DOM required) |
| `npm run test:agent` | Typecheck + unit suite, with a fix-ready report in `.test-report/summary.md` |
| `npm run test:coverage` | Unit suite with V8 coverage; report in `.test-report/coverage/` |
| `npm run test:e2e` | Builds, then runs Playwright against the real app |
| `npm run test:renderer` | The main window's UI in Playwright Chromium (no Electron): axe a11y + responsive checks |
| `npm run package` | Builds an unpacked app for the machine you are on: `release/win-unpacked/` on Windows, `release/mac/` on macOS, `release/linux-unpacked/` on Linux (on an arm64 machine: `win-arm64-unpacked`, `mac-arm64`, `linux-arm64-unpacked`) |
| `npm run dist` | Builds a distributable installer for the current platform |
| `npm run dist:win` / `dist:mac` / `dist:linux` | Builds one platform's installers explicitly |

## Installers

| Platform | Artifacts | Architectures |
|---|---|---|
| Windows | NSIS installer (`.exe`) | x64 and arm64 in **one** installer |
| macOS | `.dmg` + `.zip` | x64, arm64 (a file each) |
| Linux | AppImage, `.deb`, `.rpm` | x64, arm64 (a file each; rpm x64 only) |

macOS and Linux ship **separate x64 and arm64 files** (except the Linux `.rpm`,
which is x64 only) — pick the one matching your hardware. Windows is different:
electron-builder puts both architectures into a single `Nawi-Setup-<version>.exe`
(the name is `nsis.artifactName` in `electron-builder.yml`), and the installer
picks the right one. The exact file names are in [Download](#download).

**There is no auto-update yet.** `electron-updater` is a dependency, but nothing
in `src/` imports it and `publish` is unset in `electron-builder.yml`, so an
installed Nawi never looks for a newer version: you update by downloading a newer
release. The macOS `.zip` and the `latest*.yml` / `.blockmap` files are built
anyway because `electron-updater` would need them once it is wired up (its macOS
updater looks the update up by its zip).

**electron-builder cannot cross-compile** — a macOS `.dmg` can only be produced
on macOS. `.github/workflows/release.yml` runs the three-OS matrix that actually
builds all of them; a local `npm run dist` only ever produces your own platform's.

**No build is code-signed yet.** What that means for you as a *user* is in
[Installing and first run](#installing-and-first-run), per platform. For a
maintainer: signing turns on by providing `CSC_LINK` / `CSC_KEY_PASSWORD`
(Windows) and `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` plus
`notarize: true` (macOS). No application icon is set either, so all three ship
the default Electron icon.

## Installing and first run

Audience: someone installing a released build and taking their first capture.
Contributors running from source want [Quick start](#quick-start) instead.

Two things behave differently on every platform, and both bite on first run:
**who grants screen-recording permission**, and **whether system audio can be
recorded at all**. Here is the whole matrix before the per-OS steps.

| | Windows | macOS | Linux |
|---|---|---|---|
| Per-app screen permission | None — the OS does not ask | Yes: TCC, granted in System Settings | Your desktop environment / portal |
| Relaunch after granting | No | **Yes** | No |
| System audio recorded | **Yes** (loopback) | No | No |
| Microphone | Prompted when you first record with it on | Prompted when you first record with it on | Prompted when you first record with it on |

> **If a capture fails, you get the recovery card — on every platform, and for a
> screenshot or a recording alike.** That is the panel naming the exact settings
> path, with a button that opens it, a re-check button, and a *What went wrong*
> line quoting the underlying error verbatim. It is raised by a capture that
> actually failed, not by a permission status, so it is reachable on Windows
> (where the OS reports screen access as `granted` unconditionally) and on a
> first-ever macOS attempt (where the OS has not been asked yet).
>
> Two honest caveats. If Nawi cannot even *read* the permission status, there is
> no settings path to put on a card and you get a transient error message
> instead — rare, but it is the one path with no card. And a failed *recording*
> raises the card **and** a transient message, while a failed *screenshot*
> raises one or the other; that difference is cosmetic, not a difference in what
> you can do about it.
>
> Because the card quotes the real error, a failure that is not about permission
> at all — no supported video encoder, a lost source, no disk — says so on the
> card rather than being dressed up as a permission problem. Read that line
> before you go looking for a toggle.
>
> **How far this is verified:** by reading the code and by unit tests over the
> per-platform card copy, plus one end-to-end assertion that pins what Windows
> reports. CI runs the E2E suite on both ubuntu and Windows runners, so that
> assertion is a merge gate.
> Nobody has exercised this flow on a real macOS or Linux machine — the macOS
> and Linux wording below is verified as *copy*, not as observed behaviour.

> **Known defect: the card is titled "Aperture", not "Nawi."** It reads *"Aperture
> needs screen recording access"* (on Windows, *"Aperture couldn't read your
> screen"*). This is the right card for Nawi, not another application. Aperture is
> the project codename, and the card's copy is transcribed verbatim from a
> normative specification block that was never renamed — so the fix belongs in the
> spec first, and the test that asserts the string is faithfully pinning the spec
> rather than encoding a typo.

### Windows

1. Download `Nawi-Setup-<version>.exe` and run it. There is one installer for
   both architectures; it installs the arm64 build on Windows-on-ARM and the x64
   build otherwise. **SmartScreen will warn you**, because the build is not
   code-signed. Choose **More info → Run anyway**.
2. Launch Nawi and take a screenshot. **Windows has no per-app screen-capture
   permission**, so there is nothing to grant and nothing to relaunch for.
3. Record. **System audio is captured on Windows and only on Windows** — Nawi
   asks the OS for the loopback device. The *Record system audio* track is on by
   default.
4. Microphone and webcam are prompted **when you press Record with that track
   ticked** — not when you tick it, and never at startup. Denying either leaves
   the screen recording running; the HUD shows that track as failed.

**If a capture fails anyway**, that is not a permission problem, because Windows
has none to give. The real causes are a display driver, a remote/RDP session, or
workplace group policy — and Nawi's recovery card names exactly those, since a
failed capture is what raises it here rather than a permission status. Its
**Open System Settings** button lands on **Settings → Privacy & security**: the
closest honest destination, since Windows exposes no screen-capture privacy
page, and there is no relaunch prompt because the macOS grant-then-relaunch
state does not exist on Windows. The card's *What went wrong* line is the useful
part on this platform — it quotes the actual error, which is what tells driver
apart from policy.

### macOS

1. Open the `.dmg` and drag Nawi to Applications. Pick the build matching your
   hardware: `Nawi-<version>-arm64.dmg` for Apple Silicon, `Nawi-<version>.dmg`
   (no suffix) for Intel.
2. **Gatekeeper will still block the first launch.** The build is ad-hoc signed (a
   consistent signature with no Apple identity), not notarized, so a *downloaded*
   copy is quarantined and macOS refuses it until you allow it. Either right-click
   Nawi in Applications and choose **Open**, then **Open** again, or (on newer
   macOS) allow it under **System Settings → Privacy & Security → Open Anyway**,
   or clear the quarantine flag:
   ```bash
   xattr -dr com.apple.quarantine /Applications/Nawi.app
   ```
   Releases up to 0.1.1 were not signed at all: their bundle signature did not
   match the bundle and Apple Silicon reported *"Nawi is damaged and can't be
   opened"* or did not start it. It was not damaged. The release workflow now
   starts the packaged arm64 app on a macOS runner before it publishes.
   Building and running locally never reproduces the quarantine, because it is
   applied only to downloads.
3. Launch Nawi and **take a screenshot** (Capture region / full screen). This is
   what triggers macOS's screen-recording request — Nawi deliberately does not
   ask at install or at launch.
4. Grant it in **System Settings → Privacy & Security → Screen & System Audio
   Recording**, then switch **Nawi** on. The recovery card's **Open System
   Settings** button deep-links straight to that pane.
5. **Relaunch Nawi.** macOS reads the grant at process start, so it does not take
   effect in the already-running instance. The card carries a **Relaunch now**
   button next to the note *"Already granted it? macOS sometimes needs … to
   relaunch before it takes effect."*
   Be aware of what that button is and is not: it appears on **every** macOS
   permission card, because Nawi flags the possibility from the platform alone.
   It does **not** detect that you specifically are in the
   granted-but-not-relaunched state. If capture still fails after you have
   granted access, relaunch — the app will not work it out for you.
6. Record. **System audio is not captured on macOS.** The *Record system audio*
   track is on by default, so a default recording shows that track in an error
   state reading *"System audio is not available on this platform."* That is
   expected, not a fault: the video and any microphone track record normally.
   Untick the track to keep the HUD clean.
7. Microphone and webcam are prompted **when you press Record with that track
   ticked** — one at a time, and never together. Denying either leaves the screen
   recording running.

### Linux

1. Install the package for your distribution — `.deb` (Debian/Ubuntu,
   x64/arm64) or `.rpm` (Fedora/RHEL, **x64 only**) where you can, otherwise the
   `.AppImage` (x64/arm64). The packages install to `/opt/Nawi`. An AppImage
   must be marked executable before it will run:
   ```bash
   chmod +x Nawi-*.AppImage && ./Nawi-*.AppImage
   ```
   If it aborts at once, see
   [AppImage and the Chromium sandbox](#appimage-and-the-chromium-sandbox).
2. Screen capture goes through **your desktop environment's screen-sharing
   settings**, not an app-level permission — that is the wording Nawi itself
   uses, because it has no way to name your particular desktop's settings app.
   (Whether your compositor prompts via a portal on first capture is a property
   of your desktop environment, not of Nawi, and is not something this repo can
   confirm for you.)
3. If a capture fails, the recovery card points at those settings — but its
   **Open System Settings** button cannot work on Linux and will tell you it
   could not open settings. That is by design, not a crash; open them yourself.
4. Record. **System audio is not captured on Linux**, and the default-on *Record
   system audio* track shows *"System audio is not available on this platform."*
   — same as macOS, and equally expected. Microphone and webcam are prompted when
   you press Record with that track ticked.

#### AppImage and the Chromium sandbox

On systems that restrict unprivileged user namespaces — Ubuntu 24.04 and later
do by default — Electron can abort at startup with:

```
The SUID sandbox helper binary was found, but is not configured correctly.
Rather than run without sandboxing I'm aborting now.
```

This project's own CI hit exactly that on `ubuntu-latest`, when `nawi serve`
started Electron. Nothing is wrong with your download.

- **Prefer the `.deb` or `.rpm`.** Their post-install script (electron-builder's
  stock one) sets up the `chrome-sandbox` helper under `/opt/Nawi` and, where
  AppArmor is enabled and accepts it, installs an AppArmor profile for the app.
  An AppImage has no install step, so nothing does that for it.
- **If you have to use the AppImage**, the standard workaround is to start it
  with Chromium's `--no-sandbox` switch:
  ```bash
  ./Nawi-*.AppImage --no-sandbox
  ```
  Be clear about what that does: it **turns off Chromium's process sandbox** for
  the whole app, which is one of the protections listed under
  [Security posture](#security-posture). Nawi never passes that switch itself
  and has no setting for it; it is your call, per launch.
- `nawi serve` accepts only `--user-data-dir` and does not pass `--no-sandbox`
  on, so on an affected system run it against a `.deb`/`.rpm` install.

### Putting the `nawi` CLI on your PATH

Nawi ships a `nawi` command-line front end, but **the installers deliberately do
not modify your system PATH** — an installer mutating machine-wide PATH leaves
residue behind on uninstall. Two ways to get it:

- from a clone of this repo, build first and then install — `bin` points at
  `out/cli/index.js`, and `out/` is build output that is not in git:
  ```bash
  npm install
  npm run build
  npm install -g .
  ```
- or point your shell at the copy inside the installed app. It is unpacked from
  the asar precisely so plain `node` can run it:
  - Windows — `<install dir>\resources\app.asar.unpacked\out\cli\index.js`
  - macOS — `/Applications/Nawi.app/Contents/Resources/app.asar.unpacked/out/cli/index.js`
  - Linux — `<install dir>/resources/app.asar.unpacked/out/cli/index.js`
    (`<install dir>` is `/opt/Nawi` for the `.deb` and `.rpm`)

  Run it as `node <that path> <command>`, or wrap that in a shell alias or
  script.

Either way the CLI is run by your own Node.js — see
[System requirements](#system-requirements).

> **Linux packages:** going by electron-builder's stock post-install script, the
> `.deb` and `.rpm` link `/usr/bin/nawi` to the *application* executable
> (`/opt/Nawi/nawi`), not to this CLI. On such an install a bare `nawi` starts
> the app, so give the CLI a different alias name. This is read from the
> packaging template, not checked on an installed system.

What the CLI can do is in [Agent access](#agent-access--mcp-and-cli).

### Connecting an MCP client

An MCP client does not talk to the app directly. It starts the **stdio bridge**,
a small script shipped with Nawi, and the bridge forwards every message to the
running app's loopback endpoint.

- **The bridge script** is unpacked next to the CLI:
  - Windows — `<install dir>\resources\app.asar.unpacked\out\mcp\stdio-bridge.js`
  - macOS — `/Applications/Nawi.app/Contents/Resources/app.asar.unpacked/out/mcp/stdio-bridge.js`
  - Linux — `<install dir>/resources/app.asar.unpacked/out/mcp/stdio-bridge.js`
  - from a clone — `out/mcp/stdio-bridge.js`, after `npm run build`
- **The endpoint file** is `mcp.json` in the data folder
  ([Where your data lives](#where-your-data-lives-and-uninstalling)). Nawi
  writes it at startup with the endpoint's URL (`http://127.0.0.1:<port>/mcp`,
  a new port each start), a bearer token and its process id, with owner-only
  file permissions (mode 0600), and removes it when it quits.
- **The token** is random, generated on every start, and never printed. You do
  not copy it into the client: the bridge reads `mcp.json` itself on each
  request, so a restarted Nawi is picked up without touching the client's
  configuration. A client that speaks HTTP to the URL directly instead has to
  send `Authorization: Bearer <token>` and re-read the file after every restart.
- **`NAWI_MCP_CONFIG=<path to an mcp.json>`** in the bridge's (or CLI's)
  environment points it at another profile, such as one started with
  `nawi serve --user-data-dir <dir>`.

A client entry is then just "run `node` on that file". For clients that take the
common `mcpServers` JSON form it looks like this — **an example**: the file it
goes in and the exact keys depend on your client, and the path on your install:

```json
{
  "mcpServers": {
    "nawi": {
      "command": "node",
      "args": ["/Applications/Nawi.app/Contents/Resources/app.asar.unpacked/out/mcp/stdio-bridge.js"]
    }
  }
}
```

Nawi (or `nawi serve`) must already be running: the bridge never starts the app,
and answers with a JSON-RPC error saying so when it is not. Agent access can be
paused from the app, and a paused Nawi refuses tool calls with
`AGENT_ACCESS_PAUSED`.

## Agent access — MCP and CLI

Nawi exposes 24 tools over a loopback JSON-RPC endpoint: `capture_screen`,
`capture_region`, `capture_element`, `start_recording`, `stop_recording`,
`get_capture`, `get_state_layer` (CLI: `nawi state --capture_id <id>`), `list_captures`, `search_captures`, `annotate`,
`redact`, `export_guide`, `export_flow` (CLI: `nawi export-flow --capture_id <id>`)
`run_flow` (CLI: `nawi run <file> [--headless] [--var name=value] [--screenshots all|failed|off] [--trace] [--a11y] [--devtools] [--junit report.xml] [--target <serial|avd>] [--no-launch]`),
`list_runs` (CLI: `nawi runs [--limit 20] [--status failed]`), `get_run` (CLI: `nawi run-info --run_id <id>`),
`get_heal_proposals` (CLI: `nawi heal <run_id> [--json]`), `apply_heal` (CLI: `nawi heal-apply <run_id> [--step id]`,
or `nawi heal <run_id> --apply`; exit 1 when nothing was written) and
`inspect_apk` (CLI: `nawi mobile-inspect <file.apk>`), `mobile_doctor` (CLI: `nawi mobile-doctor [file.apk]`,
exit 1 when no device can run it), `mobile_open` (CLI: `nawi mobile-open <file.apk|profile.nawi.mobile.yaml>`,
exit 1 when the app is not running), `mobile_study` (CLI: `nawi mobile-study [--target serial|avd]`, exit 1 when
the screen could not be read), `mobile_explore` (CLI: `nawi mobile-explore [--target serial|avd] [--depth n]
[--never-press word]...`, exit 1 when the app could not be explored) and `mobile_record` (CLI: `nawi mobile-record
[--package name] [--output flow.nawi.yaml]`, exit 1 when no flow was recorded). Every tool has a CLI command (a test keeps the
two lists equal); `nawi tools [--json]` prints what the running app offers with each tool's JSON Schema, and
`nawi runs --follow [--interval ms]` streams runs saved from now on as NDJSON (one run per line) until interrupted.
Exit codes: 0 success, 1 the app reported an error, a flow step failed, `mobile-doctor` found no device, `mobile-open` did not get the app running, `mobile-study` could not read the screen, `mobile-explore` could not explore the app or `mobile-record` recorded no flow, 2 usage, 3 Nawi not running.
A refused tool call is JSON-RPC -32000 with a typed code in `error.data.code` (`NOT_FOUND`, `INVALID_ARGUMENTS` with
`data.issues`, `AGENT_ACCESS_PAUSED`, ...); each `tools/list` entry names the codes that tool can return under
`_meta["nawi/errors"]`, and [docs/MCP-ERRORS.md](docs/MCP-ERRORS.md) documents the shape and every code (a contract
test drives every tool through it and keeps the page in step with the code). The MCP server, its dispatch layer, the state
projection and the revision model live in `src/main/mcp/`; `src/mcp/stdio-bridge.ts`
is the stdio front end an MCP client connects to.

Long calls report progress and can be cancelled. An MCP client that sends `_meta.progressToken` with
`tools/call` (and accepts `text/event-stream`, as the Streamable-HTTP transport does) gets one
`notifications/progress` message per settled flow step (`step 3/7 save (click): passed`: ids and actions only,
never values), then the answer. `notifications/cancelled` stops the call it names after the step in progress.
Cancels by id are scoped to the `Mcp-Session-Id` the client got from `initialize`, so one client cannot stop
another's call; a caller without a session (the CLI, a plain HTTP request) cancels by closing its request. The
stdio bridge passes progress through and handles a cancel itself, at once: it drops the request if it is still
queued, or closes the request it sent. Code: `src/main/mcp/progress.ts`, `src/mcp/forward.ts`.

Saved runs are also MCP resources, so a client can read them without a tool call: `resources/list` names the
record and HTML report of the 50 newest runs, `resources/templates/list` gives the patterns
`nawi://runs/{run_id}/run.json`, `report.html`, `junit.xml`, `network.har`, `trace.json`, `console.json`, `a11y.json` and `{+screenshot}` (a step's `screenshot` or
`shots.before`/`shots.after` path from run.json, returned as base64), and `resources/read` returns one file
(up to 8 MiB). A URI that isn't one of those is JSON-RPC -32602, a run or file that doesn't exist -32002; both
carry Nawi's typed code in `error.data.code`, like tool errors. Only files a run writer makes are reachable
(links out of the run's own folder are refused), the token and the agent kill switch apply as for tools (templates
stay listable while paused, like `tools/list`), and each list or read goes to the same call log.
Code: `src/main/mcp/resources.ts`.

Two common jobs are MCP prompts, which a client can offer as ready-made requests (`prompts/list`, `prompts/get`):
`run_and_triage` (argument `file`, an absolute `*.nawi.yaml` path) runs the flow with `run_flow` and, when a step
fails, has the model read the run record and screenshots and call it an app bug, locator bug, flake or environment
problem, with the evidence and a minimal repro. `heal_flow` (argument `run_id`) has it check that a failed step's
locator no longer finds its element and propose the smallest change to the flow as a diff, without writing or running
anything (checking the fix is left to you). A prompt only returns message text: it reads and runs nothing itself, so
it works while agent access is paused, and the tool calls the model makes afterwards are checked as usual. Every
argument is checked before it goes into the text: a run id must be a run id; a file must be an absolute `*.nawi.yaml`
path on one line with no invisible or direction-changing characters, and goes in only as a quoted JSON string that
the text calls a path. A path can still contain words, so only pass paths you trust. An unknown prompt or a bad
argument is JSON-RPC -32602 with `data.code` `NOT_FOUND` or `INVALID_ARGUMENTS`. Code: `src/main/mcp/prompts.ts`.

`nawi` is a command-line front end to the **same** endpoint, with the same
bearer token and the same tools, so every rule the app enforces — the agent kill
switch, redaction gating, path confinement — applies unchanged.

```bash
nawi list
nawi capture --name "Login screen"
nawi capture-region --x 0 --y 0 --width 800 --height 600
nawi search --query invoice --json
```

Commands are a thin naming layer over the tools: `capture`, `capture-region`,
`capture-element`, `record`, `record-stop`, `get`, `list`, `search`, `annotate`,
`redact`, `export`.

Flag values are JSON-coerced, so `--width 800` sends a number while
`--name "Login screen"` sends a string. Exit codes are the scripting contract:
`0` success, `1` the app reported an error, `2` usage error, `3` Nawi is
not running.

It **will not start the app for you** — a shell command silently opening a GUI
is a surprise nobody consented to. That refusal is inherited from the MCP bridge.

The one explicit way to start it from a shell is **`nawi serve`**: it runs the
engine headless, as a local daemon, with no window and no global hotkeys, and the
other commands and MCP clients attach to it as they would to the app. It stays
in the foreground, prints one `nawi serve: ready on <url> (pid <n>, ...)` line
once the endpoint is up (never the token), and Ctrl-C or SIGTERM stops it with
exit 0 and removes its `mcp.json`. `--user-data-dir <dir>` runs it on a separate
profile (point other commands at it with `NAWI_MCP_CONFIG=<dir>/mcp.json`). It
exits 3 if Nawi is already running on that profile or the endpoint cannot start:
one Nawi runs per profile, and opening the app a second time (also while
`nawi serve` runs) shows the running instance's window instead of starting
another. On Windows a stop is a hard kill, so the `mcp.json` stays until the next
start replaces it.
On Linux with no display it uses Chromium's headless backend, so flows run on a
server or in CI without xvfb (`nawi run --headless`); screen capture and
recording still need a desktop session.

```bash
nawi serve --user-data-dir /tmp/nawi-ci &
export NAWI_MCP_CONFIG=/tmp/nawi-ci/mcp.json
until nawi tools >/dev/null 2>&1; do sleep 0.2; done   # exit 3 until the endpoint is up
nawi run login.nawi.yaml --headless --junit report.xml
kill %1   # SIGTERM: clean stop
```

The installers do **not** put `nawi` on your `PATH` — see
[Putting the `nawi` CLI on your PATH](#putting-the-nawi-cli-on-your-path) for the
shipped binary's location on each platform and why the installer leaves PATH
alone.

## What works today

- **Capture** — full screen, a specific window (with a thumbnail picker), or a
  dragged region.
- **Region select** — a *freeze-frame* overlay: every display is captured first,
  then an opaque overlay per display renders that frozen bitmap. There is no
  hide-then-capture race and no transparent-window compositing to fight.
- **Recording** — `getDisplayMedia` + `MediaRecorder`, with the source chosen by
  the app's own picker rather than the OS one. Optional system audio, microphone
  and webcam tracks, each permission-prompted independently and at the moment it
  is actually needed. A floating HUD controls the take.
- **Recording writes MP4 by default.** `MediaRecorder` on this Electron build
  accepts `video/mp4;codecs=avc1.42E01E,mp4a.40.2` and emits a real ISO-BMFF file
  at roughly 40% the size of the equivalent VP9 WebM — no ffmpeg, no WebCodecs, no
  native modules. The WebM fallback chain remains, because MP4 support is version-
  and platform-dependent. See `src/shared/recording.ts`, which probes rather than
  assumes.
- **Annotation editor** — arrow, rectangle, ellipse, text, highlighter,
  blur/pixelate, step numbers, and crop, with undo/redo, zoom, and a colour and
  stroke palette. Fully keyboard-driven. **Stills only** — see Known gaps.
- **Library** — a searchable grid, rename, delete-with-confirm, and reopening any
  capture back into the editor.
- **Export** — PNG/JPEG with annotations flattened, copy-to-clipboard, or save the
  original asset untouched. **Stills only** — see Known gaps.
- **Flow file format** (`*.nawi.yaml`, version 1) — the editable, versionable
  form of a recorded process: a target (browser URL, desktop app, or an
  Android app by its `package`), `vars`, and
  steps (`click`, `fill`, `press`, `select`, `hover`, `scroll`, `navigate`,
  `wait`, `assert`, `screenshot`), each target carrying several ranked locators
  in layers (test id, id, role + accessible name, visible `text`, CSS) plus an
  optional box and reference crop, and each step an optional one-line `intent`
  (what the step is for, so a changed UI can be judged against it). `src/shared/flow` parses and
  validates it (unknown keys, duplicate step ids and unresolved `${vars.*}` are
  errors reported as `file:line:col path: message`), writes it back with the
  author's comments kept, and publishes a JSON Schema at
  [`docs/schemas/flow.v1.schema.json`](docs/schemas/flow.v1.schema.json) for
  editor validation (`# yaml-language-server: $schema=...`). Android flows
  (`target: { kind: android, package: com.example.app }`) find views by `id`
  (resource id), `desc` (content description) or `text`, and can `click`,
  `fill`, `press` Android keys (Back, Home, Enter...), `navigate` to a deep link,
  `wait` and `assert`; anything else is refused at parse time. Secrets are
  referenced as `${secret.name}`, never stored. Example:
  `src/shared/flow/__fixtures__/create-invoice.nawi.yaml`.
- **Recording → flow** (`export_flow` over MCP, `nawi export-flow` on the CLI) —
  turns a capture's harvested input events into flow YAML: clicks, one `fill`
  per field with its final value (`select` for a `<select>`), named keys such as
  Enter (and ArrowUp/ArrowDown in an autocomplete, so Enter picks the same
  suggestion on replay), each with its ranked selectors (including the element's visible
  `text` when it is a short label the replayer finds uniquely; never for form fields,
  editable or secret content) and an `intent` taken from the step's note
  (rewrite it to say what the step is for). Fields marked secret at capture become
  `${secret.<name>}` placeholders (their values were never recorded). Scrolls,
  resizes, modifier and editing keys, the click that only focused a field, and
  what was entered in fields a flow can't fill (file pickers, sliders, color
  pickers) are left out and counted in the reply, with warnings to review. Each step
  that recorded its element's box gets it as `bbox`. It returns the
  YAML; with `output` (an absolute `*.nawi.yaml` path inside your home folder,
  e.g. `nawi export-flow --capture_id <id> --output ~/flows/checkout.nawi.yaml`)
  it also writes the file, and copies each step's reference crop into
  `<name>.crops/` next to it as the step's `target.image` (a fill takes the crop of
  the click that focused its field; secret fields never get one). It never writes
  through a link, refuses an existing file or another export's crops unless
  `overwrite: true` (new files are hard-linked into place, so the folder must be
  on a filesystem with hard links), never leaves a flow pointing at another
  export's crops (an overwrite that fails puts the old crops back), and keeps a
  step whose crop can't be read without `image`, with a warning. Converter: `src/shared/flow/from-recording.ts`; writer:
  `src/main/mcp/flow-export.ts`.
- **Reference crops at record time** (`src/main/harvest`, sidecar schema 1.2) — every
  harvested input event carries its element's box (`bounds`, CSS px of the top
  viewport). When the user presses the primary button on an element, the harvest
  takes a lossless screenshot of the viewport and keeps only that element, one
  image pixel per CSS pixel (the scale the replayer's visual anchor matches at), as
  `input_crops/<n>.png` in the revision; the click's target names it (`image`). No
  crop is kept for anything secret: not of a secret field or an element holding
  one, and not when a secret field, a secret-marked element or a frame whose
  content can't be read overlaps the box. Elements inside frames, smaller than
  8 px or larger than 640 px a side, or partly off screen get none. At most 300
  crops (32 MiB) per recording; the oldest go first. If the page changed under the
  screenshot (a press handler showed something over the box or moved it), the crop
  is dropped. A crop shows the control as pressed (hover/active styles), which the
  replayer's tolerance absorbs for mild styles only. `seal()` passes crops through
  unscanned (listed in its report) and annotating a capture carries them into the
  new revision. `export_flow --output` copies them next to the flow (above).
- **Flow replay engine** (`src/main/replay`) — runs a flow in a Chromium page
  over raw CDP. Each step's locators are tried in order: the first one matching
  exactly one element wins (one matching several is ambiguous and skipped). A
  `text` locator matches the innermost visible element whose rendered text, with
  whitespace folded, is exactly that text. When no locator finds exactly one
  element and the target has a reference crop (`image`, a PNG next to the flow
  file, one image pixel per CSS pixel), the crop is looked for in a screenshot
  of the viewport (scaled by the device pixel ratio) as the last layer, the
  visual anchor: a close, unique match resolves to the control under its centre;
  a crop that matches in two places is ambiguous and fails the step instead of
  guessing. Crops are read only from inside the flow's folder (no symlinks out,
  at most 8 MiB). `assert` steps check the element found the same way, so an
  assertion on a drifted locator still checks the element its crop shows, and
  `visible: false` holds only while the crop is not on screen (seen in two
  places, or unreadable, it never confirms the element is gone). It
  waits for the element to be visible, enabled and not covered, up to the step's
  `timeout_ms` (default 5 s), then acts with real input events (click, hover,
  fill, select by value or label, key chords such as `Control+a`, scroll,
  navigate, wait, screenshot). Date/time inputs are filled by setting their
  value, and a value in the wrong format fails the step. A `wait` with a target
  waits up to its `ms`. `assert` checks visible/enabled, text
  (whitespace-normalised, contains) and the exact URL. JavaScript dialogs are
  dismissed and recorded on the step. `${env.*}` and
  `${secret.*}` are resolved before the first step, and a missing one stops the
  run before anything happens. Each step gets a result: status, timing, which
  locator matched, its layer (`visual` with a match score for the crop) and whether it was a fallback (a more stable
  locator found nothing: the flow is drifting from the app even though the step
  passed), what the earlier ones found, and a reason when it fails.
  Typed values are never put in the result, and secret values are scrubbed from
  messages (also when percent-encoded or whitespace-folded). The first failure stops the run. Only the top document is searched
  (no iframes or shadow roots yet).
- **Running a flow** (`run_flow` over MCP, `nawi run` on the CLI) — replays a
  `*.nawi.yaml` file (absolute path inside your home directory, at most 1 MiB;
  other files are refused before they are read) in a fresh browser with a
  throwaway profile, headed unless `--headless`, or in a new tab of a browser
  already listening for DevTools on this machine (`--cdp-endpoint 9222`; only
  loopback addresses, and the tab is closed afterwards). `--var name=value`
  overrides a declared var. `${env.NAME}` comes from the shell that ran
  `nawi run` and `${secret.name}` from `NAWI_SECRET_<name>`: the CLI sends only
  the names the flow file (or a `--var` value) mentions, and the app never
  passes its own environment to a flow. Missing inputs fail the run before a
  browser starts. It prints one line per step and exits 0 when every step
  passed, 1 otherwise (`--json` for the full report). Pausing agent access,
  pressing Ctrl-C on `nawi run`, or an MCP `notifications/cancelled`, stops a run after the step in progress.
  Code: `src/main/flow-run.ts`, `src/cli/run.ts`.
- **Run records** — every run, passed or failed (also one that stopped before a
  browser started), is saved in the app's data folder as `runs/<run-id>/`:
  `run.json` (format version 1: the flow's name, path and SHA-256, start time,
  duration, status, per step the status, start time, duration, its `intent`, the locator that
  matched (with its layer and a `fallback` flag) and the ones that missed, the error and any dialogs, the page URL
  after the step, the console errors it caused (`console.error`, uncaught
  exceptions, browser errors) and the requests it sent that failed (HTTP 400+
  or no response; cancelled ones are left out), at most 20 of each per step
  with a count of the rest (a run waits up to half a second after its last
  step for the requests that step sent); the same for opening the target, the
  final URL; `fallback_step_ids`, the passed steps found only by a fallback locator
  (also listed at the top of `report.html` and under the step in `nawi run`);
  the app, OS and browser versions and the page's viewport), `junit.xml` (one
  test case per step, for CI test reporters; console errors and failed
  requests go in the failure text, or `<system-err>` for a passing step), `steps/NNN-<step-id>.png` for each
  `screenshot` step, and the page around each step as JPEG: by default the
  page before the first step and after every step (`steps/NNN-<step-id>.before.jpg`
  / `.after.jpg`, listed under the step's `shots`; a step's "before" is the
  previous step's "after" and an identical image is stored once).
  `--screenshots failed` (MCP `screenshots: "failed"`) keeps only the page the
  failing step left, `off` none; `nawi run` prints the failing step's
  screenshot path and JUnit names it in the failure text. The folder is written under a temporary name and renamed,
  so a reader never sees half a run; the newest 200 runs are kept (plus up to 20 `apply_heal` replays, which don't count toward the 200). Secret
  values are scrubbed from the text, and in every screenshot the fields the
  run typed a secret into are drawn as discs (masked just for the capture,
  then restored); a secret the page itself shows elsewhere as text is not
  masked. URLs are also stripped of credentials and
  token-, session- and signature-like parameters. `nawi run` prints up to three
  console errors and failed requests under each step, and `run_flow`'s answer
  carries the first three of each (the record has up to 20). `run_flow` answers with `run_id` and
  `run_dir`; `nawi run` prints `record: <folder>`, and `--junit <file>` copies
  the JUnit XML there (an old report at that path is removed first, so a run
  that cannot start never leaves a stale result for CI). Each run folder also
  has `report.html`: the same result as one self-contained page for a person
  (status, totals, a link to the first failure, per step the locators, error,
  page evidence and the before/after screenshots embedded as data URIs; no
  script, no network, a Content-Security-Policy that allows only inline style
  and data images, all text escaped), so it can be attached to a ticket or CI
  run as is. Browser runs also write `network.har` (roadmap DT1): every request
  the run sent, as HAR 1.2 (opens in a browser's network panel), each entry
  tagged with the step that sent it (`_step_id`, or `_opening` while the target
  was opening) and placed on the run's clock (`_t_ms`, ms since the run started;
  `time` from request to finish on the browser's clock; a request still open
  when the run ended, such as a long poll, is marked `_unfinished`). run.json names it in
  `network_har` and counts each step's `requests`; `report.html` lists them under
  their step (up to 50 per step). No bodies (responses are not read, request
  bodies are left out, keeping their size, with a comment), each redirect hop as
  its own entry, no credential or token-named headers (`Authorization`, `Cookie`,
  `X-Api-Key`, `X-CSRF-Token`, `X-Session-Id`...; the CDP harvest's `network.har`
  drops the same ones), secret values and token-like URL parameters scrubbed as
  elsewhere (also in URLs inside header values), every string through the Tier B
  pattern scan plus the workspace's redaction rules; at most 2,000 requests per run.
  Browser runs also write `console.json` (roadmap DT1c): every console message
  of every level (console API calls with their type, uncaught exceptions,
  browser log entries such as violations and interventions), in time order, each
  with its step (`step_id`, or `opening`), `t_ms` on the run's clock, `level`
  (error, warning, info, debug) and `location` (`url:line:column`); scrubbed like
  the HAR (the Tier B scan runs before a long message is cut), at most 5,000
  messages of 1,000 characters. Each step counts its
  messages by level in `console_counts` (all of them, also past the file's cap)
  and has `dom_mutations`: nodes added and removed, attribute and text changes
  in the main frame's document, counted by a MutationObserver in an isolated
  world the page can't see, from the step's start until the next step began (a
  re-render landing after the step returned but before the next step is still
  the step's; counts go by time, not by cause);
  `navigated: true` when a new page loaded during the step (the counts are then
  that page's, its parsing included). Not counted: iframes, the inside of
  shadow roots, and a `style` change that only toggles `-webkit-text-security`
  (Nawi's own masking of secret fields for its screenshots). `report.html` shows both under each step (up to 50 console
  messages per step).
  Each step also has `storage_changes` (roadmap DT1d): the cookies and the
  `localStorage`/`sessionStorage` keys it added, changed, removed or cleared,
  each as `{ area: cookie|local|session, change, name, where }` (`where` is a
  cookie's domain and path, a storage area's origin). Names only: values are
  never written anywhere (a cookie's value is kept as a hash in memory, only to
  see that it changed), and names pass the same scrub as the rest of the run.
  Storage changes come from the browser's storage events; cookies from reading
  the browser's cookie jar when each step begins, so cookies set by a response,
  by script or by expiry all count, cookies the browser had before the run are
  never reported as added, and only cookies of hosts the run's page loaded are
  listed. Within a step one key's changes collapse (added then removed is
  nothing); at most 20 keys per step (`storage_changes_dropped` counts the
  rest). `report.html` writes them as one line under the step.
  With `--trace` (MCP `trace: true`) a browser run also records a performance
  trace (roadmap DT1b): `trace.json` in the record (named in run.json's
  `trace_json` and the reply), in the browser's own JSON trace format, so it
  loads in the browser's Performance panel, with each step as a measure
  (`Step <n>: <id> (<action>)`) on its Timings track, placed through a clock
  sync marker. Only the run's processes are kept (the browser, the GPU process
  and the renderers of this page and its iframes; never other tabs or the
  browser's own pages), no screenshot category is recorded, every string is
  scrubbed like the HAR (secrets, token-like URL parameters, credential and
  token-named headers, data: payloads), then Tier B plus the workspace rules;
  at most 300,000 events. A browser that won't trace (already tracing
  elsewhere) leaves `trace_error` instead and the run itself is unaffected.
  With `--a11y` (MCP `a11y: true`) a browser run also records the page's
  accessibility tree after each step (roadmap DT1d-2): `a11y.json` in the
  record (named in run.json's `a11y_json` and the reply), one snapshot per step
  run (`{ step_id, t_ms, tree: { role, name, value, states, children }, nodes }`,
  read from the browser's own tree, ignored nodes and unnamed wrappers left out;
  a step that left the tree unchanged says `same_as` the earlier step). Fields
  holding a secret (the ones the run typed a secret into, password and
  one-time-code fields, `data-nawi-secret` subtrees, closed shadow roots
  included) keep only their role (`secret: true`), and a node that contains
  one and is named from its contents (a table cell around a code field), or is
  labelled by one, keeps its role with `name_withheld: true`. Secret fields are
  found without changing the page, after the tree is read: a tree node the DOM
  no longer has, or fields that can't be listed, leave the step with an `error`
  and no tree. Every other string is scrubbed like the HAR; at most 3,000 nodes
  per step and about 6 MB of trees per run.
  With `--devtools` (MCP `devtools: true`) a browser run leaves its page open
  with the browser's own DevTools when it ends (roadmap DT1f), instead of
  re-building their panels: the reply's `devtools_url` (and the CLI's
  `devtools:` line) is the DevTools front end that browser serves on its debug
  port for the page (`http://127.0.0.1:<port>/devtools/inspector.html?ws=...`,
  never the hosted copy `/json/list` names, so nothing loads from the network).
  A launched browser opens headed with DevTools docked in the run's tab from the
  start, so its Network and Console panels hold the whole run (the docked panel
  takes window space, which screenshots and visual-anchor matches see), and it
  stays open until you close it or Nawi quits; at most 3 stay open, keeping a
  fourth closes the oldest. With `--cdp-endpoint` the run leaves its tab open in
  your browser instead of closing it. Not with a headless launch (nothing to
  close it by), and not for Android flows. While it is open, the page holds
  whatever the run typed, secrets included, as any browser tab would.
  `report.html` opens with a step timeline (roadmap DT1e): one row per step on the run's
  clock (an opening row first when anything was recorded while the target opened), the step as a bar, a tick per
  request it sent (failed ones red) and per console error or warning (up to 100 of each per row, failures kept
  first), a text note with the step's start, duration and counts (all of them, also past the HAR and console caps),
  and a link to the step's details; no script, so it works wherever the report is opened. `list_runs` / `get_run` (CLI `nawi runs`, `nawi run-info`) let an
  agent browse the saved records: newest first, filter by status or flow file,
  one record in full by run id. Code: `src/main/run-record.ts`,
  `src/main/run-report.ts`.
- **Healing proposals** (roadmap F6, first part): `get_heal_proposals` /
  `nawi heal <run_id>` read one saved run and, for each step that passed only
  through a fallback locator (the run's `fallback_step_ids`), propose a YAML
  patch that moves the locator that matched to the front and drops the ones
  that found nothing (a locator with a `${...}` placeholder is kept after the
  match: one run's values can't condemn it), with the evidence (matched and
  missed locators, URL, before/after screenshots). The patch is a unified diff
  against the flow file that changes only those locator lines (comments and
  layout stay as written) and is given only while the file is still the one the
  run replayed (same sha256; otherwise `flow_status: changed`). Nothing is
  written: review the diff and apply it from the flow's folder
  (`nawi heal <run_id> | git apply`). A step matched only by its reference
  crop (F6c) gets the found element's own locators: when the crop finds it, the
  run records that element's locators that matched it alone (ranked like a
  recording, no nth-child paths, none holding a secret value, at most 3; run
  record `matched.candidates`), and the proposal puts them in front (`added`,
  layer `visual`) and drops the locators that found nothing; they are proven
  only by a replay, which `apply_heal` runs before it writes. A crop-only match
  without candidates (a run from an older Nawi, or no unique locator) is
  listed as not healed with the reason. A failed step nothing matched (no
  locator, no crop; F6c-2) gets a suggestion when the page offers one: right
  after the failure the run reads the page's accessibility snapshot (visible
  controls with role + accessible name, the rules role locators replay with),
  picks the one control whose name shares the most words with the step's
  `intent` or with the names its own locators looked for (a fill only gets text
  fields, a select only pickers; none when two are equally close, the best is
  not close enough, or the page has more than 2000 named controls; it waits at
  most 1.5 s after the failure and is not counted in the step's duration), and records
  it with its own unique locators (run record `suggested`, also in the JUnit
  failure text). The proposal puts those in front (layer `suggested`,
  `unverified: true`) and keeps the flow's own locators after them: it is a
  guess from names, so review it; `apply_heal` replays the whole flow before it
  writes. Failed steps without a suggestion are listed as not healed. `apply_heal` / `nawi heal-apply <run_id>` (F6, second
  part) writes the proposals (all, or `step_ids` / `--step`) into the flow file,
  but only after replaying the proposed flow (saved as a run record marked
  `heal_of: <run_id>`, so it never reads as a run of an edited file): the file
  is written only when that replay passes, each healed step matches through its
  new first locator, and no other step needs a fallback it did not need before.
  A wrong match (the moved locator finds another element, so a later step
  fails) is rejected with the reason and nothing is written. The write is
  atomic (temp file + rename, mode kept), changes only what the diff shows, and
  happens only while the file still has the sha256 the run replayed (checked
  again after the replay); read-only and non-UTF-8 files are left alone, and
  pausing agent access stops it before the write. Over MCP it needs `confirm: true`, the
  explicit consent to write the user's file. Code: `src/main/heal/`.
- **Model access layer for AI features** (`src/main/llm`): the one interface
  that semantic assertions, healing, triage and exploration will use. Backends:
  Anthropic (official SDK), any OpenAI-compatible `/chat/completions` endpoint
  (hosted or a local server), and an in-process stub for tests. Off by default:
  `settings.ai.provider` is `none` and the model id is always configuration
  (`settings.ai.model`), never built in. `settings.ai.baseUrl` is the
  OpenAI-compatible server's address only (http/https, no credentials or
  query); the Anthropic backend never sends there (a proxy for it is set with
  the SDK's `ANTHROPIC_BASE_URL`, and the log shows it). The environment can
  choose too (`NAWI_LLM_PROVIDER`, `NAWI_LLM_MODEL`, `NAWI_LLM_BASE_URL`); keys come only
  from the environment (`NAWI_LLM_API_KEY`, `OPENAI_API_KEY` for
  OpenAI-compatible, or the Anthropic SDK's own credentials), never from the
  settings file. Every call is redacted first (the run's secrets, the built-in
  key/token/card/email/phone patterns and the workspace redaction rules; images
  are sent as is), answered from a response cache keyed by the redacted input
  when it was asked before (on any backend, so a flow replays with the same
  verdicts against a stub, a local or a hosted model), capped per run (calls,
  tokens including a high estimate of the input, and cost when
  `inputUsdPerMTok`/`outputUsdPerMTok` are set; no automatic retries), and
  logged to `<userData>/ai/outbound.jsonl` before it is sent (exactly what left
  the machine, images as sha256 + size; if the line can't be written, nothing is
  sent). Offline mode (`settings.ai.offline`, or `NAWI_LLM_OFFLINE=1`, which can
  only turn it on) makes no network call; cached answers still count. Anything
  without an answer comes back as "not evaluated" with a reason (`offline`,
  `no_provider`, `no_model`, `budget`, `refused`, `cancelled`, `error`), never
  as a pass; refused, cut-off and empty answers are never cached, and a workspace
  redaction rule that doesn't compile stops the call. No feature calls it yet, and there is no settings UI for it yet.
- **Android app inspection** (`inspect_apk`, CLI `nawi mobile-inspect <file.apk>`,
  `src/main/mobile`): the first step of mobile testing. Reads an `.apk` offline,
  with no Android SDK installed: package, version, min/target SDK, the launcher
  activity, native ABIs, whether it is debuggable, permissions (the runtime ones
  a dialog would ask for are marked), deep links (`scheme://host/path` per
  activity, verified App Links flagged) and exported components, also from
  release builds whose attribute names were stripped. Values the manifest takes
  from the app's resources (`@string/...`) are listed as `unresolved` rather than
  shown as raw ids (resources.arsc isn't read yet). It also names the UI
  framework from the files the package ships (Flutter engine and assets, the
  React Native bundle, a game engine library, Cordova's or Capacitor's runtime;
  otherwise native) and how Nawi will read that app's screen: the accessibility
  tree, Flutter's semantics tree, the WebView's DOM over DevTools (debug builds;
  a release WebView app is read from the accessibility tree), or screenshots
  only for a game engine, with the files that decided it and a note on what
  makes locators reliable (test ids, Semantics labels). The file must be inside
  your home folder (as flow files are). Every refusal says what to do: an `.aab`
  gets the bundletool command that converts it, a damaged download gets "download
  it again". Tested against an APK built by the Android toolchain (`aapt2`,
  `src/main/mobile/fixtures/build-fixture.sh`).
- **Android setup check** (`mobile_doctor`, CLI `nawi mobile-doctor [file.apk]`,
  `src/main/mobile/doctor.ts`): finds the Android SDK (`ANDROID_HOME`,
  `ANDROID_SDK_ROOT`, the default install folder, or adb on `PATH`), adb, the
  emulator, hardware virtualization (KVM on Linux, `emulator -accel-check`
  elsewhere), connected devices (API level and ABIs over adb) and virtual
  devices (read from their config, nothing is booted). Given an APK it matches
  each one against the app's min SDK and native ABIs, recommends a connected
  device first and otherwise the newest matching virtual device, and when
  nothing can run the app gives one fix: install platform-tools or the
  emulator, fix a wrong `ANDROID_HOME`, accept the phone's USB debugging prompt,
  join the `kvm` group or turn on virtualization, reinstall a deleted system
  image, the exact `sdkmanager`/`avdmanager` commands for a matching virtual
  device, or a phone for ARM-only native code on an x86 computer. It changes
  nothing (adb may start its server). It reads the environment Nawi was started
  with (the app or `nawi serve`), so set `ANDROID_HOME` there, not only in the
  shell running the CLI.
- **Install and launch an Android app** (`mobile_open`, CLI
  `nawi mobile-open <file.apk|profile.nawi.mobile.yaml> [--target serial|avd]
  [--headless] [--no-grant] [--learn-onboarding]`, `src/main/mobile/open.ts`): picks the device the
  way `mobile_doctor` does (or the one `--target` names), boots a virtual device
  that is not running (on a free emulator port; it keeps running afterwards),
  installs the app (`adb install -r -t`: replaces an installed copy, keeps its
  data), grants its runtime permissions with `pm grant` so no dialog blocks a
  run, applies device settings, starts the launcher activity (`am start -W`, with its start time) and
  checks the app is still alive. Each failure stops at its step with one fix
  (a different signing key or a newer version installed, no storage, no
  matching ABI, an unsigned APK, the phone refusing USB installs, an emulator
  that exits or never finishes booting, a missing or unexported activity, a
  crash at startup). On success it saves a **mobile profile**
  (`<package>.nawi.mobile.yaml` next to the APK, or `--profile <path>`): the APK
  path and SHA-256, the device, the permissions to grant and the activity to
  start, the app's UI framework and how its screen is read (`screen`), and the
  device settings (`device`; schema: `docs/schemas/mobile-profile.v1.schema.json`).
  Passing the profile instead of the APK repeats that setup, including any
  edits to its permission list, activity or settings; the file is rewritten
  only when the APK changed (its app facts and `screen`) or `--profile` names
  where to save it. Device settings (`src/main/mobile/settings.ts`) on a virtual device
  default to the app's own language `en-US` (per-app locale, Android 13+), light
  theme (Android 10+), font scale 1, animations off and network on (airplane
  mode off, Android 11+; `network: false` runs the app offline, never over a
  wireless adb connection, which airplane mode would cut; the app starts once the
  network is back, or gone, with a warning after 20 s), so every run sees the
  same screen (settings an older Android lacks are left out). A physical phone
  is left as it is unless the profile was saved for that phone and asks for a
  value; settings saved for a virtual device are never applied to a phone. A
  null or missing setting, or a profile saved before these settings existed,
  leaves that setting as it is; a setting the device refuses is a warning, not
  a failure. After launch it reads the screen once (`uiautomator dump`,
  `src/main/mobile/hierarchy.ts`) and names any **first-run blocker** in front
  of the app (`first_screen`, `src/main/mobile/blockers.ts`): Android's
  permission prompt, a cookie/privacy consent screen, an intro screen (Skip, Get
  started, Not now, or Next on a screen without text fields) or a sign-in form,
  each with the element that gets past it as a locator (view id, content
  description or text; none for a sign-in form, which needs a test account) and
  a fix. A screen it can't read is a skipped step, never a failed open.
  **Onboarding taps** (`onboarding` in the profile, `src/main/mobile/onboarding.ts`):
  with `--learn-onboarding` (MCP `learn_onboarding: true`) Nawi also taps past
  the permission prompts, consent and intro screens it names a tap for, reading
  the screen again after each tap, and saves those taps in the profile; opening
  the profile later replays them (while a saved element is on screen it is
  tapped, at most 10 taps; a permission-prompt tap only lands on Android's
  prompt, any other only on the app, and a locator that matches two elements
  is never pressed). Without the flag only saved taps are made, and a sign-in
  form is never tapped past by a tap. `first_screen` then reports what is left.
  **Sign-in with a test account** (`sign_in` in the profile, `src/main/mobile/sign-in.ts`):
  write the form's fields and submit button into the profile, each value a single
  `${secret.name}` or `${env.NAME}` reference (anything else is refused, so no
  account data is stored):
  ```yaml
  sign_in:
    fields:
      - { field: { resource_id: com.example:id/email }, value: "${env.TEST_EMAIL}" }
      - { field: { resource_id: com.example:id/password }, value: "${secret.app_password}" }
    submit: { text: Sign in }
  ```
  When a sign-in form is still in front of the app after the onboarding taps,
  Nawi taps each field, clears it, types its value (`input text`, printable
  ASCII only) and taps submit, then waits up to 20 s for the form to go. The
  CLI takes `${secret.name}` from `NAWI_SECRET_<name>` and `${env.NAME}` from the
  shell (only the names the profile mentions are sent); MCP callers pass
  `secrets`/`env`. The `sign_in` step reports fields typed, submitted and
  signed in, never the values; secret values are scrubbed from the whole
  result. It never types under Android's permission prompt, and hides the
  on-screen keyboard (Back, only while it is shown) before it looks for submit. Values reach the device as adb arguments: use a test account.
- **Study the screen a device shows** (`mobile_study`, CLI `nawi mobile-study
  [--target serial|avd] [--package name] [--secret name]...`, `src/main/mobile/study-live.ts` +
  `src/main/mobile/study.ts`): reads the current screen of a connected device
  (`uiautomator dump`), its density (`wm density`) and a screenshot (`screencap`),
  and returns every element a test or a person can act on with the shortest
  locator that finds only it (view id, content description or text, else its
  position) and a stable screen id (`s-<12 hex>`: the same screen keeps its id
  while its content changes), plus findings with one fix each: unlabeled
  controls, touch targets under 48 dp, a view id shared by unrelated views,
  controls without a view id, locators that rest only on text or position,
  and text drawn with too little contrast on the screenshot (under 4.5:1 is a
  warning, under 3:1 an error: the dump has no text size, so large text is
  not told apart; busy backgrounds and text under a dialog are skipped with a
  note; the PNG is decoded in-house, `src/main/mobile/png.ts` + `contrast.ts`).
  Only the app's own views are judged (the first app window on screen, never
  Android's permission prompt or status bar; or `--package`).
  Nothing is installed, tapped or booted: start the app with `mobile_open`
  first; with several devices connected, `--target` picks one. Each study is
  saved as `study.json` + `screen.png` in Nawi's `studies` folder (newest 100
  kept; a call returns at most 150 elements and 100 findings, study.json has all). Secret values typed into the app (`--secret name` reads
  `NAWI_SECRET_<name>`; MCP `secrets`) are replaced by `${secret.name}` in the
  result, and no screenshot is kept while one is on the screen (the screen is
  read again after the screenshot to check).
- **Explore an app and map its screens** (`mobile_explore`, CLI `nawi mobile-explore
  [--target serial|avd] [--package name] [--depth 3] [--max-screens 30] [--max-taps 200]
  [--time-budget 600] [--never-press word]... [--secret name]...`,
  `src/main/mobile/explore-live.ts` + `src/main/mobile/explore.ts`): from the
  screen the device shows, taps each control that is safe to tap, studies the
  screen it opens (as `mobile_study` does), presses Back and goes on depth first
  until every safe control within the depth was tapped or a budget runs out.
  Never pressed: controls whose label, description or view id say delete,
  remove, pay, buy, send, save, sign out and the like (a few languages, plus
  your `--never-press` words); never touched: text fields, switches,
  checkboxes and controls covered by another; the keyboard is hidden before
  every tap. Rows of one list are tapped until two open the same screen. A tap
  that leaves the app is backed out of; when Back leads somewhere unexpected
  the run stops and says where (it never taps blindly). The result is a screen
  graph: screens (id, depth, the taps that reach it, findings), edges (the tap
  between two screens, or `left_app`), the controls left alone and why, and
  why the run stopped. Saved as `graph.json` + `<screen_id>.png` per screen in
  Nawi's `explorations` folder (newest 50 kept; a call returns at most 50
  screens with 10 findings each, graph.json has every study). Same device
  choice, secret scrubbing and "nothing installed or booted" as `mobile_study`;
  MCP callers get a progress message per screen found, and pausing agent
  access stops the run before its next tap.
- **Record an android flow on the device** (`mobile_record`, CLI `nawi mobile-record
  [--target serial|avd] [--package name] [--no-launch] [--name text] [--max-seconds 120]
  [--idle-seconds 15] [--output flow.nawi.yaml] [--overwrite]`,
  `src/main/mobile/record-live.ts` + `src/main/mobile/record.ts`): restarts the
  app from its launcher (as `nawi run` does before a replay; `--no-launch`
  records from the screen it shows), then reads the device's touches and keys
  live from `adb shell getevent` while you use the app, and the screen
  (uiautomator) once the device is quiet after each one. Taps become click
  steps with the resource id / content description / text locators that find
  that view alone; typing becomes one fill per field with its final text (a
  password field types `${secret.<name>}` at run time, its text is never
  read); a touch resting past the device's touch & hold delay becomes a click
  with `hold_ms` (how long the finger rested); Back, Home and Enter become presses; leaving the app with Home
  or the app switcher (or gesture navigation's swipe up) and coming back to it becomes a `background` step with
  the time away (taps on the launcher or another app on the way are not steps); the screen turning
  becomes a `rotate` step (the recorder looks at the screen's rotation every second while the device is quiet,
  and a touch before the turned screen is read is not recorded; a flow that turns the screen starts with a
  rotate to where the recording started, so it replays alike however the device stands). A screen read takes about 2 s:
  a touch that comes before the read after the previous screen change is not
  recorded, and the warnings say so (as they do for swipes). A tap on an
  answer of Android's permission prompt becomes a `permission` step with that
  answer; other taps in the prompt (its location accuracy choice) are
  warnings. Stops after the idle time without a
  touch, the time limit, a cancel or pause, or an unplugged device; prints the
  flow or writes it to `--output` (checked before recording starts).
- **Drop an APK on the window** (Mobile view, `src/renderer/components/MobileView.tsx`,
  `src/main/mobile/ui-session.ts`): drag an `.apk` anywhere onto Nawi (or use
  **Choose an .apk…**) and it runs the same open as `mobile_open`, listing each
  step (read, find a device, boot, install, grant, device settings, launch, first-run screens, sign in, first screen) as it happens, with
  Cancel, the one fix when a step fails, and Try again. Once the app runs, its
  live screen is shown next to the steps (`adb exec-out screencap`, one frame at
  a time, paused while the view is hidden; only for a device the window opened
  an app on). The profile is saved as with `mobile_open`.
- **Android flow replay engine** (`src/main/mobile/flow-replay.ts`, roadmap M5,
  first part): runs an android flow on a device over adb with the same run
  shape as browser replay. Each step reads the screen and tries its locators in
  order on the app's own windows (first one that finds exactly one view wins;
  an earlier one that found nothing marks the match as a fallback), waits until
  the view is there, enabled, sized and not under another app's window, hides
  the on-screen keyboard before a tap and before Back (so Back always acts on
  the app), empties a field before typing, opens deep
  links in the flow's own app, and keeps typed secrets out of what it reports.
  `scroll` steps (M5d-2) work as in browser flows: a target alone scrolls the
  app's largest list until that view is on screen (toward the end first, back
  toward the start once a swipe changes nothing, failing when both ends were
  reached; 60 s unless the step has `timeout_ms`), a target and a `delta`
  swipes inside that view (a pager, a carousel), and a `delta` alone scrolls
  the app's largest list (else its window). Swipes are slow (1 s) so the list
  stops about where the finger lifts, at most 60% of the area each, and never
  start on another app's window or the on-screen keyboard.
  A `click` with `hold_ms` is a long press (M5d-3): the finger rests on the
  view that long (600 ms to 10 s). The device's own touch & hold delay is read
  first: a hold less than 100 ms past it fails the step before anything is
  pressed, since the app could take it for a tap.
  A `rotate` step (M5d-4, `src/main/mobile/rotation.ts`) turns the screen to
  `orientation: portrait | landscape | reverse-portrait | reverse-landscape`
  (the device's own upright ways, so on a tablet that lies in landscape,
  portrait is a quarter turn): it turns auto-rotate off, locks the rotation
  and waits until the screen shows it. An app that fixes its own orientation
  keeps it, and the step fails at its timeout saying so. The run reads both
  rotation settings before its first change and puts them back when it ends,
  also after a failure or a cancel; a run whose settings could not be put
  back fails, naming the setting.
  A `background` step (M5d-5) sends the app to the background and back:
  Home, a wait until none of its windows is on screen, `ms` away (default
  1 s, at most 10 minutes), then its launcher intent with the flags a home
  screen icon sends, which brings its task back as it was (an app Android
  ended while it was away starts afresh, as for a person), and a wait until
  it shows again. A device pinned to the app (screen pinning, a kiosk app)
  fails the step at its timeout without sending anything else, as does an
  app that goes on in picture-in-picture (not handled yet); an app with no
  single launcher activity is not sent away at all.
  A `permission` step (M5d-6, `src/main/mobile/permission-prompt.ts`)
  answers Android's runtime permission prompt with
  `answer: allow | while_using | once | deny`: it waits until the prompt
  shows, taps the button for that answer, found by its view id so the
  device's language does not matter ("Allow all" counts as allow, and the
  "don't ask again" form of "Don't allow" as deny), then waits until the
  prompt is gone or asks something else (an app asking for several
  permissions shows one prompt after another: one step each). A prompt
  without that answer fails the step, naming the answers it offers, and
  nothing is tapped; so does a step with no prompt on screen, which is what
  a replay meets when an earlier run (or `mobile_open`, which grants every
  runtime permission by default) already settled that permission: Android
  asks only while it is not granted or denied for good, so reset it first
  (`adb shell pm clear <package>`, or `pm revoke <package> <permission>`).
  Only the answer buttons are ever pressed: a location prompt keeps its
  default accuracy. The dump does not say which app a prompt is for, so a
  prompt another app brought up at that moment would be answered too.
  Back while the prompt is up is recorded as `answer: deny` (Back cancels the
  prompt, which denies).
  `run_flow` / `nawi run` use it for android flows (M5b,
  `src/main/mobile/flow-device.ts`): the run goes to the connected device or
  running emulator (`target` / `--target <serial|avd>` when several are
  connected; none is booted), checks the app is installed (else the fix names
  `nawi mobile-open`), force-stops it and starts it from its launcher so every
  run begins on its first screen (`launch: false` / `--no-launch` acts on the
  app as it is), and saves the run record like a browser run, with the device,
  API level and started activity in `run.json`, `report.html` and the reply.
  The record also keeps the device's screen before and after each step
  (`steps/NNN-<id>.before.png` / `.after.png`; `screenshots: failed|off` as
  for browser runs) and each step's device log: the app's warnings and errors
  plus system lines naming its package, such as an ANR (`steps[].logcat`, up
  to 50 lines per step, secrets scrubbed; M5b-2, `src/main/mobile/flow-evidence.ts`).
  A crash or ANR of the app fails the step in which it is seen (M5d-1,
  `src/main/mobile/crash.ts`): the run reads the device's crash log and the
  system's ANR reports from the app's launch on, after every step (after the
  last one, a second later) and while a step waits (every second once the
  app's windows are gone, every 5 s while they stay up, as under an ANR
  dialog); a crash a moment after a tap is usually seen by the next step's
  wait. The step fails with the cause
  (`<package> crashed: <exception>`, `crashed in native code: <signal>`,
  `stopped responding (ANR): <reason>`) instead of a missing view at its
  timeout. The step's `crash` names the kind, process, pid and that one-line
  summary, and the report leads its `logcat` (kept with or without the step
  log; an ANR keeps its header, not the system-wide CPU tables).
  Once a secret has been typed, every screenshot paints over the fields that
  got it, any view showing it, and the on-screen keyboard while it is up (its
  suggestions repeat what was typed); a shot that can't be masked is not taken.
  The recorder's engine is in (M5c, first part, `src/main/mobile/record.ts`):
  it reads the kernel's touch and key events (`getevent`) and the screen before
  each gesture and writes the android flow, a tap as a click on the view under
  the finger (resource id, description and text locators, each kept only when
  it finds that view alone), typing as one `fill` per field read from the
  field's text (a password becomes `${secret.<name>}`, never its value), and
  Back, Home and Enter as presses, a long press as a click with `hold_ms`
  (M5d-3), a turned screen as a `rotate` step (M5d-4), leaving the app and coming back as a `background` step
  (M5d-5), an answer to Android's permission prompt as a `permission` step (M5d-6); taps on another app's window
  and swipes are reported, not recorded. `mobile_record` / `nawi mobile-record`
  (M5c-2) runs it live on a device.

## Keyboard shortcuts

Global (work while the app is unfocused). The defaults differ per platform
(`defaultHotkeys` in `src/shared/settings.ts`): macOS uses `Ctrl+Opt+Cmd`
because `Cmd+Shift+3/4/5` are the system's screenshot chords.

| Action | Windows / Linux | macOS |
|---|---|---|
| Capture region | `Ctrl+Shift+1` | `Ctrl+Opt+Cmd+1` |
| Capture full screen | `Ctrl+Shift+2` | `Ctrl+Opt+Cmd+2` |
| Capture window | `Ctrl+Shift+3` | `Ctrl+Opt+Cmd+3` |
| Start recording | `Ctrl+Shift+4` | `Ctrl+Opt+Cmd+4` |
| Stop recording | `Ctrl+Shift+5` | `Ctrl+Opt+Cmd+S` |
| Show main window | `Ctrl+Shift+0` | `Ctrl+Opt+Cmd+0` |

The capture and show-window chords are held while the app runs; start is held
only while nothing is recording and stop only while something is, so neither
takes a chord away from other apps when it could do nothing (`nawi serve`
registers none). They are the `hotkeys` entries of `settings.json`; an empty
string leaves an action unbound. A settings file from 0.1.1 or earlier that
still has the old defaults (`Ctrl+Shift+S` for stop, `Cmd+Shift+<digit>` on
macOS) is moved to these on first read; a chord you changed is kept.

In the editor: `A R E T H B N C V` select a tool, `1`–`8` pick a colour, `[`/`]`
adjust stroke, `Ctrl+Z`/`Ctrl+Shift+Z` undo/redo, `Ctrl+S` save, `Ctrl+C` copy,
`Ctrl+Shift+E` export, `Ctrl+0/+/−` zoom. On macOS use Cmd in place of Ctrl for
all of these (the editor accepts either modifier).

> A global hotkey is intercepted before the focused window ever sees it, which is
> why no default takes `Ctrl+Shift+S` (Save As) and why Export is `Ctrl+Shift+E`.

## Architecture

Two documents written before implementation, and still the reference:

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — process split, IPC contract,
  capture pipeline, security posture, storage layout, annotation model.
- [`docs/UX-SPEC.md`](docs/UX-SPEC.md) — flows, every required screen state,
  accessibility requirements as checkable values, and the shortcut map.

> ARCHITECTURE.md §2.3 (and its assumption #4) still says MP4 would require
> bundling ffmpeg and that the app therefore records WebM only. That note is
> **superseded, not edited** — see `src/shared/recording.ts` for the probe that
> disproves it.

The shape worth knowing up front:

- **Stills never touch a media stream.** `desktopCapturer.getSources` with
  `thumbnailSize` set to the display's full pixel size *is* the screenshot. All of
  it happens in the main process.
- **DIP vs. physical pixels** is the single most bug-prone part of the app. The
  `screen` module speaks DIP; bitmaps are physical pixels. Every conversion goes
  through `dipRectToPixels` in `src/main/capture.ts` — don't inline that maths
  anywhere else.
- **All recorded audio goes through one Web Audio graph.** `MediaRecorder` encodes
  a single audio track; handing it a stream with both a loopback track and a
  microphone track silently drops one of them, with nothing reporting a problem.
  Mixing to one `MediaStreamAudioDestinationNode` is what makes both audible — and
  it is also why the tracks cannot be separated again after the fact.
- **Assets are served over a custom `capture://` scheme**, not `file://`.
  Cross-origin `fetch()` to a custom scheme is blocked from a `file://` page, so
  the renderer reads assets via `<img>`/`<video>` and anything needing bytes goes
  through IPC instead.

## Security posture

Every `BrowserWindow` runs with `contextIsolation: true`, `sandbox: true`,
`nodeIntegration: false` and `webSecurity: true`. The preload exposes named
methods only — never `ipcRenderer`, and no generic `invoke(channel, …)` escape
hatch. Library ids are validated against a UUID pattern and resolved through the
index rather than being used as path segments. An E2E test asserts that
`require`, `process` and `ipcRenderer` are all unreachable from the renderer.

`docs/SECURITY-REVIEW-M1A.md` records the standing review.

## Testing

```bash
npm run test:unit    # vitest
npm run test:agent   # typecheck + vitest, writes .test-report/ (what CI's verify job runs)
npm run test:e2e     # builds, then drives the real Electron app
npm run test:renderer  # main-window UI in plain Chromium: axe WCAG 2.2 AA + responsive
```

`npm run test:renderer` (`playwright.renderer.config.ts`, `e2e-renderer/`) serves
the renderer with Vite and replaces the preload with a stub `window.api`, so it
needs neither Electron nor a display. It opens every main-window screen
(capture, empty and filled library, mobile) and checks: no new axe WCAG 2.2 AA
violations in light and dark (a ratchet: `KNOWN` in `a11y.spec.ts` lists the
ones that predate the check and may only shrink), and at the window's minimum
(1024x660), default, wide (1920x1080) and minimum-at-200%-zoom sizes no
sideways scroll or clipped element, every rail button on screen and every
control at least 24x24 CSS px. CI's verify job runs it after `test:agent`.

`npm run test:agent` writes `.test-report/summary.md`: every type error with
`file:line:col`, and every failing test with `file:line`, its source line, the
expected/received diff and a command that reruns only that test, plus
`results.json`, `junit.xml`, `failures.json` and `run.log`. Exit 0 means
everything ran and passed, 1 that something failed, 3 that nothing failed but a
test was skipped (for example the browser suites with no Playwright Chromium
installed) or a step was left out. `-- <files>` narrows the Vitest run,
`-- --no-typecheck` skips the typecheck.

The Playwright specs in `e2e/` drive the actual built app (a few tests skip
themselves by platform or when no screen source is available):

| Spec | Covers |
|---|---|
| `app.spec.ts` | Window rendering, the preload security boundary, library empty states, the capture pipeline end to end (desktopCapturer → PNG → disk → index → `capture://` → `<img>`), delete-with-confirm |
| `annotation.spec.ts` | Drawing and persisting shapes, undo/redo, tool and palette bindings |
| `recording.spec.ts` | The record lifecycle and track selection |
| `conformance.spec.ts` | UX-SPEC conformance over required screen states |
| `mcp.spec.ts` | The 24 tools over the loopback endpoint, token and origin checks, the agent kill switch, the stdio bridge |
| `cli.spec.ts` | The `nawi` binary's exit-code contract, including its refusal to launch the app |
| `region-overlay.spec.ts` | Region select in the real overlay window: the highlighted window, the click that anchors, the drag that expands |
| `permission-recovery.spec.ts` | The media-access status the platform reports, and the recovery card for a recording that fails in the recorder window |
| `serve.spec.ts` | `nawi serve`: the published endpoint, other commands attaching, a second serve on the same profile, a clean stop |

Unit tests live beside their subjects (`*.test.ts`) and cover the pure layers —
container selection, the sidecar/library store, redaction gating, HAR harvest,
CDP selectors and the MCP projection/revision model.

## Known gaps

- **Mobile: install, launch, watch, record and replay flows.** An APK dropped on the
  window (or `mobile_open`) is installed and launched on a device or an existing
  virtual device and its screen is shown live and can be studied (`mobile_study`)
  and explored with safe taps into a screen graph (`mobile_explore`: no scrolling,
  long-press or swipes yet, and a run that loses its way stops instead of
  relaunching the app; the graph is not shown in the Mobile view yet), and android flows replay on it
  (`nawi run`: taps, long presses, typing, keys, scrolling to a view or by a delta, turning the screen, sending the app to the background and back, answering Android's permission prompt, deep links, waits, assertions, with the screen around each step and the app's log in the record; a crash or ANR fails the step with its report), and are recorded from the device (`nawi mobile-record`:
  taps, long presses, typing, Back/Home/Enter, the screen turning, leaving the app and coming back, answers to Android's permission prompt; swipes are not recorded as scroll steps yet, there are no deep link
  steps yet, a `permission` step needs the app to ask again on every replay (Nawi does not reset a permission an earlier run granted or denied for good, and `mobile_open` grants every permission by default), and a tap must wait for the screen
  read after the previous screen change, about 2 s, which also goes for a touch right after the screen turned), but there is no inspector or input on that screen yet and the recorder
  is not in the Mobile view yet, Nawi does not create a virtual device for you
  (the doctor prints the commands), first-run screens are tapped past only when
  learned (`--learn-onboarding`) or saved in the profile, and a sign-in form is
  filled in only from a hand-written `sign_in` section (Nawi does not propose
  its locators yet; values from `NAWI_SECRET_*`/env only, no OS keychain). `.aab` bundles and zip64 APKs are refused
  with the fix.
- **Flows can be written, exported and run (CLI/MCP), but not yet edited in
  the UI.** Run records have an HTML report and MCP/CLI listing, but no in-app UI to browse them yet. Secrets come from
  `NAWI_SECRET_*` only (no OS keychain or prompt yet). Healing proposals
  cover locator fallbacks and crop-only matches: failed steps get no candidate
  from `intent` + the accessibility snapshot yet.
  The app's own recordings don't run the CDP state harvest yet
  (`src/main/harvest` is built and tested but not wired into a capture path), so
  `export_flow` only has input events to work with on captures whose sidecar
  carries them (for example DC-4 sidecars written by another tool). Wiring the
  harvest into browser recordings, run records and the flow editor land as
  separate slices. Run records have the network (`network.har`, by step), the
  console at all levels (`console.json`), DOM mutation counts and cookie/storage
  changes per step and, on request, a performance trace (`trace.json`) and the
  accessibility tree after each step (`a11y.json`, main frame only), but not
  yet the rest of DT1's DevTools-grade recording: coverage, IndexedDB/Cache
  Storage changes and an in-app step timeline.
- **Video is playback-only in the editor.** `isVideo` gates off annotate, crop,
  copy and export (`src/renderer/components/EditorView.tsx`), so a
  recording cannot be trimmed, shortened or re-exported without leaving the app.
  Work on a video export pipeline — trim, format/resolution/bitrate control,
  animated GIF, speed change — is **in progress and not yet merged**; see
  [`docs/BACKLOG-video.md`](docs/BACKLOG-video.md) for the queue and
  `docs/DRAFT-video-export-VEX.md` for the requirements.
- Video captures show a placeholder tile in the library rather than a poster frame.
- System-audio capture (`audio: 'loopback'`) is Windows-only. Elsewhere the
  recording continues video-only, and because the track is enabled by default the
  user sees it in an error state ("System audio is not available on this
  platform") on every default macOS/Linux recording.
- The UX-PRM.2 recovery card is raised by any failed capture whose
  permission-status *read* succeeds. If that read itself fails there is no
  platform and no settings path to render, so the failure falls back to a
  transient message with no card. Narrow, but it is the remaining hole.
- The macOS relaunch hint is a platform constant, not a detection: every macOS
  user with a failed capture is told a relaunch may be needed, whether or not
  they are actually in the granted-but-not-relaunched state.
- The renderer→main round trip that carries a recorder-origin failure back to
  the recovery card is not covered by any test for a *duplicated* start; the
  race window is one IPC round trip. Untested, not known-broken.
- The recovery card is titled "Aperture", the project codename. The copy is
  transcribed verbatim from a normative spec block that was never renamed.
- Mic and system audio are mixed down to a single track at record time, so they
  cannot be separated, muted independently or re-balanced afterwards.
- The library is a flat JSON index. That's correct at this scale and keeps the app
  free of native modules; it is not intended to scale to six figures of captures.

## Contributing

Set up as in [Quick start](#quick-start) (Node 26 or later), then run the checks
that apply to your change before opening a pull request:

```bash
npm run typecheck      # tsc over the node and web projects
npm run test:unit      # vitest
npm run test:renderer  # main-window UI in Playwright Chromium: a11y + responsive
npm run test:e2e       # builds, then drives the real Electron app
```

`npm run test:agent` runs the typecheck and the unit suite together and writes
`.test-report/summary.md`; it is what CI's verify job runs. The renderer suite
and the browser-driven unit suites need Playwright's Chromium
(`npx playwright install chromium`). The E2E suite needs a display — on a
headless Linux machine run it as `xvfb-run --auto-servernum npm run test:e2e`,
as CI does. What each suite covers is in [Testing](#testing).

CI (`.github/workflows/ci.yml`) runs **on pull requests, weekly (Mondays 07:00
UTC) and on manual dispatch — not on every push to `main`**. It runs
`test:agent` and `test:renderer` on Ubuntu, then the E2E suite on Ubuntu and
Windows. Nothing runs on macOS, so a change to macOS-specific behaviour is
unverified until someone tries it on a Mac.

## Releasing

For maintainers. `.github/workflows/release.yml` does the building; a release is
a tag.

1. Bump `version` in `package.json` and `package-lock.json`
   (`npm version <version> --no-git-tag-version` edits both) and commit.
2. Tag that commit `v<version>` and push the commit and the tag:
   ```bash
   git tag v<version>
   git push origin main v<version>
   ```
   **The tag must match the version in `package.json`.** The file names come
   from `package.json`, not from the tag, and nothing in the workflow compares
   the two — a mismatched tag gives a release whose files carry another version.
3. The `v*` tag starts the workflow: `verify` (typecheck and unit tests), then
   `build` on `windows-latest`, `macos-latest` and `ubuntu-latest`, then
   `publish`, which creates the GitHub release for the tag **as a draft** with
   every file attached.
4. Review the draft on the
   [releases page](https://github.com/AlexanderVegazo26/nawi/releases) — the
   files should be the ones listed under [Download](#download) — and publish it.
   Until then it is not public and `/releases/latest` does not point at it.

Running the workflow by hand (*Run workflow*) with `publish` off builds the same
files and only uploads them as workflow artifacts (`nawi-windows`, `nawi-macos`,
`nawi-linux`); with `publish` on it creates a draft release named
`manual-<run id>`. The builds are unsigned unless the signing secrets named in
[Installers](#installers) exist in the repository.

## License

MIT — see [LICENSE](LICENSE).
