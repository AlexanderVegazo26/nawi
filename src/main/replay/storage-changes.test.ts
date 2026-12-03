import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_STORAGE_CHANGES_PER_STEP,
  StorageChangeTracker,
  combine,
  cookieMatchesHost,
  parseJar,
  type StorageChange
} from './storage-changes'

type Listener = (event: { method: string; params: Record<string, unknown>; sessionId?: string }) => void

const SESSION = 'S1'
const ORIGIN = 'https://shop.example'

/** A cookie as CDP lists it. */
const cookie = (name: string, value: string, domain = 'shop.example', path = '/') => ({ name, value, domain, path, size: 1 })

/** A CDP client double: answers cookie reads from a queue (the last answer repeats), records commands. */
class FakeClient {
  readonly sent: Array<{ method: string; params: Record<string, unknown> }> = []
  /** What each cookie read answers, in order; a function may never settle. */
  readonly jars: Array<unknown[] | (() => Promise<unknown>)> = []
  private lastJar: unknown[] = []
  /** `Storage.getCookies` is missing (an older browser): reads fall back to `Network.getCookies`. */
  noStorageDomain = false
  /** `DOMStorage.enable` is refused. */
  refuseDomStorage = false
  frameUrl = `${ORIGIN}/`
  private readonly listeners = new Map<string, Set<Listener>>()

  async send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.sent.push({ method, params })
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN', url: this.frameUrl } } } as T
    if (method === 'DOMStorage.enable' && this.refuseDomStorage) throw new Error("'DOMStorage.enable' wasn't found")
    if (method === 'Storage.getCookies' && this.noStorageDomain) throw new Error("'Storage.getCookies' wasn't found")
    if (method === 'Storage.getCookies' || method === 'Network.getCookies') {
      const next = this.jars.shift()
      if (typeof next === 'function') return (await next()) as T
      if (next) this.lastJar = next
      return { cookies: this.lastJar } as T
    }
    return {} as T
  }

  on(method: string, listener: Listener): () => void {
    let set = this.listeners.get(method)
    if (!set) this.listeners.set(method, (set = new Set()))
    set.add(listener)
    return () => set.delete(listener)
  }

  emit(method: string, params: Record<string, unknown>, sessionId: string = SESSION): void {
    for (const l of this.listeners.get(method) ?? []) l({ method, params, sessionId })
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0)
  }

  /** A storage event of the page, as Chromium sends it. */
  item(kind: 'Added' | 'Updated' | 'Removed' | 'sCleared', key: string | undefined, local = true, origin = ORIGIN): void {
    const params: Record<string, unknown> = {
      storageId: { securityOrigin: origin, storageKey: `${origin}/`, isLocalStorage: local },
      ...(key !== undefined ? { key } : {}),
      ...(kind === 'Added' || kind === 'Updated' ? { newValue: `value-of-${key}` } : {}),
      ...(kind === 'Updated' ? { oldValue: `old-of-${key}` } : {})
    }
    this.emit(`DOMStorage.domStorageItem${kind}`, params)
  }
}

async function tracker(client = new FakeClient(), scrub: (t: string) => string = (t) => t) {
  const storage = new StorageChangeTracker(client, SESSION, scrub)
  await storage.start()
  return { client, storage }
}

const view = (list: StorageChange[] | undefined): string[] =>
  (list ?? []).map((c) => `${c.area} ${c.change} ${c.name ?? '*'} @ ${c.where}`)

