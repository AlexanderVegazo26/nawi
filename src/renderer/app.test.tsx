// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { defaultSettings } from '@shared/settings'
import { idleStatus } from '@shared/recording'
import type { LibraryItem } from '@shared/types'
import { App } from './App'

/**
 * The main window's flows across views, against a fake main: delete and undo, recovery, main's broadcasts
 * (shortcuts, recording), toasts and dropped files. The editor is stubbed; it has its own browser specs.
 */

vi.mock('./components/EditorView', () => ({
  EditorView: ({ item, onClose, toastSlot }: { item: LibraryItem; onClose: () => void; toastSlot: React.ReactNode }) => (
    <div>
      <p>editing {item.name}</p>
      <button onClick={onClose}>close editor</button>
      {toastSlot}
    </div>
  )
}))

const ok = <T,>(value: T) => ({ ok: true as const, value })
const fail = (error: string) => ({ ok: false as const, error })

const item = (id: string, name: string, createdAt: string): LibraryItem => ({
  id,
  name,
  kind: 'image',
  captureKind: 'region',
  filePath: `/x/${id}.png`,
  width: 100,
  height: 50,
  size: 2048,
  durationMs: null,
  createdAt,
  annotations: null
})
const NEW = item('new', 'Newer shot', '2026-02-02T00:00:00.000Z')
const OLD = item('old', 'Older shot', '2026-01-01T00:00:00.000Z')

/** Main -> renderer broadcasts the app subscribed to. */
let listeners: Record<string, Set<(payload?: unknown) => void>>
let api: Record<string, any>

beforeEach(() => {
  listeners = {}
  const answers: Record<string, unknown> = {
    getSettings: defaultSettings(),
    updateSettings: defaultSettings(),
    listLibrary: [NEW, OLD],
    listRecoverableRecordings: [],
    getRecordingStatus: idleStatus(),
    getAgentAccess: { paused: false, endpoint: null }
  }
  const made = new Map<string, unknown>()
  api = new Proxy({} as Record<string, any>, {
    get(target, name: string) {
      if (name in target) return target[name]
      if (!made.has(name)) {
        made.set(
          name,
          /^on[A-Z]/.test(name)
            ? (cb: (p?: unknown) => void) => {
                const set = (listeners[name] ??= new Set())
                set.add(cb)
                return () => void set.delete(cb)
              }
            : vi.fn(async () => ok(answers[name] ?? null))
        )
      }
      return made.get(name)
    }
  })
  ;(window as unknown as { api: unknown }).api = api
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const emit = (name: string, payload?: unknown) =>
  act(async () => {
    for (const cb of [...(listeners[name] ?? [])]) cb(payload)
  })

async function setup() {
  const user = userEvent.setup()
  render(<App />)
  await act(async () => {})
  return { user }
}

const goTo = (user: ReturnType<typeof userEvent.setup>, rail: string) =>
  user.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: rail }))
const names = () => screen.getAllByRole('listitem').map((li) => li.querySelector('p')?.textContent)
const toasts = () =>
  screen
    .queryAllByRole('status')
    .map((n) => n.textContent ?? '')
    .filter((t) => /^(Done|Error): /.test(t))

async function deleteFirst(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getAllByRole('button', { name: 'Delete' })[0])
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
}

describe('delete and undo', () => {
  it('hides the capture and puts it back where it was on Undo', async () => {
    api.deleteLibraryItem = vi.fn(async () => ok(NEW))
    api.restoreLibraryItem = vi.fn(async () => ok(NEW))
    const { user } = await setup()
    await goTo(user, 'Library')
    await deleteFirst(user)
    expect(names()).toEqual(['Older shot'])

    await user.click(screen.getByTestId('toast-action'))
    expect(api.restoreLibraryItem).toHaveBeenCalledWith('new')
    await waitFor(() => expect(names()).toEqual(['Newer shot', 'Older shot']))
  })

  it('says the capture is gone when the undo arrives too late', async () => {
    api.restoreLibraryItem = vi.fn(async () => ok(null))
    const { user } = await setup()
    await goTo(user, 'Library')
    await deleteFirst(user)
    await user.click(screen.getByTestId('toast-action'))
    await waitFor(() => expect(toasts().join()).toContain('undo window had already closed'))
    expect(names()).toEqual(['Older shot'])
  })

  it('keeps the capture listed, with no undo, when the delete failed', async () => {
    api.deleteLibraryItem = vi.fn(async () => fail('EPERM'))
    const { user } = await setup()
    await goTo(user, 'Library')
    await deleteFirst(user)
    expect(names()).toEqual(['Newer shot', 'Older shot'])
    expect(toasts().join()).toContain('nothing was removed')
    expect(screen.queryByTestId('toast-action')).toBeNull()
  })
})

