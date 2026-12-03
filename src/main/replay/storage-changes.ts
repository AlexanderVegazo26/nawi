/**
 * Roadmap DT1d (part 1): which cookies and web storage keys each step added, changed or removed.
 *
 * - **localStorage / sessionStorage**: the browser's own storage events for the page (`DOMStorage` domain, the one the
 *   Application panel uses), filed under the step running when they arrive. A write a step makes after it returned but
 *   before the next step began stays on that step; one that lands later is counted on the step running then.
 * - **cookies**: the browser's cookie jar is read when each step begins and once after the last step (like the DOM
 *   counts, roadmap DT1c), and the difference since the previous read belongs to the step that was running. So cookies
 *   from a response, from `document.cookie` and from expiry all show up, whichever way they were set. The jar is read
 *   once before the target opens, so cookies a reused browser already had are never reported as added. Only cookies of
 *   hosts the run's page (or its frames) loaded are reported: another site's cookie changing meanwhile is not this
 *   flow's doing (the site a reused tab showed before the run counts only until the run's first page loads). The
 *   whole jar is read (`Storage.getCookies`); a browser without it gets no cookie changes rather than per-page reads,
 *   which would turn every navigation into cookies "added" and "removed". After two reads in a row that took longer
 *   than READ_MS (a huge reused profile) the run stops reading the jar, so steps are not held up for nothing.
 *
 * Values never leave this module: a cookie's value is kept only as a SHA-256 in memory, to tell "changed" from
 * "unchanged", and a storage event's value is dropped on arrival. Names and keys can still carry a secret (a key named
 * after a token), so each passes the same scrub as the rest of the run's evidence (`scrub`: the run's secret values,
 * the Tier B pattern scan and the workspace's rules) before it is kept.
 *
 * Within a step, changes to one key collapse into what the step did overall: added then changed is `added`, added then
 * removed is nothing, removed then added again is `changed`. Keys are told apart by their real identity (a cookie's
 * name, domain, path and partition; a storage area's origin and key), before scrubbing, so two keys that read the same
 * once scrubbed stay two. A cleared storage area (`localStorage.clear()`) is one `cleared` entry that replaces the
 * step's earlier changes to that area. Each step keeps at most MAX_STORAGE_CHANGES_PER_STEP keys and counts the other
 * keys that changed (a key whose changes cancel out is not counted).
 *
 * Best effort and never into the run's result: a browser that refuses the domain or a cookie read that takes longer
 * than READ_MS leaves the step without these changes (a late cookie read's changes go to the next read).
 */

import { createHash } from 'node:crypto'
import type { ReplayClient } from './replay'

export type StorageArea = 'cookie' | 'local' | 'session'
export type StorageChangeKind = 'added' | 'changed' | 'removed' | 'cleared'

/** One key a step changed. Never a value. */
export interface StorageChange {
  area: StorageArea
  change: StorageChangeKind
  /** The cookie's name or the storage key; absent for `cleared` (every key of that storage area went). */
  name?: string
  /** A cookie's domain and path (`example.com/`), a storage area's origin (`https://example.com`). Scrubbed. */
  where: string
}

/** What one step changed (see StorageChangeTracker.forStep). */
export interface StepStorageChanges {
  changes: StorageChange[]
  /** Keys past MAX_STORAGE_CHANGES_PER_STEP, counted but not kept. */
  dropped?: number
}

export const MAX_STORAGE_CHANGES_PER_STEP = 20
/** A name or a place, after scrubbing. */
const MAX_NAME_CHARS = 200
/** How long one cookie read may take before it is left to the next one. */
const READ_MS = 500
/** How long enabling the storage events and the first cookie read may take before the run goes on without them. */
const START_MS = 1_000
/** Hosts the run's page loaded, for the cookie filter; past this, new hosts are not added (their cookies not reported). */
const MAX_HOSTS = 100

