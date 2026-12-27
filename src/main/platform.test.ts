import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'

/** Still capture, screen permission and disk pressure: the thin layer over Electron's OS APIs. */

const os = vi.hoisted(() => ({
  status: 'granted' as string,
  statusThrows: false,
  external: [] as string[],
  relaunched: [] as string[],
  sources: [] as any[],
  displays: [] as any[]
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => '/profile',
    relaunch: () => os.relaunched.push('relaunch'),
    quit: () => os.relaunched.push('quit')
  },
  shell: { openExternal: async (u: string) => void os.external.push(u) },
  systemPreferences: {
    getMediaAccessStatus: () => {
      if (os.statusThrows) throw new Error('not implemented')
      return os.status
    }
  },
  desktopCapturer: { getSources: vi.fn(async () => os.sources) },
  screen: { getAllDisplays: () => os.displays, getPrimaryDisplay: () => os.displays[0] }
}))

const capture = await import('./capture')
const permissions = await import('./permissions')
const disk = await import('./disk')
const { desktopCapturer } = await import('electron')

const realPlatform = process.platform
const onPlatform = (p: NodeJS.Platform): void => void Object.defineProperty(process, 'platform', { value: p })

const image = (width: number, height: number, empty = false) => ({
  isEmpty: () => empty,
  getSize: () => ({ width, height }),
  toDataURL: () => `data:image/png;${width}x${height}`
})
const display = (id: number, scaleFactor = 1, width = 1000, height = 500) => ({
  id,
  scaleFactor,
  bounds: { x: 0, y: 0, width, height }
})

beforeEach(() => {
  Object.assign(os, { status: 'granted', statusThrows: false, sources: [], displays: [display(1, 2), display(2)] })
  os.external.length = 0
  os.relaunched.length = 0
})
afterEach(() => {
  onPlatform(realPlatform)
  vi.restoreAllMocks()
})

describe('dipRectToPixels', () => {
  const size = { width: 2000, height: 1000 }

  it('scales display-local DIP by the display scale factor', () => {
    expect(capture.dipRectToPixels({ x: 10, y: 20, width: 100, height: 50 }, display(1, 1.25) as never, size)).toEqual({
      x: 13,
      y: 25,
      width: 125,
      height: 63
    })
  })

  it('clamps a selection dragged past any edge into the bitmap', () => {
    const d = display(1, 1) as never
    expect(capture.dipRectToPixels({ x: -5, y: -5, width: 100, height: 100 }, d, size)).toMatchObject({ x: 0, y: 0 })
    expect(capture.dipRectToPixels({ x: 1950, y: 990, width: 300, height: 300 }, d, size)).toEqual({
      x: 1950,
      y: 990,
      width: 50,
      height: 10
    })
    expect(capture.dipRectToPixels({ x: 5000, y: 0, width: 10, height: 10 }, d, size).width).toBe(0)
  })
})

describe('captureDisplay', () => {
  it('asks for the display’s full pixel size and picks the source with its id', async () => {
    const wanted = image(2000, 1000)
    os.sources = [
      { display_id: '2', thumbnail: image(1000, 500) },
      { display_id: '1', thumbnail: wanted }
    ]
    await expect(capture.captureDisplay(display(1, 2) as never)).resolves.toBe(wanted)
    expect(desktopCapturer.getSources).toHaveBeenLastCalledWith({
      types: ['screen'],
      thumbnailSize: { width: 2000, height: 1000 }
    })
  })

  it('accepts a single unlabelled screen only when its size matches', async () => {
    const only = image(1999, 1001)
    os.sources = [{ display_id: '', thumbnail: only }]
    await expect(capture.captureDisplay(display(1, 2) as never)).resolves.toBe(only)

    os.sources = [{ display_id: '', thumbnail: image(1280, 720) }]
    await expect(capture.captureDisplay(display(1, 2) as never)).rejects.toThrow('Could not identify which screen')
  })

  it('refuses to guess between several unlabelled screens, which could capture the wrong monitor', async () => {
    os.sources = [
      { display_id: '', thumbnail: image(1000, 500) },
      { display_id: '', thumbnail: image(1000, 500) }
    ]
    await expect(capture.captureDisplay(display(2) as never)).rejects.toThrow('Could not identify which screen')
  })

  it('says so when there is no screen at all', async () => {
    await expect(capture.captureDisplay(display(1) as never)).rejects.toThrow('No screen sources available')
  })
})

