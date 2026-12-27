// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { defaultSettings } from '@shared/settings'
import { idleStatus, type RecordingStatus } from '@shared/recording'

/**
 * The three secondary windows' entry points (HUD, region overlay, hidden recorder), loaded as their pages load
 * them, against a fake bridge. Importing a page module is what starts it, so each test imports it afresh.
 */

const engine = vi.hoisted(() => ({
  events: null as any,
  host: null as any,
  start: vi.fn(async () => undefined),
  command: vi.fn(),
  dispose: vi.fn()
}))
vi.mock('./lib/recorder', () => ({
  ScreenRecorder: class {
    constructor(events: unknown, host: unknown) {
      engine.events = events
      engine.host = host
      return engine
    }
  }
}))

/** Each page mounts its own root; kept so a test's window listeners go away with it. */
const roots = vi.hoisted(() => [] as Array<{ unmount(): void }>)
vi.mock('react-dom/client', async () => {
  const real = await vi.importActual<typeof import('react-dom/client')>('react-dom/client')
  return {
    createRoot: (el: Element) => {
      const root = real.createRoot(el)
      roots.push(root)
      return root
    }
  }
})

const ok = <T,>(value: T) => ({ ok: true as const, value })
const fail = (error: string) => ({ ok: false as const, error })

let api: Record<string, any>
let listeners: Record<string, (payload?: any) => void>

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  listeners = {}
  const made = new Map<string, unknown>()
  const answers: Record<string, unknown> = {
    getSettings: defaultSettings(),
    getRecordingStatus: idleStatus(),
    overlayInit: { displayId: 3, freezeUrl: 'capture://freeze/3', scaleFactor: 2 }
  }
  api = new Proxy({} as Record<string, any>, {
    get(target, name: string) {
      if (name in target) return target[name]
      if (!made.has(name)) {
        made.set(
          name,
          /^on[A-Z]/.test(name)
            ? (cb: (p?: unknown) => void) => ((listeners[name] = cb), () => undefined)
            : vi.fn(async () => ok(answers[name] ?? null))
        )
      }
      return made.get(name)
    }
  })
  ;(window as unknown as { api: unknown }).api = api
  document.body.innerHTML = '<div id="root"></div>'
  // jsdom has no active pointer to capture for a synthetic event.
  Element.prototype.setPointerCapture = () => undefined
})
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()))
  document.body.innerHTML = ''
})

async function load(page: 'hud' | 'overlay' | 'recorder'): Promise<void> {
  await act(async () => {
    await import(`./${page}.tsx`)
  })
  await act(async () => {})
}

describe('recording HUD', () => {
  const status = (over: Partial<RecordingStatus>) =>
    act(async () => listeners.onRecordingStatus({ ...idleStatus(), ...over }))
  const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
  const sent = () => api.sendRecordCommand.mock.calls.map((c: string[]) => c[0])

  it('says when nothing is recording, or why a recording ended', async () => {
    await load('hud')
    expect(screen.getByText('No recording in progress.')).toBeDefined()
    await status({ phase: 'error', error: 'The disk is full' })
    expect(screen.getByText('The disk is full')).toBeDefined()
  })

  it('counts down, and can skip or cancel by button or Escape', async () => {
    await load('hud')
    await status({ phase: 'countdown', countdown: 3 })
    expect(screen.getByText('Recording starts in 3…')).toBeDefined()
    press('Skip')
    press('Cancel recording')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(sent()).toEqual(['skip-countdown', 'cancel', 'cancel'])
  })

  it('shows elapsed time and a meter per live audio track, and sends each control', async () => {
    await load('hud')
    await status({
      phase: 'recording',
      elapsedMs: 3_725_000,
      chapters: 2,
      tracks: [
        { kind: 'mic', enabled: true, live: true, muted: false, level: 0.5, error: null },
        { kind: 'system', enabled: true, live: true, muted: true, level: 0.9, error: null },
        { kind: 'camera', enabled: true, live: true, muted: false, level: null, error: null }
      ]
    })
    expect(screen.getByText('1:02:05')).toBeDefined()
    const meters = screen.getAllByRole('meter')
    expect(meters.map((m) => [m.getAttribute('aria-label'), m.getAttribute('aria-valuenow')])).toEqual([
      ['Microphone level', '50'],
      ['System audio level, muted', '0']
    ])
    press('Pause recording')
    press('Add chapter marker (2 so far)')
    press('Stop recording')
    expect(sent()).toEqual(['pause', 'chapter', 'stop'])
  })

  it('offers Resume while paused, and toggles with Space when the panel has focus', async () => {
    await load('hud')
    await status({ phase: 'paused' })
    press('Resume recording')
    const panel = screen.getByRole('group', { name: 'Recording controls' })
    panel.focus()
    fireEvent.keyDown(window, { key: ' ' })
    expect(sent()).toEqual(['resume', 'resume'])
  })

  it('moves with the arrows only when the panel itself has focus', async () => {
    await load('hud')
    await status({ phase: 'recording' })
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(api.moveHud).not.toHaveBeenCalled()
    screen.getByRole('group', { name: 'Recording controls' }).focus()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true })
    expect(api.moveHud.mock.calls).toEqual([
      [-10, 0],
      [0, 40]
    ])
  })

  it('offers to switch a silent mic, once until it has had time to switch', async () => {
    await load('hud')
    await status({ phase: 'recording', micSilent: true })
    press('Switch mic')
    press('Switch mic')
    expect(sent()).toEqual(['switch-mic'])
  })
})