/** `promise`'s value, or undefined once `ms` passed (the promise is left to settle on its own). Never rejects. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise.catch(() => undefined),
    new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)))
  ]).finally(() => clearTimeout(timer))
}

type Event = { method: string; params: Record<string, unknown>; sessionId?: string }

/** A cookie as the jar holds it: identity parts and a hash of its value. */
interface JarCookie {
  name: string
  domain: string
  path: string
  hash: string
}

/** The jar by cookie identity (name, domain, path, partition). */
type Jar = Map<string, JarCookie>

/** The cookies of a `Storage.getCookies` / `Network.getCookies` answer, or undefined when it is not one. */
export function parseJar(answer: unknown): Jar | undefined {
  const list = (answer as { cookies?: unknown } | undefined)?.cookies
  if (!Array.isArray(list)) return undefined
  const jar: Jar = new Map()
  for (const c of list as Array<Record<string, unknown>>) {
    if (typeof c?.name !== 'string' || typeof c.domain !== 'string' || typeof c.path !== 'string') continue
    const value = typeof c.value === 'string' ? c.value : ''
    const partition = c.partitionKey === undefined ? '' : JSON.stringify(c.partitionKey)
    jar.set(`${c.name}\t${c.domain}\t${c.path}\t${partition}`, {
      name: c.name,
      domain: c.domain,
      path: c.path,
      hash: createHash('sha256').update(value).digest('base64')
    })
  }
  return jar
}

/** RFC 6265 domain match: the cookie's domain (a leading dot ignored) is the host or a parent of it. */
export function cookieMatchesHost(domain: string, host: string): boolean {
  const d = domain.replace(/^\./, '').toLowerCase()
  const h = host.toLowerCase()
  return d !== '' && (h === d || h.endsWith(`.${d}`))
}

/** The host of an http(s) URL, or undefined. */
function hostOf(url: unknown): string | undefined {
  if (typeof url !== 'string' || !/^https?:/i.test(url)) return undefined
  try {
    // An IPv6 host keeps its brackets in URL.hostname; cookies name it without them.
    return new URL(url).hostname.replace(/^\[|\]$/g, '')
  } catch {
    return undefined
  }
}

/** The change of one key so far in a step, combined with a new one (undefined: the two cancel out). */
export function combine(prior: StorageChangeKind | undefined, next: StorageChangeKind): StorageChangeKind | undefined {
  if (prior === undefined || next === 'cleared') return next
  if (prior === 'added') return next === 'removed' ? undefined : 'added'
  if (prior === 'removed') return next === 'removed' ? 'removed' : 'changed'
  return next === 'removed' ? 'removed' : 'changed'
}

/** One step's changes by key identity, in the order keys were first changed. */
class StepChanges {
  readonly byKey = new Map<string, StorageChange>()
  /** Keys past the cap, with their combined change so far (they cancel out like kept ones). */
  private readonly overflow = new Map<string, { group: string; change: StorageChangeKind }>()
  /** The storage area (or cookie) group of each kept key, for `cleared`. */
  private readonly groups = new Map<string, string>()

  get dropped(): number {
    return this.overflow.size
  }

  /**
   * One change. `key` is the key's real identity and `group` its storage area's (both raw, never shown); `make` builds
   * the kept entry from the step's combined change, and is called only when the key is kept.
   */
  note(key: string, group: string, kind: StorageChangeKind, make: (change: StorageChangeKind) => StorageChange): void {
    if (kind === 'cleared') {
      // What the step did to this area before the clear no longer matters: the area is empty now.
      for (const [k, g] of this.groups) {
        if (g !== group) continue
        this.byKey.delete(k)
        this.groups.delete(k)
      }
      for (const [k, o] of this.overflow) if (o.group === group) this.overflow.delete(k)
      key = `${group}\tcleared`
    }
    const kept = this.byKey.get(key)
    const over = this.overflow.get(key)
    const change = kind === 'cleared' ? 'cleared' : combine(kept?.change ?? over?.change, kind)
    if (change === undefined) {
      this.byKey.delete(key)
      this.groups.delete(key)
      this.overflow.delete(key)
    } else if (kept) kept.change = change
    else if (over) over.change = change
    else if (this.byKey.size >= MAX_STORAGE_CHANGES_PER_STEP) this.overflow.set(key, { group, change })
    else {
      this.byKey.set(key, make(change))
      this.groups.set(key, group)
    }
  }
}

