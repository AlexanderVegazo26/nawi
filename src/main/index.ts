import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  net,
  protocol,
  screen,
  session,
  shell,
  type NativeImage
} from 'electron'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { CAPTURE_SCHEME, IPC } from '@shared/ipc'
import { formatOf, mediaKindOf } from '@shared/types'
import type {
  AgentAccessState,
  AnnotationDoc,
  ExportRequest,
  IpcResult,
  LibraryItem,
  Rect
} from '@shared/types'
import * as library from './library'
import * as permissions from './permissions'
import * as disk from './disk'
import * as capture from './capture'
import * as settings from './settings'
import * as recording from './recording/orchestrator'
import { answerDisplayMedia, listSourcesFor } from './recording/display-media'
import { startMcpServer, type McpServerHandle } from './mcp/server'
import { openMobileFile } from './mcp/tools'
import { MobileUiSession } from './mobile/ui-session'
import { findAdb } from './mobile/doctor'
import { captureScreen } from './mobile/screen'
import { SERVE_EXIT_NO_ENDPOINT, isServeMode, serveReadyLine } from './headless'
import { CloseGuard } from './close-guard'
import { fileResponse } from './range'
import { isAppPage } from './navigation'
import { keptBrowsers } from './cdp/devtools'
import { hotkeyBindings, hotkeysDiffer, type HotkeyAction, type Settings } from '@shared/settings'

const isDev = !app.isPackaged

/** `nawi serve`: no window, no hotkeys, only the agent endpoint; see headless.ts. */
const serveMode = isServeMode(process.argv)

/**
 * One Nawi per profile: the library, settings and mcp.json would otherwise have two writers, and the
 * instance that quits first would delete the endpoint file the other one still serves. A second
 * launch of the app shows the running one's window instead (also when that one is `nawi serve`);
 * a second `nawi serve` exits with the CLI's environment code.
 */
if (!app.requestSingleInstanceLock()) {
  if (serveMode) {
    console.error(
      `nawi serve: Nawi is already running on this profile (${app.getPath('userData')}); the CLI and MCP clients can use it as it is.`
    )
  }
  app.exit(serveMode ? SERVE_EXIT_NO_ENDPOINT : 0)
} else {
  app.on('second-instance', (_event, argv) => {
    // The `nawi serve` that lost the lock reports it itself; it asked for no window.
    if (isServeMode(argv) || !app.isReady()) return
    if (!mainWindow) {
      createMainWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
}

let mainWindow: BrowserWindow | null = null
/** The main window's unsaved-annotations guard; one per window. */
let closeGuard: CloseGuard | null = null

/** State for an in-flight region selection. */
interface RegionSession {
  windows: BrowserWindow[]
  frames: Map<number, NativeImage>
  /** webContents.id -> displayId, so an overlay's identity comes from main, not its payload. */
  displayByWc: Map<number, number>
  /** Takes ownership of settling. Returns false if someone else already has it. */
  claim: () => boolean
  finish: (item: LibraryItem | null) => void
}
let regionSession: RegionSession | null = null

/** Backstop so a wedged overlay can never strand the user with no visible window. */
const REGION_TIMEOUT_MS = 120_000

/** The source the renderer is about to record; consumed by the display-media handler. */
let pendingRecordingSourceId: string | null = null
/**
 * Whether that pending request asked for audio. Kept alongside the source id and
 * cleared with it — a stale `true` would silently add a loopback track to the next
 * recording the user asked to be silent.
 */
let pendingRecordingAudio = false

/**
 * The loopback MCP endpoint, or null when it could not start.
 *
 * Null is a real, reportable state rather than an error: a port problem must not
 * stop Nawi from launching, so the app runs with the agent interface down
 * and says so instead of failing to open a window.
 */
let mcpServer: McpServerHandle | null = null

/** The endpoint's startup; shutdown waits for it, so a quit during startup still removes the mcp.json it writes. */
let mcpStartup: Promise<McpServerHandle | null> = Promise.resolve(null)

/* ------------------------------------------------------------------ *
 * Protocol — file:// is unusable under webSecurity against a dev-server
 * renderer origin, so assets and freeze frames are served over capture://
 * ------------------------------------------------------------------ */

protocol.registerSchemesAsPrivileged([
  {
    scheme: CAPTURE_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false }
  }
])

function registerProtocol(): void {
  protocol.handle(CAPTURE_SCHEME, async (request) => {
    const url = new URL(request.url)
    // capture://asset/<uuid>  |  capture://freeze/<displayId>
    const kind = url.hostname
    const key = url.pathname.replace(/^\/+/, '')

    try {
      if (kind === 'asset') {
        const item = await library.getItem(key)
        if (!item) return new Response('Not found', { status: 404 })
        // Streamed, which matters for multi-hundred-MB recordings, and range-aware:
        // a <video> seeks with `Range`, and answering every seek with the whole
        // file from byte 0 stalled or restarted playback of long recordings.
        if (mediaKindOf(item.kind) === null) return net.fetch(pathToFileURL(item.filePath).toString())
        return await fileResponse(item.filePath, formatOf(item).mime, request.headers.get('range'))
      }

      if (kind === 'freeze') {
        const img = regionSession?.frames.get(Number(key))
        if (!img) return new Response('Not found', { status: 404 })
        return new Response(new Uint8Array(img.toPNG()), {
          headers: { 'content-type': 'image/png' }
        })
      }
    } catch (err) {
      console.error('[protocol]', err)
      return new Response('Error', { status: 500 })
    }
    return new Response('Not found', { status: 404 })
  })
}

/* ------------------------------------------------------------------ *
 * IPC plumbing
 * ------------------------------------------------------------------ */

/** Wraps a handler so a thrown error becomes a typed failure instead of an unhandled rejection. */
function handle<T>(channel: string, fn: (...args: never[]) => Promise<T> | T): void {
  ipcMain.handle(channel, async (_event, ...args): Promise<IpcResult<T>> => {
    try {
      return { ok: true, value: await fn(...(args as never[])) }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      console.error(`[ipc:${channel}]`, error)
      return { ok: false, error }
    }
  })
}

/**
 * As `handle`, but the handler also sees the sender.
 *
 * Needed for the recording data plane: `record:chunk` and friends open file
 * handles and append bytes, so they are answered only for the hidden recorder
 * window. Identity has to come from the event, never from a payload field the
 * caller controls.
 */
function handleWithSender<T>(
  channel: string,
  fn: (sender: Electron.WebContents, ...args: never[]) => Promise<T> | T
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
    try {
      return { ok: true, value: await fn(event.sender, ...(args as never[])) }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      console.error(`[ipc:${channel}]`, error)
      return { ok: false, error }
    }
  })
}

