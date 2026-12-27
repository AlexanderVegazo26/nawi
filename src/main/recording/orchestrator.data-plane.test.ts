import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'

/**
 * The recording data plane: these channels open files and append bytes, so only the hidden recorder window may use
 * them, and nothing it sends is taken at face value. Also recovery, and what a status from a renderer may contain.
 */

const h = vi.hoisted(() => ({
  broadcasts: [] as Array<[string, any]>,
  store: {
    begin: vi.fn(async () => ({ id: 'rec-1' })),
    appendChunk: vi.fn(async (..._a: unknown[]) => undefined),
    addChapter: vi.fn(async (..._a: unknown[]) => undefined),
    close: vi.fn(),
    commit: vi.fn(async (..._a: unknown[]) => undefined),
    discard: vi.fn(async (..._a: unknown[]) => undefined),
    closeAll: vi.fn(),
    findRecoverable: vi.fn(async (): Promise<any[]> => [])
  },
  save: vi.fn(async (args: any) => ({ id: 'item-1', ...args }))
}))

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { send: (c: string, p: unknown) => h.broadcasts.push([c, p]) } }
    ]
  },
  Tray: class {
    setToolTip(): void {}
    setImage(): void {}
    destroy(): void {}
  },
  nativeImage: { createFromBitmap: () => ({}) },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
}))
vi.mock('../library', () => ({ save: h.save }))
vi.mock('./store', () => h.store)

type Handler = (...args: any[]) => any
let handlers: Map<string, Handler>
let senderHandlers: Map<string, Handler>
let recorder: any
const armed = vi.fn()
const RECORDER_ONLY = [
  IPC.prepareRecording,
  IPC.beginRecording,
  IPC.recordChunk,
  IPC.markChapter,
  IPC.finalizeRecording,
  IPC.abortRecording,
  IPC.publishRecordingStatus,
  IPC.reportRecordingFailure
]

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  h.broadcasts.length = 0
  h.store.close.mockResolvedValue({
    bytes: 10,
    mediaPath: '/tmp/rec.webm',
    manifest: { width: 800, height: 600, container: 'webm', chapters: [5] }
  })
  handlers = new Map()
  senderHandlers = new Map()
  const orchestrator = await import('./orchestrator')
  orchestrator.install(
    {
      createWindow: (_o, label) => {
        const win = {
          label,
          isDestroyed: () => false,
          isVisible: () => true,
          on: () => undefined,
          hide: () => undefined,
          setContentProtection: () => undefined,
          setAlwaysOnTop: () => undefined,
          setVisibleOnAllWorkspaces: () => undefined,
          webContents: {
            id: label === 'recorder' ? 1 : 2,
            send: vi.fn(),
            once: (e: string, cb: () => void) => void (e === 'did-finish-load' && queueMicrotask(cb))
          }
        }
        if (label === 'recorder') recorder = win
        return win as never
      },
      loadPage: () => undefined,
      armDisplayMedia: armed,
      mainWindow: () => null
    },
    (channel, fn) => handlers.set(channel, fn as Handler),
    (channel, fn) => senderHandlers.set(channel, fn as Handler)
  )
  await handlers.get(IPC.startRecording)!({ sourceId: 'screen:1:0', tracks: { mic: 'yes', system: true } })
})

const fromRecorder = async (channel: string, ...args: unknown[]) =>
  senderHandlers.get(channel)!(recorder.webContents, ...args)

describe('who may use the data plane', () => {
  it.each(RECORDER_ONLY)('refuses %s from any other window, touching nothing', async (channel) => {
    await expect(async () => senderHandlers.get(channel)!({ id: 99 }, 'rec-1', new Uint8Array([1]))).rejects.toThrow(
      'not permitted'
    )
    for (const fn of Object.values(h.store)) expect(fn).not.toHaveBeenCalled()
    expect(h.save).not.toHaveBeenCalled()
    expect(armed).not.toHaveBeenCalled()
  })
})

describe('what a start request may say', () => {
  it('enables a track only for a real true', () => {
    expect(recorder.webContents.send).toHaveBeenCalledWith(IPC.recordRequest, {
      sourceId: 'screen:1:0',
      tracks: { system: true, mic: false, camera: false },
      countdown: false
    })
  })

  it.each([undefined, {}, { sourceId: '' }, { sourceId: 'x'.repeat(513) }, { sourceId: 7 }])(
    'refuses %j',
    async (bad) => {
      await expect(async () => handlers.get(IPC.startRecording)!(bad)).rejects.toThrow('capture source')
    }
  )

  it('refuses a second recording while one is running, and an unknown command', async () => {
    await fromRecorder(IPC.publishRecordingStatus, { phase: 'recording' })
    await expect(async () => handlers.get(IPC.startRecording)!({ sourceId: 'a' })).rejects.toThrow('already in progress')
    await expect(async () => handlers.get(IPC.recordCommand)!('format-disk')).rejects.toThrow('unknown')
  })
})