describe('region overlay', () => {
  const surface = () => screen.getByTestId('overlay-dim').closest('div')!
  const drag = (from: [number, number], to: [number, number]) => {
    fireEvent.pointerDown(surface(), { button: 0, clientX: from[0], clientY: from[1] })
    fireEvent.pointerMove(surface(), { clientX: to[0], clientY: to[1] })
    fireEvent.pointerUp(surface())
  }

  it('commits a drag in any direction as a positive rectangle for its own display', async () => {
    await load('overlay')
    drag([200, 150], [50, 60])
    expect(api.commitRegion).toHaveBeenCalledWith(3, { x: 50, y: 60, width: 150, height: 90 })
  })

  it('ignores a click too small to be a selection', async () => {
    await load('overlay')
    drag([10, 10], [12, 12])
    expect(api.commitRegion).not.toHaveBeenCalled()
    expect(api.cancelRegion).not.toHaveBeenCalled()
  })

  it('cancels on Escape, right click, the context menu, and Enter with nothing selected', async () => {
    await load('overlay')
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.pointerDown(surface(), { button: 2 })
    fireEvent.contextMenu(surface())
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(api.cancelRegion).toHaveBeenCalledTimes(4)
    expect(api.commitRegion).not.toHaveBeenCalled()
  })

  it('selects, resizes and commits from the keyboard alone, showing the magnifier', async () => {
    await load('overlay')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByTestId('overlay-magnifier')).toBeDefined()
    fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(api.commitRegion).toHaveBeenCalledTimes(1)
    const [displayId, rect] = api.commitRegion.mock.calls[0]
    expect(displayId).toBe(3)
    expect(rect.width).toBeGreaterThan(0)
    expect(rect.height).toBeGreaterThan(0)
  })

  it('shows why it could not start, with a way out', async () => {
    api.overlayInit = vi.fn(async () => fail('No display with id 3'))
    await load('overlay')
    expect(screen.getByText('No display with id 3')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Close (Esc)' }))
    expect(api.cancelRegion).toHaveBeenCalled()
  })
})

describe('recorder window', () => {
  it('forwards main’s requests and commands to the engine, and disposes it on unload', async () => {
    await load('recorder')
    listeners.onRecordRequest({ sourceId: 'screen:1' })
    listeners.onRecordCommand('pause')
    window.dispatchEvent(new Event('beforeunload'))
    expect(engine.start).toHaveBeenCalledWith({ sourceId: 'screen:1' })
    expect(engine.command).toHaveBeenCalledWith('pause')
    expect(engine.dispose).toHaveBeenCalled()
  })

  it('fails the recording when main refuses a chunk or the finalize, instead of carrying on', async () => {
    api.appendRecordingChunk = vi.fn(async () => fail('disk full'))
    api.finalizeRecording = vi.fn(async () => fail('library locked'))
    await load('recorder')
    await expect(engine.events.onChunk('rec', new Uint8Array(1))).rejects.toThrow('disk full')
    await expect(engine.events.onFinished('rec', { durationMs: 1 })).rejects.toThrow('library locked')
    expect(api.finalizeRecording).toHaveBeenCalledWith({ recordingId: 'rec', durationMs: 1 })
  })

  it('reports a broken capture to main, but not a refused duplicate start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await load('recorder')
    engine.events.onFailed('already recording', 'start-refused')
    expect(api.reportRecordingFailure).not.toHaveBeenCalled()
    engine.events.onFailed('the source went away', 'capture')
    expect(api.reportRecordingFailure).toHaveBeenCalledWith('the source went away')
    vi.restoreAllMocks()
  })

  it('tells the engine when main will not arm the source', async () => {
    api.prepareRecording = vi.fn(async () => fail('not permitted'))
    await load('recorder')
    await expect(engine.host.prepareRecording('screen:1', true)).resolves.toEqual({ ok: false, error: 'not permitted' })
    expect(api.prepareRecording).toHaveBeenCalledWith('screen:1', true)
  })
})