const webPreferences = {
  preload: join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false
} as const

function loadPage(
  win: BrowserWindow,
  page: 'index' | 'overlay' | 'recorder' | 'hud',
  query = ''
): void {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (isDev && devServer) void win.loadURL(`${devServer}/${page}.html${query}`)
  else void win.loadFile(join(__dirname, `../renderer/${page}.html`), { search: query.replace(/^\?/, '') })
}

/**
 * Surfaces renderer-side failures in the terminal. Without this a broken preload
 * or a CSP violation shows up only as a silent blank window.
 */
function attachDiagnostics(win: BrowserWindow, label: string): void {
  if (app.isPackaged) return
  const wc = win.webContents
  wc.on('did-finish-load', () => console.log(`[${label}] loaded ${wc.getURL()}`))
  wc.on('did-fail-load', (_e, code, desc, url) =>
    console.error(`[${label}] FAILED ${code} ${desc} ${url}`)
  )
  wc.on('preload-error', (_e, file, err) => console.error(`[${label}] PRELOAD ${file}`, err))
  wc.on('render-process-gone', (_e, details) =>
    console.error(`[${label}] RENDERER GONE`, details.reason)
  )
  wc.on('console-message', (details) => {
    if (details.level === 'error' || details.level === 'warning') {
      console.error(`[${label}:console:${details.level}] ${details.message}`)
    }
  })
}

function hardenWindow(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    // Only the app's own pages: any other document would inherit the preload API.
    const devServer = isDev ? process.env['ELECTRON_RENDERER_URL'] : undefined
    if (!isAppPage(url, join(__dirname, '../renderer'), devServer)) {
      event.preventDefault()
      if (url.startsWith('https:')) void shell.openExternal(url)
    }
  })
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 660,
    show: false,
    backgroundColor: '#0a0c10',
    autoHideMenuBar: true,
    webPreferences
  })

  const win = mainWindow
  const guard = new CloseGuard()
  closeGuard = guard
  mainWindow.on('ready-to-show', () => mainWindow?.show())
  // The window's own close (X, Alt+F4, a quit) asks first while the editor has
  // unsaved annotations, as the editor's in-app close does.
  mainWindow.on('close', (event) => guard.onClose(event, win))
  // A reloaded or crashed renderer has no editor and no unsaved work to protect,
  // and must not be able to hold the window open.
  mainWindow.webContents.on('did-start-loading', () => guard.setUnsaved(false))
  mainWindow.webContents.on('render-process-gone', () => guard.setUnsaved(false))
  mainWindow.on('closed', () => {
    mainWindow = null
    if (closeGuard === guard) closeGuard = null
    // The hidden recorder window is still a window, so `window-all-closed`
    // would never fire and the app would linger with no visible UI. A live
    // recording keeps its windows; see `shutdownWindows`.
    recording.shutdownWindows()
  })
  hardenWindow(mainWindow)
  attachDiagnostics(mainWindow, 'main-window')
  loadPage(mainWindow, 'index')
}

