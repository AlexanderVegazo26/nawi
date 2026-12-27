import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'

/**
 * The preload bridge is the whole privileged surface of the renderer, so it is pinned here by name: adding,
 * removing or re-routing a method must show up in this file (README, "Security posture").
 */

const electron = vi.hoisted(() => ({
  exposed: new Map<string, Record<string, any>>(),
  invoke: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
  send: vi.fn(),
  on: new Map<string, Set<(...a: unknown[]) => void>>(),
  pathThrows: false
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: Record<string, any>) => electron.exposed.set(key, api) },
  ipcRenderer: {
    invoke: electron.invoke,
    send: electron.send,
    on: (c: string, fn: (...a: unknown[]) => void) => electron.on.set(c, (electron.on.get(c) ?? new Set()).add(fn)),
    removeListener: (c: string, fn: (...a: unknown[]) => void) => electron.on.get(c)?.delete(fn)
  },
  webUtils: {
    getPathForFile: () => {
      if (electron.pathThrows) throw new Error('not a file')
      return '/home/u/a.apk'
    }
  }
}))

/** method -> channel, for every request/response method. */
const INVOKES: Record<string, string> = {
  listSources: IPC.listSources,
  listDisplays: IPC.listDisplays,
  captureFullscreen: IPC.captureFullscreen,
  captureWindow: IPC.captureWindow,
  beginRegion: IPC.beginRegion,
  overlayInit: IPC.overlayInit,
  startRecording: IPC.startRecording,
  sendRecordCommand: IPC.recordCommand,
  getRecordingStatus: IPC.getRecordingStatus,
  listAudioInputs: IPC.listAudioInputs,
  moveHud: IPC.moveHud,
  prepareRecording: IPC.prepareRecording,
  beginRecording: IPC.beginRecording,
  appendRecordingChunk: IPC.recordChunk,
  markChapter: IPC.markChapter,
  finalizeRecording: IPC.finalizeRecording,
  abortRecording: IPC.abortRecording,
  publishRecordingStatus: IPC.publishRecordingStatus,
  reportRecordingFailure: IPC.reportRecordingFailure,
  listRecoverableRecordings: IPC.listRecoverableRecordings,
  recoverRecording: IPC.recoverRecording,
  discardRecoverableRecording: IPC.discardRecoverableRecording,
  listLibrary: IPC.listLibrary,
  deleteLibraryItem: IPC.deleteLibraryItem,
  restoreLibraryItem: IPC.restoreLibraryItem,
  renameLibraryItem: IPC.renameLibraryItem,
  saveAnnotations: IPC.saveAnnotations,
  readItemBytes: IPC.readItemBytes,
  exportAs: IPC.exportAs,
  exportOriginal: IPC.exportOriginal,
  copyImageToClipboard: IPC.copyImageToClipboard,
  revealInFolder: IPC.revealInFolder,
  getSettings: IPC.getSettings,
  updateSettings: IPC.updateSettings,
  getAgentAccess: IPC.getAgentAccess,
  setAgentAccessPaused: IPC.setAgentAccess,
  getScreenPermission: IPC.getScreenPermission,
  openScreenSettings: IPC.openScreenSettings,
  relaunchApp: IPC.relaunchApp,
  getDiskPressure: IPC.getDiskPressure,
  openApk: IPC.openApk,
  cancelMobileOpen: IPC.cancelMobileOpen,
  getMobileScreen: IPC.getMobileScreen
}

const SUBSCRIPTIONS: Record<string, string> = {
  onRecordingStatus: IPC.recordingStatus,
  onRecordingFinished: IPC.recordingFinished,
  onRecordingFailed: IPC.recordingFailed,
  onRecordCommand: IPC.recordDispatch,
  onRecordRequest: IPC.recordRequest,
  onSettingsChanged: IPC.settingsChanged,
  onAgentAccessChanged: IPC.agentAccessChanged,
  onMobileProgress: IPC.mobileProgress,
  onShortcut: IPC.shortcut,
  onCloseRequested: IPC.closeRequested
}

/** Fire-and-forget messages, and the one method that never leaves the preload. */
const OTHERS = ['commitRegion', 'cancelRegion', 'setUnsavedChanges', 'confirmWindowClose', 'pathForFile']

let api: Record<string, any>

beforeAll(async () => {
  await import('./index')
  api = electron.exposed.get('api')!
})
beforeEach(() => {
  electron.invoke.mockClear()
  electron.send.mockClear()
  electron.pathThrows = false
})

describe('preload bridge', () => {
  it('exposes exactly one object, with exactly these methods', () => {
    expect([...electron.exposed.keys()]).toEqual(['api'])
    expect(Object.keys(api).sort()).toEqual(
      [...Object.keys(INVOKES), ...Object.keys(SUBSCRIPTIONS), ...OTHERS].sort()
    )
    expect(Object.values(api).every((v) => typeof v === 'function')).toBe(true)
  })

  it.each(Object.entries(INVOKES))('%s invokes %s with its own arguments only', async (method, channel) => {
    await api[method]('a', 'b')
    expect(electron.invoke).toHaveBeenCalledTimes(1)
    const [used, ...args] = electron.invoke.mock.calls[0]
    expect(used).toBe(channel)
    expect(args.length).toBeLessThanOrEqual(2)
    expect(args).toEqual(['a', 'b'].slice(0, args.length))
  })

  it.each(Object.entries(SUBSCRIPTIONS))('%s never hands the IPC event to the page', (method, channel) => {
    const cb = vi.fn()
    const off = api[method](cb)
    const event = { sender: 'a live IPC handle' }
    for (const listener of electron.on.get(channel)!) listener(event, 'payload')
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb.mock.calls[0]).not.toContain(event)

    off()
    expect(electron.on.get(channel)!.size).toBe(0)
  })

  it('sends one-way messages on their channels, coercing the unsaved flag to a real boolean', () => {
    api.commitRegion(2, { x: 1 })
    api.cancelRegion()
    api.confirmWindowClose()
    api.setUnsavedChanges('yes')
    api.setUnsavedChanges(true)
    expect(electron.send.mock.calls).toEqual([
      [IPC.commitRegion, 2, { x: 1 }],
      [IPC.cancelRegion],
      [IPC.confirmClose],
      [IPC.editorUnsaved, false],
      [IPC.editorUnsaved, true]
    ])
  })

  it('answers an empty path for a File that has none on disk', () => {
    expect(api.pathForFile({})).toBe('/home/u/a.apk')
    electron.pathThrows = true
    expect(api.pathForFile({})).toBe('')
  })
})
