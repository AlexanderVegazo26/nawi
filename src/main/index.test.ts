import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { IpcResult } from '@shared/types'

/**
 * The app's entry point with Electron and everything behind it faked: which IPC messages main obeys, from whom,
 * and what it refuses. The renderer is untrusted, so these are the refusals that matter.
 */

type Listener = (...args: any[]) => any

const h = vi.hoisted(() => {
  const state = {
    handlers: new Map<string, Listener>(),
    listeners: new Map<string, Listener>(),
    appListeners: new Map<string, Listener[]>(),
    windows: [] as any[],
    protocolHandler: null as null | Listener,
    saveDialog: { canceled: false, filePath: '' } as { canceled: boolean; filePath: string },
    external: [] as string[],
    clipboard: [] as unknown[],
    imageEmpty: false,
    nextWc: 1
  }
  return state
})

vi.mock('electron', () => {
  class FakeWindow {
    destroyed = false
    visible = true
    listeners = new Map<string, Listener[]>()
    wcListeners = new Map<string, Listener[]>()
    openHandler: Listener | null = null
    webContents: any
    constructor(public options: any) {
      this.webContents = {
        id: h.nextWc++,
        send: vi.fn(),
        on: (e: string, cb: Listener) => this.wcListeners.set(e, [...(this.wcListeners.get(e) ?? []), cb]),
        once: () => undefined,
        setWindowOpenHandler: (cb: Listener) => (this.openHandler = cb),
        getURL: () => 'file:///x/overlay.html?display=1',
        executeJavaScript: async () => false
      }
      h.windows.push(this)
    }
    static getAllWindows = () => h.windows.filter((w) => !w.destroyed)
    static fromWebContents = (wc: unknown) => h.windows.find((w) => w.webContents === wc)
    on(e: string, cb: Listener) {
      this.listeners.set(e, [...(this.listeners.get(e) ?? []), cb])
    }
    once() {}
    emit(e: string, ...args: unknown[]) {
      for (const cb of this.listeners.get(e) ?? []) cb(...args)
    }
    emitWc(e: string, ...args: unknown[]) {
      for (const cb of this.wcListeners.get(e) ?? []) cb(...args)
    }
    loadFile = vi.fn(async () => undefined)
    loadURL = vi.fn(async () => undefined)
    isDestroyed = () => this.destroyed
    destroy = () => {
      this.destroyed = true
      this.emit('closed')
    }
    close = vi.fn()
    isVisible = () => this.visible
    isMinimized = () => false
    restore = vi.fn()
    show = vi.fn(() => (this.visible = true))
    showInactive = vi.fn()
    hide = vi.fn(() => (this.visible = false))
    focus = vi.fn()
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
  }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 2 }
  return {
    app: {
      isPackaged: true,
      requestSingleInstanceLock: () => true,
      on: (e: string, cb: Listener) => h.appListeners.set(e, [...(h.appListeners.get(e) ?? []), cb]),
      whenReady: () => Promise.resolve(),
      getPath: () => '/nonexistent',
      quit: vi.fn(),
      exit: vi.fn(),
      isReady: () => true
    },
    BrowserWindow: FakeWindow,
    clipboard: { write: vi.fn(async (x: unknown) => void h.clipboard.push(x)) },
    ClipboardItem: class {
      constructor(public data: unknown) {}
    },
    desktopCapturer: { getSources: vi.fn(async () => []) },
    dialog: { showSaveDialog: vi.fn(async () => h.saveDialog) },
    globalShortcut: { register: vi.fn(() => true), unregister: vi.fn(), unregisterAll: vi.fn() },
    ipcMain: {
      handle: (c: string, fn: Listener) => h.handlers.set(c, fn),
      on: (c: string, fn: Listener) => h.listeners.set(c, fn)
    },
    nativeImage: {
      createFromBuffer: () => ({ isEmpty: () => h.imageEmpty, toPNG: () => Buffer.from('png') })
    },
    net: { fetch: vi.fn() },
    protocol: {
      registerSchemesAsPrivileged: vi.fn(),
      handle: (_s: string, fn: Listener) => (h.protocolHandler = fn)
    },
    screen: {
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => display
    },
    session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
    shell: { openExternal: vi.fn(async (u: string) => void h.external.push(u)), showItemInFolder: vi.fn() }
  }
})