/* ------------------------------------------------------------------ *
 * Region select — freeze-frame overlays
 * ------------------------------------------------------------------ */

function closeRegionSession(): void {
  if (!regionSession) return
  const { windows } = regionSession
  regionSession = null
  for (const w of windows) if (!w.isDestroyed()) w.destroy()
}

/**
 * Captures every display first, then shows an opaque overlay per display
 * rendering that frozen bitmap. Because the overlay shows a screenshot rather
 * than live content, it needs no transparency and there is no hide-then-capture
 * race to lose.
 */
async function beginRegion(): Promise<LibraryItem | null> {
  if (regionSession) return null

  const wasVisible = mainWindow?.isVisible() ?? false
  if (wasVisible) mainWindow?.hide()
  // Let the compositor actually retire the window before we grab the screen.
  await new Promise((r) => setTimeout(r, 180))

  let frames: Map<number, NativeImage>
  try {
    frames = await capture.captureAllDisplays()
  } catch (err) {
    if (wasVisible) mainWindow?.show()
    throw err
  }

  return new Promise<LibraryItem | null>((resolve) => {
    let owner = false
    let done = false
    let timer: NodeJS.Timeout

    /**
     * Two-phase settle. `claim` hands exclusive ownership to the first caller, so
     * an Escape landing while `commitRegion` is mid-save can't cancel a capture
     * that has already been written to disk.
     */
    const claim = (): boolean => {
      if (owner || done) return false
      owner = true
      return true
    }
    const finish = (item: LibraryItem | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      closeRegionSession()
      if (wasVisible) {
        mainWindow?.show()
        mainWindow?.focus()
      }
      resolve(item)
    }

    timer = setTimeout(() => {
      if (claim()) {
        console.warn('[beginRegion] timed out waiting for a selection')
        finish(null)
      }
    }, REGION_TIMEOUT_MS)

    const displayByWc = new Map<number, number>()
    const windows: BrowserWindow[] = []
    // The overlay on the display under the pointer takes focus; the others are shown without stealing it.
    const underPointer = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id
    for (const d of screen.getAllDisplays()) {
      const win = new BrowserWindow({
        x: d.bounds.x,
        y: d.bounds.y,
        width: d.bounds.width,
        height: d.bounds.height,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        hasShadow: false,
        fullscreenable: false,
        backgroundColor: '#000000',
        show: false,
        // macOS: the first click on a window that is not focused is otherwise swallowed to focus it. With one
        // overlay per display that made the user click a screen before the selection would start.
        acceptFirstMouse: true,
        webPreferences
      })
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.once('ready-to-show', () => {
        if (d.id === underPointer) {
          win.show()
          win.focus()
        } else {
          win.showInactive()
        }
      })
      hardenWindow(win)
      attachDiagnostics(win, `overlay:${d.id}`)

      // An overlay that never loads is never "closed", so without these the
      // promise would hang forever with the main window hidden — leaving the
      // user no visible window and no way back short of Task Manager.
      win.webContents.on('did-fail-load', (_e, _code, desc) => {
        console.error(`[overlay:${d.id}] failed to load: ${desc}`)
        if (claim()) finish(null)
      })
      win.webContents.on('render-process-gone', () => {
        if (claim()) finish(null)
      })

      displayByWc.set(win.webContents.id, d.id)
      loadPage(win, 'overlay', `?display=${d.id}`)
      windows.push(win)
    }

    regionSession = { windows, frames, displayByWc, claim, finish }
    // If every overlay somehow goes away, treat it as a cancel rather than hanging.
    for (const w of windows) w.on('closed', () => {
      if (regionSession && regionSession.windows.every((x) => x.isDestroyed())) {
        if (claim()) finish(null)
      }
    })
  })
}