describe('notifications', () => {
  it('counts a repeated message instead of stacking it, and caps the stack at three', async () => {
    await setup()
    for (let i = 0; i < 3; i++) await emit('onRecordingFailed', 'Disk full')
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0]).toContain('×3')

    for (const message of ['two', 'three', 'four']) await emit('onRecordingFailed', message)
    expect(toasts()).toHaveLength(3)
    expect(screen.getByText('1 more notification')).toBeDefined()
  })

  it('expires on its own and can be dismissed', async () => {
    vi.useFakeTimers()
    render(<App />)
    await act(async () => {})
    await emit('onRecordingFailed', 'first')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(toasts()).toEqual([])

    await emit('onRecordingFailed', 'second')
    await act(async () => void vi.advanceTimersByTime(5999))
    expect(toasts()).toHaveLength(1)
    await act(async () => void vi.advanceTimersByTime(2))
    expect(toasts()).toEqual([])
  })
})

describe('global shortcuts from main', () => {
  it('captures the full screen and opens the result in the editor', async () => {
    api.captureFullscreen = vi.fn(async () => ok(NEW))
    await setup()
    await emit('onShortcut', 'capture-fullscreen')
    expect(screen.getByText('editing Newer shot')).toBeDefined()
  })

  it('never replaces an open editor with a new capture', async () => {
    api.captureFullscreen = vi.fn(async () => ok(NEW))
    await setup()
    await emit('onShortcut', 'capture-fullscreen')
    await emit('onShortcut', 'capture-region')
    expect(api.beginRegion).not.toHaveBeenCalled()
    expect(toasts().join()).toContain('Close the editor')
  })

  it('refuses a capture while recording, so the overlay is not recorded', async () => {
    await setup()
    await emit('onRecordingStatus', { ...idleStatus(), phase: 'recording' })
    await emit('onShortcut', 'capture-region')
    expect(api.beginRegion).not.toHaveBeenCalled()
    expect(toasts().join()).toContain('Stop the recording')
  })
})