const items = vi.hoisted(() => new Map<string, any>())
vi.mock('./library', () => ({
  getItem: vi.fn(async (id: string) => items.get(id)),
  sweepExpiredDeletes: vi.fn(async () => 0),
  save: vi.fn(async (args: any) => ({ id: 'new', ...args })),
  listItems: vi.fn(async () => []),
  deleteItem: vi.fn(async () => {
    throw new Error('disk is read-only')
  })
}))
vi.mock('./capture', async () => {
  const real = await vi.importActual<typeof import('./capture')>('./capture')
  const frame = { getSize: () => ({ width: 1600, height: 1200 }), crop: () => ({ toPNG: () => Buffer.from('cropped') }) }
  return {
    dipRectToPixels: real.dipRectToPixels,
    displayById: (id: number) => {
      if (id !== 1) throw new Error(`No display with id ${id}`)
      return { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 2 }
    },
    captureAllDisplays: vi.fn(async () => new Map([[1, { ...frame, toPNG: () => Buffer.from('frame') }]]))
  }
})
const diskPressure = vi.hoisted(() => vi.fn(async (m: number) => m))
vi.mock('./disk', () => ({ diskPressure }))
vi.mock('./permissions', () => ({ screenPermission: vi.fn(), openScreenSettings: vi.fn(), relaunchApp: vi.fn() }))
const settingsStore = vi.hoisted(() => ({ agentAccessPaused: false, hotkeys: {} }))
const updateSettings = vi.hoisted(() => vi.fn(async (p: object) => Object.assign(settingsStore, p)))
vi.mock('./settings', () => ({
  getSettings: vi.fn(async () => settingsStore),
  updateSettings,
  onSettingsChanged: vi.fn()
}))
vi.mock('./recording/orchestrator', () => ({
  install: vi.fn(),
  shutdownWindows: vi.fn(),
  isActive: () => false,
  onActiveChanged: vi.fn(),
  listAudioInputs: vi.fn(),
  stopActiveRecording: vi.fn()
}))
vi.mock('./recording/display-media', () => ({ answerDisplayMedia: vi.fn(), listSourcesFor: vi.fn() }))
vi.mock('./mcp/server', () => ({ startMcpServer: vi.fn(async () => null) }))
vi.mock('./mcp/tools', () => ({ openMobileFile: vi.fn() }))
const mobileSession = vi.hoisted(() => ({
  open: vi.fn(async () => 'opened'),
  cancel: vi.fn(async () => 'cancelled'),
  screen: vi.fn(async () => 'frame')
}))
vi.mock('./mobile/ui-session', () => ({
  MobileUiSession: class {
    constructor() {
      return mobileSession
    }
  }
}))
vi.mock('./mobile/doctor', () => ({ findAdb: vi.fn() }))
vi.mock('./mobile/screen', () => ({ captureScreen: vi.fn() }))
vi.mock('./cdp/devtools', () => ({ keptBrowsers: { closeAll: vi.fn(async () => undefined) } }))

const ID = '00000000-0000-4000-8000-000000000001'
let dir: string
let main: any
const stranger = { id: 9999, send: vi.fn() }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'nawi-index-'))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  await import('./index')
  await vi.waitFor(() => expect(h.windows.length).toBe(1))
  main = h.windows[0]
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})
beforeEach(() => {
  h.saveDialog = { canceled: false, filePath: join(dir, 'out.png') }
  h.imageEmpty = false
  h.external.length = 0
})

const call = <T = unknown>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> =>
  h.handlers.get(channel)!({ sender: main.webContents }, ...args)