/**
 * `senderWcId` is the authority on which display committed — the payload's
 * displayId is only cross-checked, never trusted, so a message from anything
 * other than a registered overlay is ignored.
 */
async function commitRegion(senderWcId: number, claimedDisplayId: number, rect: Rect): Promise<void> {
  const sessionRef = regionSession
  if (!sessionRef) return

  const displayId = sessionRef.displayByWc.get(senderWcId)
  if (displayId === undefined) {
    console.warn('[commitRegion] ignoring message from an unregistered sender')
    return
  }
  if (displayId !== claimedDisplayId) {
    console.warn('[commitRegion] payload displayId did not match the sender; ignoring')
    return
  }

  // Take ownership *before* the await, so a concurrent Escape can't cancel a
  // capture that is already being written to disk.
  if (!sessionRef.claim()) return

  try {
    const frame = sessionRef.frames.get(displayId)
    if (!frame) throw new Error('Freeze frame missing for that display')
    const display = capture.displayById(displayId)
    const size = frame.getSize()
    const pixels = capture.dipRectToPixels(rect, display, size)
    if (pixels.width < 1 || pixels.height < 1) {
      sessionRef.finish(null)
      return
    }
    const cropped = frame.crop(pixels)
    const item = await library.save({
      kind: 'image',
      captureKind: 'region',
      bytes: Buffer.from(cropped.toPNG()),
      width: pixels.width,
      height: pixels.height
    })
    sessionRef.finish(item)
  } catch (err) {
    console.error('[commitRegion]', err)
    sessionRef.finish(null)
  }
}

/* ------------------------------------------------------------------ *
 * Handlers
 * ------------------------------------------------------------------ */