export class StorageChangeTracker {
  private readonly offs: Array<() => void> = []
  /** The step running now (-1 = opening the target). */
  private current = -1
  private readonly byStep = new Map<number, StepChanges>()
  /** The jar as last read; undefined until a read answered. */
  private jar: Jar | undefined
  /** Hosts the run's page and its frames loaded. */
  private readonly hosts = new Set<string>()
  /** The host the tab showed before the run (from the frame tree), dropped once the run's first page loads. */
  private seeded: string | undefined
  /** No cookie reads any more: the browser has no `Storage.getCookies`, or reads kept timing out. */
  private cookiesOff = false
  /** Cookie reads in a row that took longer than READ_MS. */
  private slowReads = 0
  private storageEnabled = false
  private stopped = false

  constructor(
    private readonly client: ReplayClient,
    private readonly sessionId: string | undefined,
    /** Scrubs a name or a place before it is kept (secret values, Tier B patterns, workspace rules). */
    private readonly scrub: (text: string) => string
  ) {}

  /** Subscribes, enables the storage events and reads the jar before the target opens. Never throws or waits past START_MS. */
  async start(): Promise<void> {
    await within(this.install(), START_MS)
  }

  private async install(): Promise<void> {
    const on = this.client.on?.bind(this.client)
    if (!on) return
    const mine = (listener: (params: Record<string, unknown>) => void) => (event: Event) => {
      if (this.stopped || event.sessionId !== this.sessionId) return
      try {
        listener(event.params)
      } catch {
        // Never into the CDP read loop.
      }
    }
    this.offs.push(
      on('DOMStorage.domStorageItemAdded', mine((p) => this.onItem(p, 'added'))),
      on('DOMStorage.domStorageItemUpdated', mine((p) => this.onItem(p, 'changed'))),
      on('DOMStorage.domStorageItemRemoved', mine((p) => this.onItem(p, 'removed'))),
      on('DOMStorage.domStorageItemsCleared', mine((p) => this.onItem(p, 'cleared'))),
      on('Page.frameNavigated', mine((p) => this.onFrameNavigated(p.frame as { parentId?: unknown; url?: unknown } | undefined)))
    )
    const send = (method: string): Promise<unknown> => this.client.send(method, {}, this.sessionId)
    await Promise.all([
      send('DOMStorage.enable').then(
        () => {
          // start() gave up and the run already stopped: leave the domain as it was.
          if (this.stopped) void send('DOMStorage.disable').catch(() => undefined)
          else this.storageEnabled = true
        },
        () => undefined
      ),
      send('Page.getFrameTree').then(
        (tree) => this.seed((tree as { frameTree?: { frame?: { url?: unknown } } } | undefined)?.frameTree?.frame?.url),
        () => undefined
      ),
      this.readJar()
    ])
  }

  /** Step `index` begins: what the jar changed since the last read belongs to the step before it. */
  async beginStep(index: number): Promise<void> {
    await this.readJar()
    this.current = index
  }

  /** After the last step (and its settle): the last read, filed under the last step. */
  async finish(): Promise<void> {
    await this.readJar()
  }

  /** Stops listening and turns the storage events off again. Never throws; waits READ_MS at most. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    for (const off of this.offs) off()
    this.offs.length = 0
    if (this.storageEnabled) await within(this.client.send('DOMStorage.disable', {}, this.sessionId), READ_MS)
  }

  /** What step `index` changed (-1: while the target was opening); undefined when nothing. */
  forStep(index: number): StepStorageChanges | undefined {
    const s = this.byStep.get(index)
    if (!s || (s.byKey.size === 0 && s.dropped === 0)) return undefined
    return { changes: [...s.byKey.values()], ...(s.dropped > 0 ? { dropped: s.dropped } : {}) }
  }

