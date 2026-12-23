---
name: verify
description: Check a Nawi change end to end - drive the real Electron app (on a virtual display if there is none), look at the screens, call the CLI or MCP endpoint, then run the suites. Use after any change to the main process, renderer, preload, CLI or MCP, before saying it is done, and when asked to "verify", "try it" or "does it work?".
---

# Verify a change

Unit tests do not launch the app. Use the change in the real one first.

## 1. Set up

Node 26. `npm ci`, `npm run install-electron` (Electron does not download itself), `npx playwright install chromium`.

## 2. Use the change

Write down in one line what you should see if it works. Always use a throwaway `--user-data-dir`: the default profile
holds the person's real captures.

| Changed | Check |
|---|---|
| A screen | `npm run test:renderer` for layout and accessibility, then look at the screen in light and dark, at the 1024x660 minimum |
| Capture, library, editor or settings | Build, then the matching spec in `e2e/`, which drives the real app |
| Preload or IPC | `e2e/app.spec.ts`: it asserts the exact API the renderer sees. A new method there is a security decision |
| MCP or CLI | `e2e/mcp.spec.ts`, `e2e/cli.spec.ts`, `e2e/serve.spec.ts`; and call without the token, which must be refused |
| Redaction or replay | The suites in `src/main/harvest` and `src/main/replay`. They need Playwright's Chromium and **skip without it** |

```bash
npm run build                                                        # the specs run what is in out/
npx playwright test e2e/app.spec.ts                                  # with a display
xvfb-run --auto-servernum npx playwright test e2e/app.spec.ts        # without one (about 5 s)
```

If the first test fails at launch, `out/` is missing or old: run the build again.

## 3. Run the suites

```bash
npm run test:agent       # exit 3 means "nothing failed, but something was skipped": read .test-report/summary.md
npm run test:renderer
npm run test:e2e         # builds, then all specs
```

Linux only proves Linux. Permissions, installers and shortcuts on macOS and Windows need CI's matrix or a real machine.

## Report

Say what you saw work and how, what failed and whether it already failed on the default branch, and what you
could not verify and why. A skipped check is not a pass. If a step here was missing or wrong, fix this skill in
the same change.