/** Shows the save dialog for an item, returning the chosen path or null on cancel. */
async function askSavePath(
  itemId: string,
  format: 'png' | 'jpg' | 'webm' | 'mp4'
): Promise<string | null> {
  const item = await library.getItem(itemId)
  // Strip characters Windows rejects in filenames.
  const base = (item?.name ?? 'export').replace(/[\\/:*?"<>|]/g, '-')
  const filters =
    format === 'mp4'
      ? [{ name: 'MP4 Video', extensions: ['mp4'] }]
      : format === 'webm'
        ? [{ name: 'WebM Video', extensions: ['webm'] }]
        : format === 'jpg'
          ? [{ name: 'JPEG Image', extensions: ['jpg', 'jpeg'] }]
          : [{ name: 'PNG Image', extensions: ['png'] }]

  const opts = { defaultPath: `${base}.${format}`, filters }
  const result = mainWindow
    ? await dialog.showSaveDialog(mainWindow, opts)
    : await dialog.showSaveDialog(opts)
  return result.canceled || !result.filePath ? null : result.filePath
}

function registerIpc(): void {
  handle(IPC.listSources, (kinds: Array<'screen' | 'window'>) => capture.listSources(kinds))
  handle(IPC.listDisplays, () => capture.listDisplays())

  handle(IPC.captureFullscreen, async (displayId?: number) => {
    const display = displayId != null ? capture.displayById(displayId) : screen.getPrimaryDisplay()
    const wasVisible = mainWindow?.isVisible() ?? false
    if (wasVisible) mainWindow?.hide()
    await new Promise((r) => setTimeout(r, 180))
    try {
      const img = await capture.captureDisplay(display)
      const size = img.getSize()
      return await library.save({
        kind: 'image',
        captureKind: 'fullscreen',
        bytes: Buffer.from(img.toPNG()),
        width: size.width,
        height: size.height
      })
    } finally {
      if (wasVisible) {
        mainWindow?.show()
        mainWindow?.focus()
      }
    }
  })

  handle(IPC.captureWindow, async (sourceId: string) => {
    const img = await capture.captureWindowSource(sourceId)
    const size = img.getSize()
    return library.save({
      kind: 'image',
      captureKind: 'window',
      bytes: Buffer.from(img.toPNG()),
      width: size.width,
      height: size.height
    })
  })

  handle(IPC.beginRegion, () => beginRegion())

  // IPC.overlayInit is registered separately — it resolves per-window from the sender.

  ipcMain.on(IPC.commitRegion, (e, displayId: number, rect: Rect) => {
    void commitRegion(e.sender.id, displayId, rect)
  })
  // The close guard listens to the main window only: an overlay or the HUD shares
  // the preload but has no say over whether the main window may close.
  ipcMain.on(IPC.editorUnsaved, (e, unsaved: unknown) => {
    if (mainWindow && e.sender === mainWindow.webContents) closeGuard?.setUnsaved(unsaved === true)
  })
  ipcMain.on(IPC.confirmClose, (e) => {
    if (!mainWindow || e.sender !== mainWindow.webContents || !closeGuard) return
    if (closeGuard.confirm(mainWindow).quit) app.quit()
  })
  ipcMain.on(IPC.cancelRegion, (e) => {
    const s = regionSession
    // Only a registered overlay may cancel, and only if nothing else has
    // already taken ownership of settling this session.
    if (!s || !s.displayByWc.has(e.sender.id)) return
    if (s.claim()) s.finish(null)
  })

  /**
   * Recording lives in `./recording/orchestrator`, which owns the hidden
   * recorder window, the HUD, the tray indicator and the crash-recovery path.
   * It is handed only what it needs from here, so neither module imports the
   * other.
   */
  recording.install(
    {
      createWindow: (options, label) => {
        const win = new BrowserWindow({
          ...options,
          webPreferences: { ...webPreferences, ...(options.webPreferences ?? {}) }
        })
        hardenWindow(win)
        attachDiagnostics(win, label)
        if (label === 'recorder') {
          win.webContents.on('render-process-gone', (_e, details) =>
            recording.onRecorderGone(details.reason)
          )
        }
        return win
      },
      loadPage,
      armDisplayMedia: (sourceId, withAudio) => {
        pendingRecordingSourceId = sourceId
        pendingRecordingAudio = withAudio
      },
      mainWindow: () => mainWindow
    },
    handle,
    handleWithSender
  )

  // The mic switcher (UX-REC.5) needs device labels, which only a renderer can
  // enumerate — and only after permission. The recorder window is the one with
  // permission, so main asks it rather than the main window.
  handle(IPC.listAudioInputs, () => recording.listAudioInputs())

  handle(IPC.listLibrary, () => library.listItems())
  /**
   * PRD-002 P5 — this hides the item and schedules removal 30 s later; it does
   * not unlink anything yet. `null` means there was nothing to delete, which
   * the renderer renders as "no undo offered" rather than as an error.
   */
  handle(IPC.deleteLibraryItem, (id: string) => library.deleteItem(id))
  handle(IPC.restoreLibraryItem, (id: string) => library.restoreItem(id))
  handle(IPC.renameLibraryItem, (id: string, name: string) => library.renameItem(id, name))
  handle(IPC.saveAnnotations, (id: string, doc: AnnotationDoc) => library.saveAnnotations(id, doc))

  handle(IPC.readItemBytes, async (id: string) => {
    const { bytes, mime } = await library.readItemBytes(id)
    return { data: new Uint8Array(bytes), mime }
  })

  handle(IPC.exportAs, async (req: ExportRequest) => {
    // The format decides the dialog's filters and the default extension, so a
    // value outside the closed set is a refusal rather than a coercion.
    if (!['png', 'jpg', 'webm', 'mp4'].includes(req.format)) {
      throw new Error(`unsupported export format: ${String(req.format)}`)
    }
    const target = await askSavePath(req.itemId, req.format)
    if (!target) return null
    await fs.writeFile(target, Buffer.from(req.data))
    return target
  })

  /**
   * Exports the stored asset unchanged. Main copies the file itself, so a
   * multi-hundred-megabyte recording never has to cross the IPC boundary —
   * and the renderer can't fetch() a custom scheme cross-origin anyway.
   */
  handle(IPC.exportOriginal, async (itemId: string) => {
    const item = await library.getItem(itemId)
    if (!item) throw new Error('That capture no longer exists')
    // From the item's real container, not from its kind: an MP4 recording
    // offered as `.webm` produces a file the OS cannot open.
    const format = formatOf(item).ext
    const target = await askSavePath(itemId, format)
    if (!target) return null
    await fs.copyFile(item.filePath, target)
    return target
  })

  handle(IPC.copyImageToClipboard, async (data: Uint8Array) => {
    // Validate by decoding first, so a malformed buffer fails loudly here rather
    // than silently landing an empty image on the user's clipboard.
    const img = nativeImage.createFromBuffer(Buffer.from(data))
    if (img.isEmpty()) throw new Error('Could not decode image for clipboard')
    // Electron 44 replaced clipboard.writeImage with the W3C-style async API.
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' }) })
    ])
    return null
  })

  handle(IPC.revealInFolder, async (id: string) => {
    const item = await library.getItem(id)
    if (!item) throw new Error('That capture no longer exists')
    shell.showItemInFolder(item.filePath)
    return null
  })

  /* --- UX-AGT.3 kill switch --------------------------------------- *
   * Backed by the settings layer, so the choice survives a restart. The MCP
   * dispatcher reads the same value per call, which is what makes a pause take
   * effect on the agent's very next call rather than the next session.
   * ---------------------------------------------------------------- */
  handle(IPC.getAgentAccess, () => agentAccessState())
  handle(IPC.setAgentAccess, async (paused: unknown) => {
    // The renderer's payload is untrusted like any other: only a real boolean
    // moves the switch, and anything else is a refusal rather than a coercion
    // that could accidentally *resume* agent access.
    if (typeof paused !== 'boolean') throw new Error('agent access state must be a boolean')
    await settings.updateSettings({ agentAccessPaused: paused })
    return agentAccessState()
  })

  /* --- permissions & recovery (UX-PRM.1-3) --- */
  handle(IPC.getScreenPermission, () => permissions.screenPermission())
  handle(IPC.openScreenSettings, async () => {
    await permissions.openScreenSettings()
    return null
  })
  handle(IPC.relaunchApp, () => {
    permissions.relaunchApp()
    return null
  })

  /* --- disk pressure (UX-STA.5) --- */
  handle(IPC.getDiskPressure, (estimateMinutes?: unknown) => {
    // Arrives from the renderer, so it is clamped rather than trusted: a NaN or
    // a huge value would produce an "estimated size" that is nonsense in the
    // one place the number is the whole point of the warning.
    const m =
      typeof estimateMinutes === 'number' && Number.isFinite(estimateMinutes)
        ? Math.min(240, Math.max(1, Math.round(estimateMinutes)))
        : 5
    return disk.diskPressure(m)
  })

  /* --- roadmap M1d: drop an .apk, see it running ------------------ *
   * The same open as the MCP tool mobile_open, minus the agent kill switch
   * (a drop is the user's own action). Only the main window may start one,
   * and screen frames come only from devices this window opened an app on.
   * ---------------------------------------------------------------- */
  const mobile = new MobileUiSession({
    open: (file, opts) => openMobileFile({ file, grant: true, headless: false, save_profile: true }, opts),
    findAdb: () => findAdb(),
    capture: (adb, serial) => captureScreen(adb, serial),
    emit: (progress) => mainWindow?.webContents.send(IPC.mobileProgress, progress)
  })
  const fromMainWindow = (sender: Electron.WebContents): void => {
    if (!mainWindow || sender !== mainWindow.webContents) throw new Error('only the main window can open apps')
  }
  handleWithSender(IPC.openApk, (sender, file: unknown) => {
    fromMainWindow(sender)
    return mobile.open(file)
  })
  handleWithSender(IPC.cancelMobileOpen, (sender) => {
    fromMainWindow(sender)
    return mobile.cancel()
  })
  handleWithSender(IPC.getMobileScreen, (sender, serial: unknown) => {
    fromMainWindow(sender)
    return mobile.screen(serial)
  })

  handle(IPC.getSettings, () => settings.getSettings())
  // The patch is untrusted; `updateSettings` validates and merges it in main.
  handle(IPC.updateSettings, (patch: unknown) => settings.updateSettings(patch))
}

