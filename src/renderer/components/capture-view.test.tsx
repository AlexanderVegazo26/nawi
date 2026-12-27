// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { defaultSettings } from '@shared/settings'
import { idleStatus, type RecordingStatus } from '@shared/recording'
import { CaptureView, type RecordingFailure } from './CaptureView'

/** The capture screen against a fake main: stills, the source picker, recording options and failure recovery. */

const ok = <T,>(value: T) => ({ ok: true as const, value })
const fail = (error: string) => ({ ok: false as const, error })
const ITEM = { id: 'a', name: 'shot' }
const SOURCES = [{ id: 'window:1', name: 'Editor', thumbnail: 'data:,', appIcon: null, displayId: null }]
const PERMISSION = { platform: 'linux', screen: 'granted', settingsPath: 'your settings', relaunchMayBeRequired: false }

let api: Record<string, ReturnType<typeof vi.fn>>

beforeEach(() => {
  const settings = defaultSettings()
  settings.captureDefaults = {
    ...settings.captureDefaults,
    recordAudio: false,
    recordMicrophone: true,
    recordCountdown: false
  }
  api = {
    getSettings: vi.fn(async () => ok(settings)),
    onSettingsChanged: vi.fn(() => () => undefined),
    updateSettings: vi.fn(async () => ok(settings)),
    captureFullscreen: vi.fn(async () => ok(ITEM)),
    beginRegion: vi.fn(async () => ok(null)),
    captureWindow: vi.fn(async () => ok(ITEM)),
    listSources: vi.fn(async () => ok(SOURCES)),
    startRecording: vi.fn(async () => ok(null)),
    sendRecordCommand: vi.fn(async () => ok(null)),
    getDiskPressure: vi.fn(async () => ok({ known: true, low: false })),
    getScreenPermission: vi.fn(async () => ok(PERMISSION))
  }
  ;(window as unknown as { api: unknown }).api = api
})
afterEach(cleanup)

function setup(over: { recording?: RecordingStatus; recordingFailure?: RecordingFailure | null } = {}) {
  const props = {
    onCaptured: vi.fn(),
    notify: vi.fn(),
    recording: idleStatus(),
    recordingFailure: null,
    onRecordingFailureHandled: vi.fn(),
    ...over
  }
  const user = userEvent.setup()
  const view = render(<CaptureView {...props} />)
  return { props, user, ...view }
}

const card = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const picker = () => screen.queryByRole('dialog', { name: /Choose/ })

async function openRecordPicker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(card('Record'))
  await screen.findByRole('button', { name: 'Editor' })
  await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Microphone' }) as HTMLInputElement).disabled).toBe(false))
}

describe('still captures', () => {
  it('hands a finished capture to the app, and stays quiet when a region is cancelled', async () => {
    const { props, user } = setup()
    await user.click(card('Region'))
    expect(props.onCaptured).not.toHaveBeenCalled()
    expect(props.notify).not.toHaveBeenCalled()

    await user.click(card('Full screen'))
    expect(props.onCaptured).toHaveBeenCalledWith(ITEM, true)
  })

  it('offers permission recovery for a failed capture and retries the same kind of capture', async () => {
    api.beginRegion.mockResolvedValue(fail('denied by the compositor'))
    const { user } = setup()
    await user.click(card('Region'))
    const recovery = await screen.findByTestId('permission-recovery')
    expect(recovery.textContent).toContain('denied by the compositor')

    await user.click(within(recovery).getByRole('button', { name: /check again/ }))
    expect(api.beginRegion).toHaveBeenCalledTimes(2)
    expect(api.captureFullscreen).not.toHaveBeenCalled()
  })

  it('falls back to a message naming the failure when the permission cannot be read either', async () => {
    api.captureFullscreen.mockResolvedValue(fail('boom'))
    api.getScreenPermission.mockResolvedValue(fail('no'))
    const { props, user } = setup()
    await user.click(card('Full screen'))
    const [message, tone] = props.notify.mock.calls[0]
    expect(tone).toBe('err')
    expect(message).toContain('Nothing was saved')
    expect(message).toContain('(boom)')
    expect(screen.queryByTestId('permission-recovery')).toBeNull()
  })

  it('captures the window picked from the list', async () => {
    const { user } = setup()
    await user.click(card('Window'))
    await user.click(await screen.findByRole('button', { name: 'Editor' }))
    expect(api.captureWindow).toHaveBeenCalledWith('window:1')
    expect(picker()).toBeNull()
  })
})

