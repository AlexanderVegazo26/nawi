/**
 * Roadmap DT1f / D1: the browser's own DevTools against a run's page, instead of re-building its panels.
 *
 * A run with `devtools` keeps its page open when it ends and answers with the DevTools front-end URL for it. The URL
 * points at the front end the browser itself serves on its debug port (`/devtools/inspector.html`), never at the
 * hosted copy that `/json/list`'s `devtoolsFrontendUrl` names (that one loads from the network, FR-SEC.1). The
 * browser only lets a front end served from its own origin open the page's socket, so the page and the socket must
 * use the same host:port, which is why both come from the one socket URL the run dialed.
 */

/** The bundled DevTools front end for one page target, served by the browser whose socket the run dialed. */
export function devtoolsFrontendUrl(browserSocketUrl: string, targetId: string): string {
  const { host } = new URL(browserSocketUrl)
  if (!host) throw new Error(`no host in the browser socket URL "${browserSocketUrl}"`)
  if (!/^[A-Za-z0-9_-]+$/.test(targetId)) throw new Error(`unexpected page target id "${targetId}"`)
  return `http://${host}/devtools/inspector.html?ws=${host}/devtools/page/${targetId}`
}

/** A browser Nawi launched for a run and left open with DevTools. */
export interface KeptBrowser {
  /** Kills the browser and removes its throwaway profile. Never throws. */
  close(): Promise<void>
  /** Resolves once the browser process has exited, whoever closed it. */
  exited: Promise<void>
  /** Its throwaway profile directory, removed by close(). */
  userDataDir: string
}

/** How many kept browsers may stay open at once; keeping one more closes the oldest. */
export const MAX_KEPT_BROWSERS = 3

/**
 * The launched browsers runs left open for DevTools. Bounded, so repeated runs cannot pile up browsers, and closed
 * all together when the app quits. A browser whose process ends (the user closed it) leaves the list by itself. On
 * macOS closing the last window does not end the browser: it stays listed until the user quits it, Nawi quits, or a
 * newer kept browser pushes it out.
 */
export class KeptBrowsers {
  private readonly open: KeptBrowser[] = []

  constructor(private readonly max = MAX_KEPT_BROWSERS) {}

  get size(): number {
    return this.open.length
  }

  /** The profile directories of the browsers still kept. */
  get userDataDirs(): string[] {
    return this.open.map((b) => b.userDataDir)
  }

  /** Keeps `browser` open; closes the oldest kept ones beyond the limit. */
  keep(browser: KeptBrowser): void {
    this.open.push(browser)
    void browser.exited.then(() => this.drop(browser))
    while (this.open.length > this.max) {
      const oldest = this.open.shift()
      void oldest?.close()
    }
  }

  /** Closes every kept browser (app quit). */
  async closeAll(): Promise<void> {
    const all = this.open.splice(0)
    await Promise.all(all.map((b) => b.close()))
  }

  private drop(browser: KeptBrowser): void {
    const i = this.open.indexOf(browser)
    if (i >= 0) this.open.splice(i, 1)
  }
}

/** The app's list: runs add to it, quitting closes it. */
export const keptBrowsers = new KeptBrowsers()