/** The kill-switch state the renderer renders. */
async function agentAccessState(): Promise<AgentAccessState> {
  const current = await settings.getSettings()
  return {
    paused: current.agentAccessPaused,
    endpoint: mcpServer ? { port: mcpServer.info.port, url: mcpServer.info.url } : null
  }
}

/**
 * Broadcasts to every window rather than just the main one: overlays share the
 * same preload, and a theme change that never reaches them is exactly the kind of
 * bug that only shows up on a second monitor.
 */
function broadcastSettings(next: Settings): void {
  const agent: AgentAccessState = {
    paused: next.agentAccessPaused,
    endpoint: mcpServer ? { port: mcpServer.info.port, url: mcpServer.info.url } : null
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send(IPC.settingsChanged, next)
    // Sent alongside rather than derived in the renderer, so a pause toggled from
    // anywhere reaches every window without each one re-deriving it.
    win.webContents.send(IPC.agentAccessChanged, agent)
  }
}

/**
 * A global hotkey fired. Stop is handled here, by the recording orchestrator:
 * it must work with the main window closed or the editor open, and must not
 * pull the main window over what is being recorded. Everything else needs the
 * main window's UI.
 */
function onHotkey(action: HotkeyAction): void {
  if (action === 'record-stop') {
    recording.stopActiveRecording()
    return
  }
  mainWindow?.show()
  mainWindow?.focus()
  mainWindow?.webContents.send(IPC.shortcut, action)
}