describe('the source picker', () => {
  it('lists screens and windows for a recording, and can retry a failed listing', async () => {
    api.listSources.mockResolvedValueOnce(fail('portal unavailable'))
    const { user } = setup()
    await user.click(card('Record'))
    expect((await screen.findByRole('alert')).textContent).toContain('portal unavailable')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Editor' })).toBeDefined()
    expect(api.listSources).toHaveBeenLastCalledWith(['screen', 'window'])
  })

  it('says when there is nothing to capture', async () => {
    api.listSources.mockResolvedValue(ok([]))
    const { user } = setup()
    await user.click(card('Window'))
    expect(await screen.findByText('No capturable windows were found.')).toBeDefined()
  })

  it('closes with its Cancel button and with Escape', async () => {
    const { user } = setup()
    await user.click(card('Window'))
    await user.click(screen.getByRole('button', { name: 'Cancel (Esc)' }))
    expect(picker()).toBeNull()

    await user.click(card('Window'))
    await user.keyboard('{Escape}')
    expect(picker()).toBeNull()
    expect(api.captureWindow).not.toHaveBeenCalled()
  })
})

describe('starting a recording', () => {
  it('starts with the remembered tracks, plus what was just changed, and saves the choice', async () => {
    const { user } = setup()
    await openRecordPicker(user)
    await user.click(screen.getByRole('checkbox', { name: 'System audio' }))
    await user.click(screen.getByRole('button', { name: 'Editor' }))

    const tracks = { system: true, mic: true, camera: false }
    expect(api.startRecording).toHaveBeenCalledWith({ sourceId: 'window:1', tracks, countdown: false })
    expect(api.updateSettings).toHaveBeenCalledWith({
      captureDefaults: { recordAudio: true, recordMicrophone: true, recordWebcam: false, recordCountdown: false }
    })
  })

  it('warns about low disk space first, and records only when told to anyway', async () => {
    api.getDiskPressure.mockResolvedValue(
      ok({ known: true, low: true, freeBytes: 1e9, estimatedBytes: 3e8, estimateMinutes: 5 })
    )
    const { user } = setup()
    await openRecordPicker(user)
    await user.click(screen.getByRole('button', { name: 'Editor' }))
    const dialog = await screen.findByRole('dialog', { name: 'Not much room left on this disk' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(api.startRecording).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Record anyway' }))
    expect(api.startRecording).toHaveBeenCalledTimes(1)
  })

  it('does not block a recording on a disk reading that failed', async () => {
    api.getDiskPressure.mockResolvedValue(fail('EIO'))
    const { user } = setup()
    await openRecordPicker(user)
    await user.click(screen.getByRole('button', { name: 'Editor' }))
    expect(api.startRecording).toHaveBeenCalled()
  })

  it('reports a start that main refused', async () => {
    api.startRecording.mockResolvedValue(fail('A recording is already in progress'))
    const { props, user } = setup()
    await openRecordPicker(user)
    await user.click(screen.getByRole('button', { name: 'Editor' }))
    expect(props.notify).toHaveBeenCalledWith(expect.stringContaining('already in progress'), 'err')
  })

  it('raises the recovery card for a failure from the recorder, and retries the same source', async () => {
    const { user, rerender, props } = setup()
    await openRecordPicker(user)
    await user.click(screen.getByRole('button', { name: 'Editor' }))

    rerender(<CaptureView {...props} recordingFailure={{ message: 'Permission denied', seq: 1 }} />)
    const recovery = await screen.findByTestId('permission-recovery')
    expect(props.onRecordingFailureHandled).toHaveBeenCalled()
    await user.click(within(recovery).getByRole('button', { name: /check again/ }))
    await waitFor(() => expect(api.startRecording).toHaveBeenCalledTimes(2))
    expect(api.startRecording.mock.calls[1][0].sourceId).toBe('window:1')
  })

  it('asks which source to retry when the failed recording was not started here', async () => {
    const { user } = setup({ recordingFailure: { message: 'gone', seq: 1 } })
    await user.click(await screen.findByRole('button', { name: /check again/ }))
    expect(picker()).not.toBeNull()
    expect(api.startRecording).not.toHaveBeenCalled()
  })
})

describe('while recording', () => {
  it.each([
    ['recording', 'Pause', 'pause'],
    ['paused', 'Resume', 'resume']
  ] as const)('when %s offers %s and Stop', async (phase, label, command) => {
    const stop = vi.fn()
    window.addEventListener('nawi:stop-recording', stop)
    const { user } = setup({ recording: { ...idleStatus(), phase } })
    await user.click(screen.getByRole('button', { name: label }))
    expect(api.sendRecordCommand).toHaveBeenCalledWith(command)
    await user.click(screen.getByRole('button', { name: 'Stop recording' }))
    expect(stop).toHaveBeenCalled()
    window.removeEventListener('nawi:stop-recording', stop)
  })
})