describe('what the recorder may send', () => {
  it('has its payloads type-checked before they reach disk', async () => {
    await expect(fromRecorder(IPC.recordChunk, 7, new Uint8Array(1))).rejects.toThrow('invalid recording id')
    await expect(fromRecorder(IPC.recordChunk, 'rec-1', 'text')).rejects.toThrow('byte array')
    await expect(fromRecorder(IPC.beginRecording, {})).rejects.toThrow('mime type')
    await expect(fromRecorder(IPC.beginRecording, { mimeType: 'v'.repeat(201) })).rejects.toThrow('mime type')
    await expect(fromRecorder(IPC.prepareRecording, '', true)).rejects.toThrow('capture source')
    expect(h.store.appendChunk).not.toHaveBeenCalled()
    expect(h.store.begin).not.toHaveBeenCalled()
  })

  it('has numbers in a status clamped and unknown values replaced', async () => {
    await fromRecorder(IPC.publishRecordingStatus, {
      phase: 'exploding',
      elapsedMs: -4,
      countdown: 1e9,
      chapters: Number.NaN,
      tracks: [{ kind: 'keyboard', level: 7, enabled: 'yes', error: 'e'.repeat(900) }, ...Array(20).fill(null)],
      container: 'exe'
    })
    const status = await handlers.get(IPC.getRecordingStatus)!()
    expect(status).toMatchObject({ phase: 'idle', elapsedMs: 0, countdown: 10, chapters: 0, container: null })
    expect(status.tracks).toHaveLength(8)
    expect(status.tracks[0]).toMatchObject({ kind: 'screen', level: 1, enabled: false })
    expect(status.tracks[0].error).toHaveLength(500)
  })
})

describe('finalizing', () => {
  it('commits only after the library owns the file, then announces it', async () => {
    const order: string[] = []
    h.save.mockImplementationOnce(async (args) => (order.push('save'), { id: 'item-1', ...args }))
    h.store.commit.mockImplementationOnce(async () => void order.push('commit'))
    h.store.discard.mockImplementationOnce(async () => void order.push('discard'))

    await fromRecorder(IPC.finalizeRecording, { recordingId: 'rec-1', width: 0, height: 0, durationMs: 1500 })
    expect(order).toEqual(['save', 'commit', 'discard'])
    expect(h.save).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'video', width: 800, height: 600, durationMs: 1500, chapters: [5] })
    )
    expect(h.broadcasts.map(([c]) => c)).toContain(IPC.recordingFinished)
  })

  it('leaves the recording recoverable when the library could not take it', async () => {
    h.save.mockRejectedValueOnce(new Error('ENOSPC'))
    await expect(fromRecorder(IPC.finalizeRecording, { recordingId: 'rec-1' })).rejects.toThrow('ENOSPC')
    expect(h.store.commit).not.toHaveBeenCalled()
    expect(h.store.discard).not.toHaveBeenCalled()
  })

  it('discards an empty recording and says why', async () => {
    h.store.close.mockResolvedValue({ bytes: 0 })
    await expect(fromRecorder(IPC.finalizeRecording, { recordingId: 'rec-1' })).rejects.toThrow('before any video')
    expect(h.store.discard).toHaveBeenCalledWith('rec-1')
    expect(h.save).not.toHaveBeenCalled()
  })
})

describe('a failure reported by the recorder', () => {
  it('is broadcast once per attempt and ends the capture', async () => {
    await fromRecorder(IPC.reportRecordingFailure, 'encoder died')
    await fromRecorder(IPC.reportRecordingFailure, 'encoder died')
    expect(h.broadcasts.filter(([c]) => c === IPC.recordingFailed)).toEqual([[IPC.recordingFailed, 'encoder died']])
    const stops = recorder.webContents.send.mock.calls.filter((c: unknown[]) => c[1] === 'stop')
    expect(stops).toHaveLength(1)
  })
})

describe('crash recovery', () => {
  const found = {
    id: 'rec-9',
    mediaPath: '/tmp/rec9.webm',
    size: 4096,
    estimatedDurationMs: 2000,
    manifest: { startedAt: '2026-01-02T03:04:05.000Z', container: 'webm', width: 1, height: 2, chapters: [] }
  }

  it('adopts the file into the library as a recovered recording', async () => {
    h.store.findRecoverable.mockResolvedValue([found])
    await expect(handlers.get(IPC.listRecoverableRecordings)!()).resolves.toEqual([
      expect.objectContaining({ id: 'rec-9', size: 4096, container: 'webm' })
    ])
    await handlers.get(IPC.recoverRecording)!('rec-9')
    expect(h.save).toHaveBeenCalledWith(
      expect.objectContaining({ recovered: true, adoptFile: '/tmp/rec9.webm', name: 'Recovered recording 2026-01-02 03-04-05' })
    )
    expect(h.store.commit).toHaveBeenCalledWith('rec-9')
  })

  it('refuses an id that is not on offer, or not a string', async () => {
    await expect(handlers.get(IPC.recoverRecording)!('nope')).rejects.toThrow('no longer available')
    await expect(async () => handlers.get(IPC.recoverRecording)!({})).rejects.toThrow('invalid recording id')
    await expect(async () => handlers.get(IPC.discardRecoverableRecording)!(1)).rejects.toThrow('invalid recording id')
    expect(h.store.discard).not.toHaveBeenCalled()
  })
})