describe('StorageChangeTracker (roadmap DT1d)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('enables the storage events and reads the cookie jar once before the target opens', async () => {
    const { client } = await tracker()
    const methods = client.sent.map((c) => c.method)
    expect(methods, 'start enables DOMStorage and takes the starting jar').toEqual(
      expect.arrayContaining(['DOMStorage.enable', 'Page.getFrameTree', 'Storage.getCookies'])
    )
  })

  it('files localStorage and sessionStorage changes under the step running when they arrive, with no value anywhere', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    client.item('Added', 'cart')
    client.item('Added', 'tab', false)
    await storage.beginStep(1)
    client.item('Updated', 'cart')
    client.item('Removed', 'tab', false)
    await storage.finish()

    expect(view(storage.forStep(0)?.changes)).toEqual([
      `local added cart @ ${ORIGIN}`,
      `session added tab @ ${ORIGIN}`
    ])
    expect(view(storage.forStep(1)?.changes)).toEqual([`local changed cart @ ${ORIGIN}`, `session removed tab @ ${ORIGIN}`])
    const all = JSON.stringify([storage.forStep(0), storage.forStep(1)])
    expect(all, 'event values must never be kept').not.toMatch(/value-of|old-of/)
  })

  it('collapses one key\'s changes within a step into what the step did overall', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    client.item('Added', 'a')
    client.item('Updated', 'a') // added + changed = added
    client.item('Added', 'gone')
    client.item('Removed', 'gone') // added + removed = nothing
    client.item('Removed', 'back')
    client.item('Added', 'back') // removed + added = changed
    client.item('Updated', 'x')
    client.item('Removed', 'x') // changed + removed = removed
    expect(view(storage.forStep(0)?.changes)).toEqual([
      `local added a @ ${ORIGIN}`,
      `local changed back @ ${ORIGIN}`,
      `local removed x @ ${ORIGIN}`
    ])
  })

  it('records a cleared area once, replacing what the step did to that area before', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    client.item('Added', 'a')
    client.item('Added', 's', false)
    client.item('sCleared', undefined)
    client.item('Added', 'after')
    expect(view(storage.forStep(0)?.changes)).toEqual([
      `session added s @ ${ORIGIN}`,
      `local cleared * @ ${ORIGIN}`,
      `local added after @ ${ORIGIN}`
    ])
  })

  it('reports cookies added, changed and removed between reads, under the step that ran, never their values', async () => {
    const client = new FakeClient()
    client.jars.push(
      [cookie('pre', 'x')], // start: the starting point, nobody's change
      [cookie('pre', 'x')], // step 0 begins: nothing happened while opening
      [cookie('pre', 'x'), cookie('sid', 's3cr3t-value')], // step 1 begins: step 0 logged in
      [cookie('pre', 'y'), cookie('sid', 's3cr3t-value')], // finish: step 1 changed pre
      [cookie('pre', 'y'), cookie('sid', 's3cr3t-value')], // step 2 begins: nothing new
      [cookie('sid', 'other-value')] // finish: step 2 changed sid and removed pre
    )
    const { storage } = await tracker(client)
    await storage.beginStep(0)
    await storage.beginStep(1)
    await storage.finish()
    expect(storage.forStep(-1), 'cookies the browser already had are not added by the run').toBeUndefined()
    expect(view(storage.forStep(0)?.changes)).toEqual(['cookie added sid @ shop.example/'])
    expect(view(storage.forStep(1)?.changes)).toEqual(['cookie changed pre @ shop.example/'])
    await storage.beginStep(2)
    await storage.finish()
    expect(view(storage.forStep(2)?.changes), 'a changed value and a removal both show').toEqual([
      'cookie changed sid @ shop.example/',
      'cookie removed pre @ shop.example/'
    ])
    expect(JSON.stringify([0, 1, 2].map((i) => storage.forStep(i))), 'cookie values never kept').not.toMatch(/s3cr3t|other-value/)
  })

  it('reports only cookies of hosts the run loaded (the frame tree and later navigations, frames included)', async () => {
    const client = new FakeClient()
    client.jars.push(
      [],
      [cookie('a', '1', '.shop.example'), cookie('b', '1', 'other.site'), cookie('c', '1', 'cdn.example')]
    )
    const { storage } = await tracker(client)
    client.emit('Page.frameNavigated', { frame: { id: 'F2', parentId: 'MAIN', url: 'https://cdn.example/widget' } })
    client.emit('Page.frameNavigated', { frame: { id: 'X' , url: 'https://elsewhere.test/' } }, 'OTHER-SESSION')
    await storage.beginStep(0)
    expect(view(storage.forStep(-1)?.changes), 'another site\'s cookie is not this flow\'s doing').toEqual([
      'cookie added a @ shop.example/',
      'cookie added c @ cdn.example/'
    ])
  })

  it('scrubs names and places with the run\'s scrubber before keeping them', async () => {
    const client = new FakeClient()
    client.jars.push([], [cookie('tok_hunter2', '1')])
    const { storage } = await tracker(client, (t) => t.replaceAll('hunter2', '${secret.pw}'))
    client.item('Added', 'key-hunter2')
    await storage.beginStep(0)
    expect(view(storage.forStep(-1)?.changes)).toEqual([
      `local added key-\${secret.pw} @ ${ORIGIN}`,
      'cookie added tok_${secret.pw} @ shop.example/'
    ])
  })

  it('keeps MAX_STORAGE_CHANGES_PER_STEP keys per step and counts the rest', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    for (let i = 0; i < MAX_STORAGE_CHANGES_PER_STEP + 5; i++) client.item('Added', `k${i}`)
    client.item('Updated', 'k0') // a kept key still collapses
    const s = storage.forStep(0)
    expect(s?.changes.length).toBe(MAX_STORAGE_CHANGES_PER_STEP)
    expect(s?.changes[0]).toEqual({ area: 'local', change: 'added', name: 'k0', where: ORIGIN })
    expect(s?.dropped).toBe(5)
  })

  it('reports no cookie changes where Storage.getCookies is missing, never per-page reads, and stops asking', async () => {
    const client = new FakeClient()
    client.noStorageDomain = true
    const { storage } = await tracker(client)
    await storage.beginStep(0)
    client.item('Added', 'still-seen')
    await storage.beginStep(1)
    await storage.finish()
    expect(client.sent.some((c) => c.method === 'Network.getCookies'), 'a per-page read would report navigations as changes').toBe(false)
    expect(client.sent.filter((c) => c.method === 'Storage.getCookies').length, 'asked once').toBe(1)
    expect(view(storage.forStep(0)?.changes), 'storage events still count').toEqual([`local added still-seen @ ${ORIGIN}`])
  })

  it('stops reading the jar after two reads in a row ran past the read budget', async () => {
    vi.useFakeTimers()
    const client = new FakeClient()
    const hang = () => new Promise(() => undefined)
    client.jars.push([], hang, hang, [cookie('sid', '1')])
    const storage = new StorageChangeTracker(client, SESSION, (t) => t)
    await storage.start()
    for (const index of [0, 1, 2]) {
      const begun = storage.beginStep(index)
      await vi.advanceTimersByTimeAsync(600)
      await begun
    }
    expect(client.sent.filter((c) => c.method === 'Storage.getCookies').length, 'start + 2 slow reads, then no more').toBe(3)
  })

  it('a single slow read does not stop the reads', async () => {
    vi.useFakeTimers()
    const client = new FakeClient()
    client.jars.push([], () => new Promise(() => undefined), [], () => new Promise(() => undefined), [cookie('sid', '1')])
    const storage = new StorageChangeTracker(client, SESSION, (t) => t)
    await storage.start()
    for (const index of [0, 1, 2, 3]) {
      const begun = storage.beginStep(index)
      await vi.advanceTimersByTimeAsync(600)
      await begun
    }
    expect(view(storage.forStep(2)?.changes), 'a good read in between resets the count').toEqual(['cookie added sid @ shop.example/'])
  })

  it('counts keys past the cap, not events, and a dropped key that cancels out or is cleared is not counted', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    for (let i = 0; i < MAX_STORAGE_CHANGES_PER_STEP + 5; i++) client.item('Added', `k${i}`)
    for (let i = MAX_STORAGE_CHANGES_PER_STEP; i < MAX_STORAGE_CHANGES_PER_STEP + 3; i++) client.item('Updated', `k${i}`)
    expect(storage.forStep(0)?.dropped, 'a second event for a dropped key is the same key').toBe(5)
    client.item('Removed', `k${MAX_STORAGE_CHANGES_PER_STEP}`)
    expect(storage.forStep(0)?.dropped, 'added then removed: no change').toBe(4)
    client.item('sCleared', undefined)
    expect(storage.forStep(0)?.dropped, 'clearing localStorage leaves nothing of its dropped keys').toBeUndefined()
    client.item('Added', 's', false)
    expect(view(storage.forStep(0)?.changes), 'the clear made room again').toEqual([`local cleared * @ ${ORIGIN}`, `session added s @ ${ORIGIN}`])
  })

  it('tells keys apart by their real identity, not how they read once scrubbed', async () => {
    const client = new FakeClient()
    client.jars.push([cookie('sid', 'a', 'shop.example')], [cookie('sid', 'a', 'shop.example')], [cookie('sid', 'b', '.shop.example')])
    const { storage } = await tracker(client, (t) => t.replace(/one|two/, '${secret.x}'))
    await storage.beginStep(0)
    client.item('Added', 'key-one')
    client.item('Added', 'key-two')
    client.item('Removed', 'key-one')
    await storage.finish()
    expect(view(storage.forStep(0)?.changes), 'a host-only cookie replaced by a domain cookie is both, not nothing').toEqual([
      'local added key-${secret.x} @ https://shop.example',
      'cookie added sid @ shop.example/',
      'cookie removed sid @ shop.example/'
    ])
  })

  it('keeps a storage item named "cleared" apart from a clear of its area', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    client.item('sCleared', undefined)
    client.item('Added', 'cleared')
    expect(view(storage.forStep(0)?.changes)).toEqual([`local cleared * @ ${ORIGIN}`, `local added cleared @ ${ORIGIN}`])
  })

  it("forgets the site a reused tab showed before the run once the run's first page loads", async () => {
    const client = new FakeClient()
    client.frameUrl = 'https://previous.test/'
    client.jars.push([cookie('old', '1', 'previous.test')], [cookie('old', '2', 'previous.test'), cookie('sid', '1')])
    const { storage } = await tracker(client)
    client.emit('Page.frameNavigated', { frame: { id: 'MAIN', url: `${ORIGIN}/` } })
    await storage.beginStep(0)
    expect(view(storage.forStep(-1)?.changes)).toEqual(['cookie added sid @ shop.example/'])
  })

  it('keeps the host of the page a flow runs on when no page loads (a flow without its own target load)', async () => {
    const client = new FakeClient()
    client.jars.push([], [cookie('sid', '1')])
    const { storage } = await tracker(client)
    client.emit('Page.frameNavigated', { frame: { id: 'F2', parentId: 'MAIN', url: 'https://cdn.example/' } })
    await storage.beginStep(0)
    expect(view(storage.forStep(-1)?.changes), 'a subframe load does not drop the page host').toEqual(['cookie added sid @ shop.example/'])
  })

  it('leaves a cookie read that hangs to the next read, without holding the step', async () => {
    vi.useFakeTimers()
    const client = new FakeClient()
    client.jars.push([], () => new Promise(() => undefined), [cookie('sid', '1')])
    const storage = new StorageChangeTracker(client, SESSION, (t) => t)
    await storage.start()
    const begun = storage.beginStep(0)
    await vi.advanceTimersByTimeAsync(600)
    await begun
    expect(storage.forStep(-1), 'the hung read filed nothing').toBeUndefined()
    await storage.finish()
    expect(view(storage.forStep(0)?.changes), 'the next read finds the change, under the step running then').toEqual([
      'cookie added sid @ shop.example/'
    ])
  })

  it('ignores other sessions\' events and malformed ones, and never throws into the event loop', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    client.emit('DOMStorage.domStorageItemAdded', { storageId: { securityOrigin: ORIGIN, isLocalStorage: true }, key: 'x' }, 'OTHER')
    client.emit('DOMStorage.domStorageItemAdded', { key: 'no-storage-id' })
    client.emit('DOMStorage.domStorageItemAdded', { storageId: { securityOrigin: ORIGIN, isLocalStorage: true } })
    client.emit('DOMStorage.domStorageItemAdded', { storageId: { isLocalStorage: true }, key: 'no-origin' })
    expect(storage.forStep(0)).toBeUndefined()
  })

  it('still reads cookies when the storage events are refused, and stop() turns the events off only if they were on', async () => {
    const client = new FakeClient()
    client.refuseDomStorage = true
    client.jars.push([], [cookie('sid', '1')])
    const { storage } = await tracker(client)
    await storage.beginStep(0)
    expect(view(storage.forStep(-1)?.changes)).toEqual(['cookie added sid @ shop.example/'])
    await storage.stop()
    expect(client.sent.some((c) => c.method === 'DOMStorage.disable'), 'never enabled, so nothing to disable').toBe(false)
    expect(client.listenerCount()).toBe(0)
  })

  it('stop() unsubscribes, disables the events and ignores what comes after', async () => {
    const { client, storage } = await tracker()
    await storage.beginStep(0)
    await storage.stop()
    expect(client.sent.filter((c) => c.method === 'DOMStorage.disable').length).toBe(1)
    expect(client.listenerCount()).toBe(0)
    client.item('Added', 'late')
    await storage.finish()
    await storage.stop()
    expect(storage.forStep(0)).toBeUndefined()
    expect(client.sent.filter((c) => c.method === 'DOMStorage.disable').length, 'a second stop does nothing').toBe(1)
  })
})