describe('window capture and source listing', () => {
  it('returns the chosen window, and explains one that closed or cannot be read', async () => {
    const shot = image(300, 200)
    os.sources = [
      { id: 'window:1', thumbnail: shot },
      { id: 'window:2', thumbnail: image(0, 0, true) }
    ]
    await expect(capture.captureWindowSource('window:1')).resolves.toBe(shot)
    expect(desktopCapturer.getSources).toHaveBeenLastCalledWith(expect.objectContaining({ types: ['window'] }))
    await expect(capture.captureWindowSource('window:2')).rejects.toThrow('could not be captured')
    await expect(capture.captureWindowSource('window:9')).rejects.toThrow('no longer available')
  })

  it('drops phantom zero-area windows from the picker', async () => {
    os.sources = [
      { id: 'window:1', name: 'Editor', display_id: '', appIcon: null, thumbnail: image(10, 10) },
      { id: 'window:2', name: 'Phantom', display_id: '', appIcon: null, thumbnail: image(0, 0, true) }
    ]
    await expect(capture.listSources(['window'])).resolves.toEqual([
      { id: 'window:1', name: 'Editor', thumbnail: 'data:image/png;10x10', appIcon: null, displayId: null }
    ])
  })

  it('marks the primary display and rejects an unknown id', () => {
    expect(capture.listDisplays().map((d) => [d.id, d.isPrimary])).toEqual([
      [1, true],
      [2, false]
    ])
    expect(() => capture.displayById(7)).toThrow('No display with id 7')
  })
})

describe('screen permission', () => {
  it.each(['granted', 'denied', 'restricted', 'not-determined'])('reports %s as the OS gave it', (status) => {
    os.status = status
    expect(permissions.screenPermission().screen).toBe(status)
  })

  it('never reports a failed or unrecognised reading as granted', () => {
    os.status = 'maybe'
    expect(permissions.screenPermission().screen).toBe('unknown')
    os.statusThrows = true
    expect(permissions.screenPermission().screen).toBe('unknown')
  })

  it('offers a relaunch and the settings path per platform', async () => {
    onPlatform('darwin')
    expect(permissions.screenPermission()).toMatchObject({ relaunchMayBeRequired: true })
    expect(permissions.screenPermission().settingsPath).toContain('Screen & System Audio Recording')
    await permissions.openScreenSettings()

    onPlatform('win32')
    expect(permissions.screenPermission()).toMatchObject({ relaunchMayBeRequired: false })
    await permissions.openScreenSettings()
    expect(os.external).toEqual([
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      'ms-settings:privacy'
    ])

    onPlatform('linux')
    await expect(permissions.openScreenSettings()).rejects.toThrow('no settings page')
  })

  it('relaunches by scheduling a new instance and then quitting', () => {
    permissions.relaunchApp()
    expect(os.relaunched).toEqual(['relaunch', 'quit'])
  })
})

describe('disk pressure', () => {
  const statfs = (freeBytes: number) =>
    vi.spyOn(fs, 'statfs').mockResolvedValue({ bavail: freeBytes / 4096, bsize: 4096 } as never)

  it('warns below the 2 GB threshold and not at it', async () => {
    statfs(disk.LOW_SPACE_BYTES - 4096)
    await expect(disk.diskPressure(5)).resolves.toMatchObject({ known: true, low: true, estimatedBytes: 300_000_000 })
    statfs(disk.LOW_SPACE_BYTES)
    await expect(disk.diskPressure(5)).resolves.toMatchObject({ low: false })
  })

  it('says it does not know, rather than that there is room, when the volume cannot be read', async () => {
    vi.spyOn(fs, 'statfs').mockRejectedValue(new Error('EIO'))
    await expect(disk.diskPressure(5)).resolves.toMatchObject({ known: false, freeBytes: 0 })
  })
})