  private step(): StepChanges {
    let s = this.byStep.get(this.current)
    if (!s) {
      s = new StepChanges()
      this.byStep.set(this.current, s)
    }
    return s
  }

  private clean(text: string): string {
    const scrubbed = this.scrub(text)
    return scrubbed.length > MAX_NAME_CHARS ? `${scrubbed.slice(0, MAX_NAME_CHARS)}…` : scrubbed
  }

  private noteHost(url: unknown): void {
    const host = hostOf(url)
    if (host !== undefined && this.hosts.size < MAX_HOSTS) this.hosts.add(host)
  }

  /** The page the tab shows before the run: its host counts until the run's first page loads (a flow may run on it). */
  private seed(url: unknown): void {
    const host = hostOf(url)
    if (host === undefined || this.hosts.has(host)) return
    this.seeded = host
    this.noteHost(url)
  }

  private onFrameNavigated(frame: { parentId?: unknown; url?: unknown } | undefined): void {
    if (!frame) return
    if (frame.parentId === undefined && this.seeded !== undefined) {
      // The run's own first page replaces the one the tab showed before (a previous flow's site is not this run's).
      this.hosts.delete(this.seeded)
      this.seeded = undefined
    }
    this.noteHost(frame.url)
  }

  private onItem(p: Record<string, unknown>, kind: StorageChangeKind): void {
    const id = p.storageId as { securityOrigin?: unknown; storageKey?: unknown; isLocalStorage?: unknown } | undefined
    if (!id || typeof id.isLocalStorage !== 'boolean') return
    const origin = typeof id.securityOrigin === 'string' && id.securityOrigin !== '' ? id.securityOrigin : id.storageKey
    if (typeof origin !== 'string') return
    if (kind !== 'cleared' && typeof p.key !== 'string') return
    // p.newValue / p.oldValue are never read.
    const area: StorageArea = id.isLocalStorage ? 'local' : 'session'
    const group = `${area}\t${origin}`
    // `key\t` keeps an item named "cleared" apart from the area's own clear entry.
    const key = kind === 'cleared' ? group : `${group}\tkey\t${p.key as string}`
    this.step().note(key, group, kind, (change) => ({
      area,
      change,
      ...(kind === 'cleared' ? {} : { name: this.clean(p.key as string) }),
      where: this.clean(origin)
    }))
  }

  /**
   * Reads the jar and files what changed since the last read under the current step. The jar is the browser's whole
   * jar (`Storage.getCookies`), filtered to the run's hosts only when reporting.
   */
  private async readJar(): Promise<void> {
    if (this.stopped || this.cookiesOff) return
    const missing = Symbol('missing')
    const answer = await within(
      this.client.send('Storage.getCookies', {}, this.sessionId).catch(() => missing),
      READ_MS
    )
    if (answer === missing) {
      this.cookiesOff = true
      return
    }
    if (answer === undefined) {
      if (++this.slowReads >= 2) this.cookiesOff = true
      return
    }
    this.slowReads = 0
    const jar = parseJar(answer)
    if (!jar || this.stopped) return
    const prior = this.jar
    this.jar = jar
    // The first answer is the starting point: what was there before is nobody's change.
    if (!prior) return
    const ours = (c: JarCookie): boolean => [...this.hosts].some((h) => cookieMatchesHost(c.domain, h))
    const note = (key: string, c: JarCookie, kind: StorageChangeKind): void => {
      if (!ours(c)) return
      this.step().note(`cookie\t${key}`, 'cookie', kind, (change) => ({
        area: 'cookie',
        change,
        name: this.clean(c.name),
        where: this.clean(`${c.domain.replace(/^\./, '')}${c.path}`)
      }))
    }
    for (const [key, c] of jar) {
      const was = prior.get(key)
      if (!was) note(key, c, 'added')
      else if (was.hash !== c.hash) note(key, c, 'changed')
    }
    for (const [key, c] of prior) if (!jar.has(key)) note(key, c, 'removed')
  }
}