const callFrom = (sender: unknown, channel: string, ...args: unknown[]): Promise<IpcResult<unknown>> =>
  h.handlers.get(channel)!({ sender }, ...args)
const send = (sender: unknown, channel: string, ...args: unknown[]) => h.listeners.get(channel)!({ sender }, ...args)

describe('the main window', () => {
  it('runs sandboxed and isolated, with no Node in the renderer', () => {
    expect(main.options.webPreferences).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true
    })
  })

  it('opens only https links outside the app, and never a new window', () => {
    expect(main.openHandler({ url: 'https://example.com/a' })).toEqual({ action: 'deny' })
    expect(main.openHandler({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' })
    expect(main.openHandler({ url: 'http://example.com' })).toEqual({ action: 'deny' })
    expect(h.external).toEqual(['https://example.com/a'])
  })

  it('cannot be navigated to a document that is not one of its own pages', () => {
    const event = { preventDefault: vi.fn() }
    main.emitWc('will-navigate', event, 'file:///home/u/Downloads/evil.html')
    expect(event.preventDefault).toHaveBeenCalled()
    expect(h.external).toEqual([])
  })
})

describe('IPC results', () => {
  it('turns a thrown error into a typed failure instead of a rejection', async () => {
    await expect(call(IPC.deleteLibraryItem, ID)).resolves.toEqual({ ok: false, error: 'disk is read-only' })
  })
})

describe('the untrusted renderer', () => {
  it('can pause agent access only with a real boolean', async () => {
    for (const bad of ['false', 0, null, undefined]) {
      expect((await call(IPC.setAgentAccess, bad)).ok).toBe(false)
    }
    expect(updateSettings).not.toHaveBeenCalled()
    await expect(call(IPC.setAgentAccess, true)).resolves.toEqual({ ok: true, value: { paused: true, endpoint: null } })
  })

  it.each([
    [undefined, 5],
    ['100', 5],
    [Number.NaN, 5],
    [Infinity, 5],
    [-3, 1],
    [10_000, 240],
    [7.6, 8]
  ])('has the disk estimate clamped: %s minutes asks for %s', async (given, used) => {
    await expect(call(IPC.getDiskPressure, given)).resolves.toEqual({ ok: true, value: used })
  })

  it('cannot choose an export format outside the closed set', async () => {
    const res = await call(IPC.exportAs, { itemId: ID, format: 'exe', data: new Uint8Array([1]) })
    expect(res).toEqual({ ok: false, error: 'unsupported export format: exe' })
  })

  it('writes an export only where the save dialog said, and nothing when it is cancelled', async () => {
    const res = await call(IPC.exportAs, { itemId: ID, format: 'png', data: new Uint8Array([104, 105]) })
    expect(res).toEqual({ ok: true, value: join(dir, 'out.png') })
    expect(await readFile(join(dir, 'out.png'), 'utf8')).toBe('hi')

    h.saveDialog = { canceled: true, filePath: join(dir, 'never.png') }
    await expect(call(IPC.exportAs, { itemId: ID, format: 'png', data: new Uint8Array([1]) })).resolves.toEqual({
      ok: true,
      value: null
    })
    await expect(readFile(join(dir, 'never.png'))).rejects.toThrow()
  })

  it('cannot export or reveal a capture that is not in the library', async () => {
    for (const channel of [IPC.exportOriginal, IPC.revealInFolder]) {
      expect(await call(channel, ID)).toEqual({ ok: false, error: 'That capture no longer exists' })
    }
  })

  it('cannot put an undecodable buffer on the clipboard', async () => {
    h.imageEmpty = true
    expect((await call(IPC.copyImageToClipboard, new Uint8Array([0]))).ok).toBe(false)
    expect(h.clipboard).toHaveLength(0)
    h.imageEmpty = false
    expect((await call(IPC.copyImageToClipboard, new Uint8Array([1]))).ok).toBe(true)
    expect(h.clipboard).toHaveLength(1)
  })

  it('may open a phone app only from the main window', async () => {
    for (const channel of [IPC.openApk, IPC.cancelMobileOpen, IPC.getMobileScreen]) {
      expect(await callFrom(stranger, channel, 'x')).toEqual({ ok: false, error: 'only the main window can open apps' })
    }
    expect(mobileSession.open).not.toHaveBeenCalled()
    await expect(call(IPC.openApk, '/a.apk')).resolves.toEqual({ ok: true, value: 'opened' })
  })
})

describe('the window-close guard', () => {
  const closeEvent = () => ({ preventDefault: vi.fn() })

  it('listens to unsaved-changes reports from the main window only', () => {
    send(stranger, IPC.editorUnsaved, true)
    const event = closeEvent()
    main.emit('close', event)
    expect(event.preventDefault).not.toHaveBeenCalled()

    send(main.webContents, IPC.editorUnsaved, true)
    const held = closeEvent()
    main.emit('close', held)
    expect(held.preventDefault).toHaveBeenCalled()
    expect(main.webContents.send).toHaveBeenCalledWith(IPC.closeRequested)
  })

  it('lets only the main window confirm the discard', () => {
    send(stranger, IPC.confirmClose)
    expect(main.close).not.toHaveBeenCalled()
    send(main.webContents, IPC.confirmClose)
    expect(main.close).toHaveBeenCalled()
  })

  it('forgets unsaved changes when the renderer reloads, so the window cannot be held open', () => {
    send(main.webContents, IPC.editorUnsaved, true)
    main.emitWc('did-start-loading')
    const event = closeEvent()
    main.emit('close', event)
    expect(event.preventDefault).not.toHaveBeenCalled()
  })
})

describe('capture:// protocol', () => {
  const get = (url: string) => h.protocolHandler!(new Request(url))

  it('serves nothing for an unknown asset, host or freeze frame', async () => {
    for (const url of [`capture://asset/${ID}`, 'capture://asset/..%2F..%2Fetc%2Fpasswd', 'capture://freeze/1', 'capture://secrets/x']) {
      expect((await get(url)).status, url).toBe(404)
    }
  })
})

describe('region capture', () => {
  async function begin() {
    const before = h.windows.length
    const result = call<any>(IPC.beginRegion)
    await vi.waitFor(() => expect(h.windows.length).toBe(before + 1))
    // the overlay window exists as soon as the session does
    await new Promise((r) => setImmediate(r))
    return { result, overlay: h.windows.at(-1)! }
  }
  const rect = { x: 10, y: 20, width: 100, height: 50 }

  it('ignores commits and cancels from anything but its own overlay, then saves physical pixels', async () => {
    const save = (await import('./library')).save as ReturnType<typeof vi.fn>
    save.mockClear()
    const { result, overlay } = await begin()
    expect((await get()).status).toBe(200)

    send(stranger, IPC.commitRegion, 1, rect)
    send(main.webContents, IPC.cancelRegion)
    send(overlay.webContents, IPC.commitRegion, 2, rect) // a display id that is not the sender's
    await new Promise((r) => setImmediate(r))
    expect(save).not.toHaveBeenCalled()
    expect(overlay.destroyed).toBe(false)

    send(overlay.webContents, IPC.commitRegion, 1, rect)
    const res = await result
    expect(res.ok).toBe(true)
    // scale factor 2: DIP 100x50 is 200x100 physical pixels
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ captureKind: 'region', width: 200, height: 100 }))
    expect(overlay.destroyed).toBe(true)
  })

  it('resolves to nothing and saves nothing when the overlay cancels', async () => {
    const save = (await import('./library')).save as ReturnType<typeof vi.fn>
    save.mockClear()
    const { result, overlay } = await begin()
    send(overlay.webContents, IPC.cancelRegion)
    await expect(result).resolves.toEqual({ ok: true, value: null })
    expect(save).not.toHaveBeenCalled()
    expect(main.visible).toBe(true)
  })

  function get() {
    return h.protocolHandler!(new Request('capture://freeze/1'))
  }
})