/** action -> accelerator Nawi currently holds, so a resync touches only what changed. */
const heldShortcuts = new Map<HotkeyAction, string>()

/**
 * Brings the registered accelerators in line with settings and recording state
 * (`hotkeyBindings`): stop is held only while a recording is active, start only
 * while none is. Diffed against what is held, so a recording starting or a theme
 * change never blinks the other chords off.
 *
 * Still best-effort — another app may already own a chord — and the strings come
 * from a user-editable file, so a malformed accelerator (which
 * `globalShortcut.register` throws on, rather than returning false) must not abort
 * the loop and silently cost the user their remaining hotkeys.
 */
async function registerShortcuts(): Promise<void> {
  // A background daemon must not take chords away from the user's desktop.
  if (serveMode) return
  const current = await settings.getSettings()
  const wanted = new Map(
    hotkeyBindings(current.hotkeys, recording.isActive()).map((b) => [b.action, b.accelerator])
  )

  for (const [action, accel] of heldShortcuts) {
    if (wanted.get(action) === accel) continue
    globalShortcut.unregister(accel)
    heldShortcuts.delete(action)
  }

  for (const [action, accel] of wanted) {
    if (heldShortcuts.has(action)) continue
    try {
      const ok = globalShortcut.register(accel, () => onHotkey(action))
      if (ok) heldShortcuts.set(action, accel)
      else console.warn(`[shortcut] could not register ${accel} for ${action}`)
    } catch (err) {
      console.warn(`[shortcut] could not register ${accel} for ${action}:`, err)
    }
  }
}

/**
 * One listing of the given kinds, ids only: thumbnails are never requested
 * (the handler matches ids, and rendering a 150x150 thumbnail per source is
 * wasted work on every start). Which kinds, and when an empty answer is
 * retried, is decided in `listSourcesFor` (display-media.ts).
 */
function listSources(kinds: Array<'screen' | 'window'>): Promise<Electron.DesktopCapturerSource[]> {
  return desktopCapturer.getSources({ types: kinds, thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false })
}

