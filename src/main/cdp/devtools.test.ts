import { describe, expect, it } from 'vitest'
import { KeptBrowsers, devtoolsFrontendUrl, type KeptBrowser } from './devtools'

describe('devtoolsFrontendUrl (roadmap DT1f)', () => {
  it('points at the front end the browser serves on the socket\'s own host:port', () => {
    expect(devtoolsFrontendUrl('ws://127.0.0.1:41234/devtools/browser/abc-1', 'ABCDEF0123')).toBe(
      'http://127.0.0.1:41234/devtools/inspector.html?ws=127.0.0.1:41234/devtools/page/ABCDEF0123'
    )
  })

  it('keeps an IPv6 loopback host bracketed in both halves', () => {
    expect(devtoolsFrontendUrl('ws://[::1]:9222/devtools/browser/x', 'T1')).toBe(
      'http://[::1]:9222/devtools/inspector.html?ws=[::1]:9222/devtools/page/T1'
    )
  })

  it('refuses a target id that could change the URL (path or query characters)', () => {
    for (const id of ['../browser/x', 'a?b', 'a&ws=evil:1', '']) {
      expect(() => devtoolsFrontendUrl('ws://127.0.0.1:1/devtools/browser/x', id), `target id ${JSON.stringify(id)}`).toThrow(/target id/)
    }
  })
})

/** A kept browser whose close() and exit the test drives. */
function fakeBrowser(name: string, log: string[]): KeptBrowser & { exit(): void } {
  let exit!: () => void
  const exited = new Promise<void>((resolve) => (exit = resolve))
  return {
    userDataDir: `/tmp/nawi-cdp-${name}`,
    exited,
    exit,
    async close() {
      log.push(`close ${name}`)
      exit()
    }
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('KeptBrowsers', () => {
  it('closes the oldest kept browser once more than the limit are kept', async () => {
    const log: string[] = []
    const kept = new KeptBrowsers(2)
    for (const name of ['a', 'b', 'c']) kept.keep(fakeBrowser(name, log))
    await settle()
    expect(log, 'only the oldest is closed').toEqual(['close a'])
    expect(kept.size).toBe(2)
  })

  it('forgets a browser the user closed, so closeAll does not touch it again', async () => {
    const log: string[] = []
    const kept = new KeptBrowsers(3)
    const a = fakeBrowser('a', log)
    kept.keep(a)
    kept.keep(fakeBrowser('b', log))
    a.exit()
    await settle()
    expect(kept.size, 'the exited browser left the list').toBe(1)
    await kept.closeAll()
    expect(log, 'closeAll closed only the one still open').toEqual(['close b'])
    expect(kept.size).toBe(0)
  })

  it('closeAll is safe to call twice (quit is held and fires again)', async () => {
    const log: string[] = []
    const kept = new KeptBrowsers()
    kept.keep(fakeBrowser('a', log))
    await kept.closeAll()
    await kept.closeAll()
    expect(log).toEqual(['close a'])
  })
})