describe('recording, mirrored from main', () => {
  it('shows and announces each phase, and can stop from the capture view', async () => {
    const { user } = await setup()
    const announced = () => screen.getByTestId('announcer-polite').textContent
    for (const [phase, said] of [
      ['recording', 'Recording started'],
      ['paused', 'Recording paused'],
      ['recording', 'Recording resumed'],
      ['idle', 'Recording stopped']
    ] as const) {
      await emit('onRecordingStatus', { ...idleStatus(), phase })
      expect(announced()).toBe(said)
    }
    await emit('onRecordingStatus', { ...idleStatus(), phase: 'recording' })
    expect(screen.getByText('REC')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    expect(api.sendRecordCommand).toHaveBeenCalledWith('stop')
  })

  it('adds a finished recording to the library and goes there', async () => {
    await setup()
    await emit('onRecordingFinished', item('rec', 'My recording', '2026-03-01T00:00:00.000Z'))
    expect(names()[0]).toBe('My recording')
  })

  it('brings a failure to the capture view, where it can be recovered from', async () => {
    api.getScreenPermission = vi.fn(async () =>
      ok({ platform: 'linux', screen: 'denied', settingsPath: 'settings', relaunchMayBeRequired: false })
    )
    const { user } = await setup()
    await goTo(user, 'Library')
    await emit('onRecordingFailed', 'Permission denied')
    expect(await screen.findByTestId('permission-recovery')).toBeDefined()
  })
})

describe('interrupted recordings', () => {
  const RECOVERABLE = {
    id: 'r1',
    startedAt: '2026-01-01T00:00:00.000Z',
    container: 'webm',
    size: 5 * 1024 * 1024,
    estimatedDurationMs: 125_000,
    chapters: []
  }

  it('offers to recover one, and lists it once recovered', async () => {
    api.listRecoverableRecordings = vi.fn(async () => ok([RECOVERABLE]))
    api.recoverRecording = vi.fn(async () => ok(item('r1', 'Recovered recording', '2026-03-01T00:00:00.000Z')))
    const { user } = await setup()
    const banner = screen.getByRole('region', { name: 'Interrupted recordings' })
    expect(banner.textContent).toContain('about 2m 05s')
    expect(banner.textContent).toContain('5.0 MB')

    await user.click(within(banner).getByRole('button', { name: 'Recover to library' }))
    expect(screen.queryByRole('region', { name: 'Interrupted recordings' })).toBeNull()
    expect(names()[0]).toBe('Recovered recording')
  })

  it('keeps the offer when recovering or discarding fails, and drops it once discarded', async () => {
    api.listRecoverableRecordings = vi.fn(async () => ok([RECOVERABLE]))
    api.recoverRecording = vi.fn(async () => fail('no space'))
    api.discardRecoverableRecording = vi.fn(async () => fail('locked'))
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Recover to library' }))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(toasts().join()).toContain('no space')
    expect(toasts().join()).toContain('locked')
    expect(screen.getByRole('region', { name: 'Interrupted recordings' })).toBeDefined()

    api.discardRecoverableRecording.mockResolvedValue(ok(null))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.queryByRole('region', { name: 'Interrupted recordings' })).toBeNull()
  })
})

describe('dropping a file on the window', () => {
  const drop = async (name: string) => {
    const dataTransfer = { types: ['Files'], files: [new File(['x'], name)], dropEffect: 'none' }
    let prevented = false
    await act(async () => {
      prevented = !fireEvent.drop(window, { dataTransfer })
    })
    return prevented
  }

  it('never lets the drop navigate the window, and accepts only an .apk', async () => {
    await setup()
    expect(await drop('photo.png')).toBe(true)
    expect(toasts().join()).toContain('not an Android app')
    expect(api.openApk).not.toHaveBeenCalled()
  })

  it('opens an .apk that is on disk, and explains one that is not', async () => {
    api.pathForFile = vi.fn(() => '')
    await setup()
    await drop('demo.apk')
    expect(toasts().join()).toContain('save the .apk first')

    api.pathForFile.mockReturnValue('/home/u/demo.apk')
    api.openApk = vi.fn(() => new Promise(() => undefined))
    await drop('demo.apk')
    expect(api.openApk).toHaveBeenCalledWith('/home/u/demo.apk')
    await drop('demo.apk')
    expect(toasts().join()).toContain('already being opened')
  })

  it('does not leave the editor for a drop', async () => {
    api.captureFullscreen = vi.fn(async () => ok(NEW))
    await setup()
    await emit('onShortcut', 'capture-fullscreen')
    await drop('demo.apk')
    expect(api.openApk).not.toHaveBeenCalled()
    expect(toasts().join()).toContain('Close the editor first')
  })
})

describe('app shell', () => {
  it('shows the offline notice only while offline', async () => {
    await setup()
    expect(screen.queryByTestId('offline-banner')).toBeNull()
    await act(async () => void window.dispatchEvent(new Event('offline')))
    expect(screen.getByTestId('offline-banner')).toBeDefined()
    await act(async () => void window.dispatchEvent(new Event('online')))
    expect(screen.queryByTestId('offline-banner')).toBeNull()
  })

  it('shows a failed library load and reloads on request', async () => {
    api.listLibrary = vi.fn(async () => fail('EIO'))
    const { user } = await setup()
    await goTo(user, 'Library')
    expect(screen.getByRole('alert').textContent).toContain('EIO')
    api.listLibrary.mockResolvedValue(ok([OLD]))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(names()).toEqual(['Older shot'])
  })
})