describe('storage change helpers', () => {
  it('combine: one key\'s changes within a step', () => {
    expect(combine(undefined, 'added')).toBe('added')
    expect(combine('added', 'changed')).toBe('added')
    expect(combine('added', 'removed')).toBeUndefined()
    expect(combine('removed', 'added')).toBe('changed')
    expect(combine('changed', 'removed')).toBe('removed')
    expect(combine('changed', 'changed')).toBe('changed')
    expect(combine('removed', 'removed')).toBe('removed')
  })

  it('cookieMatchesHost follows RFC 6265 domain matching, leading dot ignored', () => {
    expect(cookieMatchesHost('.example.com', 'example.com')).toBe(true)
    expect(cookieMatchesHost('example.com', 'www.example.com')).toBe(true)
    expect(cookieMatchesHost('example.com', 'badexample.com'), 'a suffix that is not a parent domain').toBe(false)
    expect(cookieMatchesHost('www.example.com', 'example.com'), 'a child domain is not the parent').toBe(false)
    expect(cookieMatchesHost('127.0.0.1', '127.0.0.1')).toBe(true)
    expect(cookieMatchesHost('.', 'example.com')).toBe(false)
  })

  it('parseJar tells cookies apart by name, domain, path and partition, keeps a hash of the value only', () => {
    const jar = parseJar({
      cookies: [
        cookie('a', 'v'),
        cookie('a', 'v', 'shop.example', '/x'),
        { ...cookie('a', 'v'), partitionKey: { topLevelSite: 'https://top.example', hasCrossSiteAncestor: true } },
        { name: 'broken' }
      ]
    })
    expect(jar?.size).toBe(3)
    expect(JSON.stringify([...(jar?.values() ?? [])]), 'no value').not.toMatch(/"v"/)
    expect(parseJar({})).toBeUndefined()
    expect(parseJar(undefined)).toBeUndefined()
  })
})