app.whenReady().then(() => {
  registerProtocol()

  // Our own picker chooses the source, so the OS picker never appears.
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      // The handler needs the real Electron source object, not our DTO.
      const wanted = pendingRecordingSourceId
      const wantsAudio = pendingRecordingAudio
      pendingRecordingSourceId = null
      pendingRecordingAudio = false
      // Logged at each stage so a recording that never starts says where it stopped.
      console.log(`[displayMedia] request for ${String(wanted)}`)
      void answerDisplayMedia({
        wanted,
        wantsAudio,
        platform: process.platform,
        sources: async () => {
          const startedAt = Date.now()
          const sources = await listSourcesFor(wanted, listSources)
          console.log(`[displayMedia] listed ${sources.length} source(s) in ${Date.now() - startedAt} ms`)
          return sources
        },
        callback
      })
    },
    { useSystemPicker: false }
  )

  registerIpc()

  /**
   * PRD-002 P5 — restore anything still flagged deleted from a previous run.
   *
   * A `deletedAt` that survived a quit means the 30-second undo window was cut
   * short by the process ending, so the delete was never confirmed by expiry.
   * Not awaited: a failed sweep must not delay the window, and the flagged item
   * stays hidden until the next successful sweep rather than disappearing.
   */
  void library.sweepExpiredDeletes().catch((err: unknown) => {
    console.error('[library] could not sweep unconfirmed deletes', err)
  })

  // Each overlay resolves its own identity from its URL, so this is per-window.
  ipcMain.handle(IPC.overlayInit, (event): IpcResult<{ displayId: number; freezeUrl: string; scaleFactor: number }> => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) throw new Error('No window for overlay')
      const url = new URL(win.webContents.getURL())
      const displayId = Number(url.searchParams.get('display'))
      const display = capture.displayById(displayId)
      return {
        ok: true,
        value: {
          displayId,
          freezeUrl: `${CAPTURE_SCHEME}://freeze/${displayId}`,
          scaleFactor: display.scaleFactor
        }
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  /**
   * The agent interface. Started after IPC is registered so a tool call cannot
   * arrive before the handlers exist.
   *
   * `startMcpServer` resolves null instead of throwing on an operational
   * failure, and this is deliberately not awaited into the launch path: a wedged
   * bind must degrade the agent interface, never prevent the window from
   * appearing.
   */
  mcpStartup = startMcpServer()
    .then((handle) => {
      mcpServer = handle
      if (serveMode) {
        // The endpoint is serve mode's only purpose: without it, fail loudly with the CLI's environment code.
        if (!handle) {
          console.error('nawi serve: the agent endpoint could not start (see the [mcp] error above)')
          app.exit(SERVE_EXIT_NO_ENDPOINT)
          return null
        }
        process.stdout.write(`${serveReadyLine(handle.info)}\n`)
      }
      if (handle) {
        // FR-SEC.1: a *listening* loopback socket is not network egress. Nothing
        // leaves this machine because of it, so a local-only indicator must not
        // treat this as outbound traffic.
        console.log(`[mcp] agent endpoint listening on ${handle.info.url} (loopback only, no egress)`)
      } else {
        console.error('[mcp] agent endpoint is not available; MCP tool calls cannot reach this app')
      }
      return handle
    })
    .catch((err: unknown) => {
      console.error('[mcp] agent endpoint failed to start', err)
      if (serveMode) app.exit(SERVE_EXIT_NO_ENDPOINT)
      return null
    })

  if (serveMode) {
    app.dock?.hide()
    // Ctrl-C, a service manager's stop or a closed terminal: quit through will-quit so mcp.json is removed.
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => app.quit())
  } else {
    createMainWindow()
  }

  // Subscribed synchronously: an update landing before the first read resolved
  // would otherwise persist with nothing broadcast and no rebind.
  let bound: Record<HotkeyAction, string> | null = null
  settings.onSettingsChanged((next) => {
    broadcastSettings(next)
    // Re-binding tears down every chord, so only do it when a binding actually
    // moved — an unrelated theme change must not blink the hotkeys off.
    if (bound && !hotkeysDiffer(bound, next.hotkeys)) return
    bound = next.hotkeys
    void registerShortcuts()
  })
  void settings.getSettings().then((initial) => {
    bound ??= initial.hotkeys
    return registerShortcuts()
  })
  recording.onActiveChanged(() => void registerShortcuts())

  app.on('activate', () => {
    if (!serveMode && BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('before-quit', () => closeGuard?.quitRequested())

app.on('window-all-closed', () => {
  // Serve mode has no window to begin with; a tool's transient window closing must not end the daemon.
  if (process.platform !== 'darwin' && !serveMode) app.quit()
})

/** How long quitting waits for the endpoint to close (an in-flight run_flow holds its connection open). */
const ENDPOINT_CLOSE_TIMEOUT_MS = 2000
/** How long quitting waits for browsers kept open for DevTools: a browser gets 3 s before SIGKILL, then its profile goes. */
const KEPT_BROWSERS_CLOSE_TIMEOUT_MS = 6000

const within = (ms: number, work: Promise<unknown>): Promise<unknown> =>
  Promise.race([work, new Promise((resolve) => setTimeout(resolve, ms))])

let endpointShutdown: 'running' | 'closing' | 'closed' = 'running'

app.on('will-quit', (event) => {
  globalShortcut.unregisterAll()
  heldShortcuts.clear()
  // Removes userData/mcp.json as well, so a bridge spawned after we exit reports
  // "Nawi is not running" rather than a bare connection refusal. The quit waits
  // for that (bounded): a fire-and-forget close could be cut off by the exit and
  // leave a stale mcp.json behind. Every quit until it is done is held, not just
  // the first: Ctrl-C reaches serve mode twice (from the terminal and from the CLI).
  if (endpointShutdown === 'closed') return
  event.preventDefault()
  if (endpointShutdown === 'closing') return
  endpointShutdown = 'closing'
  const close = mcpStartup.then((handle) => handle?.close())
  // Browsers runs left open for DevTools (run_flow devtools) go with the app, profiles and all.
  const kept = keptBrowsers.closeAll().catch((err: unknown) => console.error('[devtools] could not close kept browsers', err))
  void Promise.all([
    within(ENDPOINT_CLOSE_TIMEOUT_MS, close).catch((err: unknown) => console.error('[mcp] could not close the agent endpoint', err)),
    within(KEPT_BROWSERS_CLOSE_TIMEOUT_MS, kept)
  ])
    .finally(() => {
      endpointShutdown = 'closed'
      mcpServer = null
      app.quit()
    })
})
