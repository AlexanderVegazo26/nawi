import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CdpClient } from '../cdp/client'
import { findBrowserExecutable, launchDebugBrowser, type LaunchedBrowser } from '../cdp/launcher'
import { parseFlow } from '@shared/flow'
import { replayFlow, type FlowRun } from './replay'
import { TEST_BROWSER_ARGS } from '../cdp/test-browser-args'

/**
 * F4b against a real Chromium: a local HTTP server (127.0.0.1, random port)
 * serves a page that fails a stylesheet while loading, logs an error that
 * contains a typed secret, throws, sends a request the server answers with 500,
 * and pushes a URL with a token in it. Everything is waited on by conditions
 * (assert steps), never by sleeps.
 */

const SECRET = 'hunter2-evidence-secret'

const PAGE = `<!doctype html>
<html><head><title>evidence</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/missing.css"></head>
<body>
  <input id="pw" type="text" aria-label="Password">
  <button id="boom">Save</button>
  <button id="go">Next</button>
  <p role="status" id="status">idle</p>
  <script>
    document.querySelector('#boom').addEventListener('click', async () => {
      console.error('save failed for ' + document.querySelector('#pw').value)
      setTimeout(() => { throw new Error('kaput') })
      const r = await fetch('/api/save?session=s3ss10n&page=1', { method: 'POST' })
      document.querySelector('#status').textContent = 'saved ' + r.status
    })
    document.querySelector('#go').addEventListener('click', () => {
      history.pushState({}, '', '/done?token=t0k3n&step=2#top')
      document.querySelector('#status').textContent = 'moved'
    })
  </script>
</body></html>`

/** DT1: a page that sends the typed secret in a JSON body, a custom header, Authorization and a URL. */
const NET_PAGE = `<!doctype html>
<html><head><title>network</title><link rel="icon" href="data:,"></head>
<body>
  <input id="pw" type="text" aria-label="Password">
  <button id="send">Send</button>
  <p role="status" id="status">idle</p>
  <script>
    document.querySelector('#send').addEventListener('click', async () => {
      const pw = document.querySelector('#pw').value
      const r = await fetch('/api/login?who=' + encodeURIComponent(pw) + '&token=t0k3n&n=1', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-echo': 'pw ' + pw, authorization: 'Bearer ' + pw },
        body: JSON.stringify({ password: pw + '!' })
      })
      document.querySelector('#status').textContent = 'sent ' + r.status
    })
  </script>
</body></html>`

/** DT1c: a page that logs at every level, changes its DOM in a click and again when a slow fetch answers. */
const DOM_PAGE = `<!doctype html>
<html><head><title>dom</title><link rel="icon" href="data:,"></head>
<body>
  <input id="pw" type="text" aria-label="Password">
  <button id="act">Act</button>
  <button id="probe">Probe</button>
  <a id="next" href="/dom2">Next</a>
  <ul id="list"></ul>
  <p role="status" id="status">idle</p>
  <script>
    console.debug('boot debug')
    document.querySelector('#act').addEventListener('click', async () => {
      const list = document.querySelector('#list')
      console.log('typed ' + document.querySelector('#pw').value)
      console.info('info line')
      console.warn('careful')
      for (let i = 0; i < 3; i++) list.appendChild(document.createElement('li'))
      list.setAttribute('data-n', '3')
      const r = await fetch('/api/late')
      for (let i = 0; i < 4; i++) list.appendChild(document.createElement('li'))
      document.querySelector('#status').textContent = 'rendered ' + r.status
    })
    document.querySelector('#probe').addEventListener('click', () => {
      document.querySelector('#status').textContent = 'probe ' + typeof window.__nawiDom + ' ' + ('__nawiDom' in window)
    })
  </script>
</body></html>`

const DOM_PAGE_2 = `<!doctype html><html><head><title>dom2</title><link rel="icon" href="data:,"></head>
<body><p role="status">second page</p><script>console.error('page two boot')</script></body></html>`

/** DT1d: a page that writes web storage (one key holds the typed secret) and cookies from script and from a response. */
const STORE_PAGE = `<!doctype html>
<html><head><title>store</title><link rel="icon" href="data:,"></head>
<body>
  <input id="pw" type="text" aria-label="Password">
  <button id="save">Save</button>
  <button id="wipe">Wipe</button>
  <p role="status" id="status">idle</p>
  <script>
    document.querySelector('#save').addEventListener('click', async () => {
      const pw = document.querySelector('#pw').value
      localStorage.setItem('cart', 'local-v4lue')
      sessionStorage.setItem('tab-' + pw, 'session-v4lue')
      document.cookie = 'js=script-v4lue; path=/'
      const r = await fetch('/api/cookie')
      document.querySelector('#status').textContent = 'saved ' + r.status
    })
    document.querySelector('#wipe').addEventListener('click', () => {
      localStorage.clear()
      document.cookie = 'js=; max-age=0; path=/'
      document.querySelector('#status').textContent = 'wiped'
    })
  </script>
</body></html>`

/** DT1d-2: a page with secret fields of every kind (typed secret, password, marked subtree) and a checkbox. */
const A11Y_PAGE = `<!doctype html>
<html><head><title>a11y</title><link rel="icon" href="data:,"></head>
<body>
  <h1>Sign in</h1>
  <input id="code" type="text" aria-label="Access code">
  <input id="pw" type="password" aria-label="Password" value="prefilled-pw-s3cret">
  <div data-nawi-secret><p>card 4111-marked-s3cret</p></div>
  <table><tr><td>One-time code</td><td><input id="otp" autocomplete="one-time-code" value="otp-s3cret"></td></tr></table>
  <span role="button" aria-labelledby="otp"></span>
  <div id="host"></div>
  <label><input id="agree" type="checkbox"> I agree</label>
  <p role="status" id="status">waiting</p>
  <script>
    document.querySelector('#host').attachShadow({ mode: 'closed' }).innerHTML =
      '<input type="password" aria-label="Closed" value="closed-s3cret">'
    document.querySelector('#agree').addEventListener('change', (e) => {
      document.querySelector('#status').textContent = e.target.checked ? 'agreed' : 'waiting'
    })
  </script>
</body></html>`

const executable = findBrowserExecutable(['playwright-chromium'])
const describeWithBrowser = executable ? describe : describe.skip
if (!executable) console.warn('[evidence.integration] no Playwright Chromium found; evidence tests SKIPPED, not passed')

const why = (run: FlowRun): string => JSON.stringify(run, null, 1)

describeWithBrowser('replay evidence (F4b) against a real Chromium', () => {
  let server: Server
  let origin: string
  let browser: LaunchedBrowser
  let client: CdpClient
  let sessionId: string

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)
      } else if (req.url === '/net') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(NET_PAGE)
      } else if (req.url === '/dom') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(DOM_PAGE)
      } else if (req.url === '/dom2') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(DOM_PAGE_2)
      } else if (req.url === '/a11y') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(A11Y_PAGE)
      } else if (req.url === '/store') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(STORE_PAGE)
      } else if (req.url === '/api/cookie') {
        res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'srv=server-v4lue; Path=/' }).end('ok')
      } else if (req.url === '/api/late') {
        // Answers after the click step returned, so the re-render it causes comes later.
        setTimeout(() => res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'), 150)
      } else if (req.url?.startsWith('/busy')) {
        // DT1b: another tab that keeps its renderer busy while a run traces.
        res
          .writeHead(200, { 'content-type': 'text/html' })
          .end(`<!doctype html><title>busy</title><script>setInterval(() => performance.mark('other-tab-busy'), 5)</script>`)
      } else if (req.url?.startsWith('/api/login')) {
        req.resume()
        res.writeHead(201, { 'content-type': 'application/json', 'set-cookie': 'sid=c00k1e' }).end('{"ok":true}')
      } else if (req.url?.startsWith('/api/save')) {
        res.writeHead(500, { 'content-type': 'text/plain' }).end('nope')
      } else {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
      }
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    browser = await launchDebugBrowser({
      prefer: ['playwright-chromium'],
      headless: true,
      extraArgs: [...TEST_BROWSER_ARGS, '--window-size=1280,800'],
      startUrl: 'about:blank'
    })
    client = await CdpClient.connect(await browser.endpoint.browserWebSocketUrl(), { commandTimeoutMs: 20_000 })
    const attached = new Promise<string>((done) => {
      const off = client.on('Target.attachedToTarget', (event) => {
        const info = event.params.targetInfo as { type?: string } | undefined
        if (info?.type === 'page' && typeof event.params.sessionId === 'string') {
          off()
          done(event.params.sessionId)
        }
      })
    })
    await client.setAutoAttach()
    sessionId = await attached
    await client.send('Runtime.enable', {}, sessionId)
  }, 90_000)

  afterAll(async () => {
    client?.close()
    await browser?.close()
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()))
  })

  it('files console errors, exceptions and failed requests under their steps, with the URL after each, all scrubbed', async () => {
    const parsed = parseFlow(`version: 1
name: Evidence
target: { kind: browser, url: "${origin}/" }
steps:
  - { id: s1, action: fill, target: { selectors: [{ id: pw }] }, value: "\${secret.pw}" }
  - { id: s2, action: click, target: { selectors: [{ id: boom }] } }
  - { id: s3, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "saved 500" } }
  - { id: s4, action: click, target: { selectors: [{ id: go }] } }
  - { id: s5, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "moved" } }
`)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
    const run = await replayFlow(client, parsed.flow, { sessionId, secret: (n) => (n === 'pw' ? SECRET : undefined) })

    expect(run.status, why(run)).toBe('passed')
    expect(JSON.stringify(run).includes(SECRET), `the typed secret leaked into the run: ${why(run)}`).toBe(false)
    expect(JSON.stringify(run), 'token-like URL parameters must be scrubbed').not.toMatch(/s3ss10n|t0k3n/)

    expect(run.opening?.failedRequests, `the stylesheet 404 while opening: ${why(run)}`).toEqual([
      { method: 'GET', url: `${origin}/missing.css`, resource_type: 'Stylesheet', status: 404 }
    ])
    const [s1, s2, s3, s4, s5] = run.steps
    expect(s1.consoleErrors, `s1 logged nothing: ${why(run)}`).toBeUndefined()
    expect(s1.url).toBe(`${origin}/`)
    expect(s2.failedRequests, `s2 sent the POST that got a 500: ${why(run)}`).toEqual([
      { method: 'POST', url: `${origin}/api/save?page=1`, resource_type: 'Fetch', status: 500 }
    ])
    // The console.error runs inside the click; the timer's exception can fire before or after s3 starts.
    expect(s2.consoleErrors?.[0], why(run)).toEqual({ source: 'console', message: 'save failed for \${secret.pw}' })
    const exceptions = [s2, s3].flatMap((s) => s.consoleErrors ?? []).filter((c) => c.source === 'exception')
    expect(exceptions.map((c) => c.message.split('\n')[0]), why(run)).toEqual(['Error: kaput'])
    expect(s4.url, 'the URL right after the pushState click').toBe(`${origin}/done?step=2#top`)
    expect(s5.url, why(run)).toBe(`${origin}/done?step=2#top`)
    expect(run.finalUrl).toBe(`${origin}/done?step=2#top`)
  }, 60_000)

  it("still files the failed request of a flow's last step, which answers after the click returned", async () => {
    const parsed = parseFlow(`version: 1
name: Submit last
target: { kind: browser, url: "${origin}/" }
steps:
  - { id: submit, action: click, target: { selectors: [{ id: boom }] } }
`)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
    const run = await replayFlow(client, parsed.flow, { sessionId })
    expect(run.status, why(run)).toBe('passed')
    expect(run.steps[0].failedRequests, `the 500 after the last click: ${why(run)}`).toEqual([
      { method: 'POST', url: `${origin}/api/save?page=1`, resource_type: 'Fetch', status: 500 }
    ])
  }, 60_000)

  it("DT1: the run's network.har has every request under the step that sent it, with no secret in any form", async () => {
    const parsed = parseFlow(`version: 1
name: Network
target: { kind: browser, url: "${origin}/net" }
steps:
  - { id: type, action: fill, target: { selectors: [{ id: pw }] }, value: "\${secret.pw}" }
  - { id: send, action: click, target: { selectors: [{ id: send }] } }
`)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
    const run = await replayFlow(client, parsed.flow, { sessionId, secret: (n) => (n === 'pw' ? SECRET : undefined) })
    expect(run.status, why(run)).toBe('passed')
    const har = JSON.stringify(run.network)
    for (const leak of [SECRET, encodeURIComponent(SECRET), 't0k3n', 'c00k1e']) {
      expect(har.includes(leak), `${leak} reached the HAR: ${har}`).toBe(false)
    }
    const entries = run.network?.log.entries ?? []
    const page = entries.find((e) => e.request.url === `${origin}/net`)
    expect(page?._opening, `the page itself loads while opening: ${har}`).toBe(true)
    const login = entries.filter((e) => e.request.url.startsWith(`${origin}/api/login`))
    expect(login.map((e) => [e._step_id, e.request.method, e.response.status, e.request.url]), har).toEqual([
      ['send', 'POST', 201, `${origin}/api/login?who=\${secret.pw}&n=1`]
    ])
    const [post] = login
    expect(post.request.postData, 'no request body').toBeUndefined()
    expect(post.request.comment).toBe('request body not kept in run records')
    expect(post.request.headers.find((h) => h.name.toLowerCase() === 'x-echo')?.value).toBe('pw \${secret.pw}')
    expect(post.request.headers.some((h) => h.name.toLowerCase() === 'authorization'), 'no Authorization header').toBe(false)
    // The last step's own requests are waited for (settle), so this one has its end; see the unit tests for _unfinished.
    expect(post._unfinished, har).toBeUndefined()
    expect(post.time, 'timed on the browser clock').toBeGreaterThan(0)
    expect(post._t_ms as number, 'after the run started, before it ended').toBeGreaterThan(0)
    expect(post._t_ms as number).toBeLessThan(run.durationMs)
    expect(run.steps.map((s) => s.requests), why(run)).toEqual([undefined, 1])
  }, 60_000)

  it("DT1b: a traced run's trace has each step as a measure around what the page did in it, only this page's processes, no secret", async () => {
    // Another tab with a private URL and its own script: its renderer must stay out of this run's trace.
    const other = await client.send<{ targetId: string }>('Target.createTarget', { url: `${origin}/busy?other-tab-private=1` })
    try {
      const parsed = parseFlow(`version: 1
name: Trace
target: { kind: browser, url: "${origin}/net" }
steps:
  - { id: type, action: fill, target: { selectors: [{ id: pw }] }, value: "\${secret.pw}" }
  - { id: send, action: click, target: { selectors: [{ id: send }] } }
  - { id: sent, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "sent 201" } }
`)
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
      const secret = (n: string): string | undefined => (n === 'pw' ? SECRET : undefined)
      const run = await replayFlow(client, parsed.flow, { sessionId, secret, trace: true })
      expect(run.status, why(run)).toBe('passed')
      expect(run.traceError, 'the browser traced the run').toBeUndefined()
      const events = run.trace?.traceEvents ?? []
      const json = JSON.stringify(run.trace)
      for (const leak of [SECRET, encodeURIComponent(SECRET), 't0k3n', 'c00k1e', 'other-tab-private', 'user-data-dir']) {
        expect(json.includes(leak), `${leak} reached the trace`).toBe(false)
      }
      expect(events.some((e) => e.name === 'TracingStartedInBrowser'), 'the panel needs the page it traced').toBe(true)
      expect(events.filter((e) => e.name === 'other-tab-busy').length, "the other tab's renderer must stay out of the trace").toBe(0)
      expect(run.trace?.metadata.nawi.other_process_events, 'the browser did report other processes, which were left out').toBeGreaterThan(0)

      const measures = events.filter((e) => e.cat === 'blink.user_timing' && (e.ph === 'b' || e.ph === 'e'))
      const span = (name: string): [number, number] => {
        const [b, e] = measures.filter((m) => m.name === name).map((m) => m.ts as number)
        return [b, e]
      }
      expect(measures.map((m) => `${m.ph} ${m.name}`), json.slice(0, 2000)).toEqual([
        'b Step 1: type (fill)', 'e Step 1: type (fill)',
        'b Step 2: send (click)', 'e Step 2: send (click)',
        'b Step 3: sent (assert)', 'e Step 3: sent (assert)'
      ])
      // The clock bridge: the page's own click handling (on the trace clock) lies inside the click step's measure,
      // within the bridge's accuracy (half the sync command's round trip, about a millisecond; 2 ms of slack).
      const SLACK_US = 2_000
      const [sendBegin, sendEnd] = span('Step 2: send (click)')
      const [, sentEnd] = span('Step 3: sent (assert)')
      const clicks = events.filter((e) => e.name === 'EventDispatch' && (e.args as { data?: { type?: string } })?.data?.type === 'click')
      expect(clicks.length, 'the page dispatched the click').toBeGreaterThan(0)
      for (const click of clicks) {
        expect(click.ts as number, `click at ${click.ts} outside the step's measure ${sendBegin}..${sendEnd}`).toBeGreaterThanOrEqual(sendBegin - SLACK_US)
        expect(click.ts as number, `click at ${click.ts} outside the step's measure ${sendBegin}..${sendEnd}`).toBeLessThanOrEqual(sendEnd + SLACK_US)
      }
      // The login request the click sent starts after the click began, and before the assert that waits for its answer
      // ended (the browser can start it a moment after the click step returned, as evidence.ts notes for requests).
      const sends = events.filter((e) => e.name === 'ResourceSendRequest' && String((e.args as { data?: { url?: string } })?.data?.url).includes('/api/login'))
      expect(sends.map((e) => (e.args as { data: { url: string } }).data.url), 'scrubbed like the HAR').toEqual([
        `${origin}/api/login?who=\${secret.pw}&n=1`
      ])
      expect(sends[0].ts as number, `request at ${sends[0].ts}, click step from ${sendBegin}`).toBeGreaterThanOrEqual(sendBegin - SLACK_US)
      expect(sends[0].ts as number, `request at ${sends[0].ts}, assert step until ${sentEnd}`).toBeLessThanOrEqual(sentEnd + SLACK_US)

      // The trace was ended: the next run can trace again.
      const again = await replayFlow(client, parsed.flow, { sessionId, secret, trace: true })
      expect(again.traceError, 'a second traced run must not find the browser still tracing').toBeUndefined()
      expect(again.trace?.traceEvents.length ?? 0).toBeGreaterThan(0)
    } finally {
      await client.send('Target.closeTarget', { targetId: other.targetId }).catch(() => undefined)
    }
  }, 90_000)

  it('DT1c: console.json has every level under its step with no secret; each step counts its DOM changes, unseen by the page', async () => {
    const parsed = parseFlow(`version: 1
name: Dom
target: { kind: browser, url: "${origin}/dom" }
steps:
  - { id: type, action: fill, target: { selectors: [{ id: pw }] }, value: "\${secret.pw}" }
  - { id: act, action: click, target: { selectors: [{ id: act }] } }
  - { id: rendered, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "rendered 200" } }
  - { id: probe, action: click, target: { selectors: [{ id: probe }] } }
  - { id: isolated, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "probe undefined false" } }
  - { id: next, action: click, target: { selectors: [{ id: next }] } }
  - { id: there, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "second page" } }
`)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
    // Screenshots on: every capture masks the field holding the secret (a style change) and unmasks it after; that is
    // the run's doing, not the page's, and must not show up in the steps' DOM counts.
    const run = await replayFlow(client, parsed.flow, { sessionId, secret: (n) => (n === 'pw' ? SECRET : undefined), stepScreenshots: 'all' })
    expect(run.status, `the page must not see the observer (isolated world): ${why(run)}`).toBe('passed')
    expect(run.steps.filter((s) => s.shots?.after !== undefined).length, 'screenshots were taken (masking ran)').toBeGreaterThan(3)
    const json = JSON.stringify(run)
    expect(json.includes(SECRET), `the typed secret leaked: ${json}`).toBe(false)

    const entries = run.console?.entries ?? []
    const view = entries.map((e) => [e.opening ? '(opening)' : e.step_id, e.level, e.type, e.message])
    expect(view, JSON.stringify(entries)).toEqual([
      ['(opening)', 'debug', 'debug', 'boot debug'],
      ['act', 'info', 'log', 'typed ${secret.pw}'],
      ['act', 'info', 'info', 'info line'],
      ['act', 'warning', 'warning', 'careful'],
      [expect.stringMatching(/^(next|there)$/), 'error', 'error', 'page two boot']
    ])
    expect(entries[1].location, 'where the log call is, 1-based').toMatch(new RegExp(`^${origin}/dom:\\d+:\\d+$`))
    const times = entries.map((e) => e.t_ms)
    expect(times, 'in time order on the run clock').toEqual([...times].sort((a, b) => a - b))
    expect(times[0]).toBeGreaterThan(0)
    expect(times[times.length - 1]).toBeLessThan(run.durationMs)
    const act = run.steps.find((s) => s.id === 'act')
    expect(act?.consoleCounts, why(run)).toEqual({ info: 2, warning: 1 })
    expect(act?.consoleErrors, 'console errors stay error-level only').toBeUndefined()

    const dom = Object.fromEntries(run.steps.map((s) => [s.id, s.domMutations]))
    expect(run.opening?.domMutations?.navigated, `the target loaded while opening: ${JSON.stringify(run.opening)}`).toBe(true)
    expect(run.opening?.domMutations?.added, 'parsing the target counts').toBeGreaterThan(10)
    // The click adds 3 items and an attribute at once; the late render (4 items + the status text) lands after the
    // click returned, under the click or under the assert that waits for it, never later.
    expect(dom.act?.added, JSON.stringify(dom)).toBeGreaterThanOrEqual(3)
    expect(dom.act?.attributes, JSON.stringify(dom)).toBe(1)
    const late = (k: 'added' | 'removed' | 'attributes' | 'text'): number => (dom.act?.[k] ?? 0) + (dom.rendered?.[k] ?? 0)
    expect([late('added'), late('removed'), late('attributes'), late('text')], JSON.stringify(dom)).toEqual([8, 1, 1, 0])
    expect(dom.probe, 'the probe click replaces the status text').toEqual({ added: 1, removed: 1, attributes: 0, text: 0 })
    expect(dom.type, 'typing into a field changes no DOM node').toEqual({ added: 0, removed: 0, attributes: 0, text: 0 })
    expect(dom.isolated).toEqual({ added: 0, removed: 0, attributes: 0, text: 0 })
    expect([dom.next?.navigated, dom.there?.navigated].filter(Boolean), `one of them loaded the second page: ${JSON.stringify(dom)}`).toEqual([true])
  }, 60_000)

  it('DT1d: each step lists the cookies and storage keys it changed, names only, secrets scrubbed, never values', async () => {
    const parsed = parseFlow(`version: 1
name: Store
target: { kind: browser, url: "${origin}/store" }
steps:
  - { id: type, action: fill, target: { selectors: [{ id: pw }] }, value: "\${secret.pw}" }
  - { id: save, action: click, target: { selectors: [{ id: save }] } }
  - { id: saved, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "saved 200" } }
  - { id: wipe, action: click, target: { selectors: [{ id: wipe }] } }
  - { id: wiped, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "wiped" } }
`)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
    const run = await replayFlow(client, parsed.flow, { sessionId, secret: (n) => (n === 'pw' ? SECRET : undefined) })
    expect(run.status, why(run)).toBe('passed')
    const changes = Object.fromEntries(
      [['(opening)', run.opening] as const, ...run.steps.map((s) => [s.id, s] as const)].map(([id, s]) => [
        id,
        (s?.storageChanges ?? []).map((c) => `${c.area} ${c.change} ${c.name ?? '*'} @ ${c.where}`)
      ])
    )
    const json = JSON.stringify(changes)
    expect(json.includes(SECRET), `the typed secret leaked into a storage key: ${json}`).toBe(false)
    expect(json, 'values are never recorded').not.toMatch(/v4lue/)
    const host = new URL(origin).hostname
    expect(changes['(opening)'], `cookies earlier tests left in this browser are not the run's: ${json}`).toEqual([])
    expect(changes.type, json).toEqual([])
    // The click writes storage and a cookie at once; the response's cookie can land after the click returned.
    expect([...changes.save, ...changes.saved].sort(), json).toEqual(
      [
        `local added cart @ ${origin}`,
        `session added tab-\${secret.pw} @ ${origin}`,
        `cookie added js @ ${host}/`,
        `cookie added srv @ ${host}/`
      ].sort()
    )
    expect([...changes.wipe, ...changes.wiped].sort(), json).toEqual([`cookie removed js @ ${host}/`, `local cleared * @ ${origin}`].sort())
    // The next run starts from the jar as it is: srv (left by this run) is not added again.
    const again = await replayFlow(client, parsed.flow, { sessionId, secret: (n) => (n === 'pw' ? SECRET : undefined) })
    const srv = [again.opening, ...again.steps].flatMap((s) => s?.storageChanges ?? []).filter((c) => c.name === 'srv')
    expect(srv, `srv existed before the second run and kept its value: ${JSON.stringify(srv)}`).toEqual([])
  }, 60_000)
  it("DT1d-2: an a11y run records each step's accessibility tree; secret fields keep only their role, the page is not touched", async () => {
    const parsed = parseFlow(`version: 1
name: A11y
target: { kind: browser, url: "${origin}/a11y" }
steps:
  - { id: type, action: fill, target: { selectors: [{ id: code }] }, value: "\${secret.pw}" }
  - { id: agree, action: click, target: { selectors: [{ id: agree }] } }
  - { id: check, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "agreed" } }
  - { id: again, action: assert, target: { selectors: [{ role: status }] }, expect: { text: "agreed" } }
`)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors))
    const plain = await replayFlow(client, parsed.flow, { sessionId, secret: (n) => (n === 'pw' ? SECRET : undefined) })
    expect(plain.a11y, 'no a11y.json unless asked').toBeUndefined()
    const run = await replayFlow(client, parsed.flow, { sessionId, a11y: true, secret: (n) => (n === 'pw' ? SECRET : undefined) })
    expect(run.status, why(run)).toBe('passed')
    const json = JSON.stringify(run.a11y)
    expect(json.includes(SECRET), `the typed secret leaked into a11y.json: ${json}`).toBe(false)
    expect(json, 'secret fields and marked subtrees keep no text').not.toMatch(/s3cret|4111/)
    const snaps = run.a11y?.snapshots ?? []
    expect(snaps.map((s) => s.step_id), json).toEqual(['type', 'agree', 'check', 'again'])
    for (const s of snaps) expect(s.error, `step ${s.step_id} has a tree: ${JSON.stringify(s)}`).toBeUndefined()
    type Node = NonNullable<NonNullable<typeof run.a11y>['snapshots'][number]['tree']>
    const flat = (n: Node | undefined): Node[] => (n ? [n, ...(n.children ?? []).flatMap(flat)] : [])
    const typed = flat(snaps[0]!.tree)
    expect(typed[0]?.role, json).toBe('RootWebArea')
    expect(typed.some((n) => n.role === 'heading' && n.name === 'Sign in' && n.states?.level === 1), json).toBe(true)
    // The typed-into field and the password field: role only.
    // The typed-into field, the password field, the one-time-code field and the password in a closed shadow root.
    expect(typed.filter((n) => n.role === 'textbox' && n.secret === true).length, json).toBe(4)
    expect(typed.filter((n) => n.name_withheld).map((n) => n.role).sort(), 'the cell around the code field and the button named after it').toEqual(
      expect.arrayContaining(['LayoutTableCell', 'button'])
    )
    expect(typed.find((n) => n.role === 'checkbox'), json).toEqual({ role: 'checkbox', name: 'I agree', states: { checked: 'false' } })
    const agreed = flat(snaps[1]!.tree)
    expect(agreed.find((n) => n.role === 'checkbox')?.states?.checked, json).toBe('true')
    // Nothing changed between the two asserts: the second points at the tree already recorded.
    expect(snaps[3]!.same_as, json).toBeDefined()
    expect(snaps[3]!.tree, json).toBeUndefined()
    // Reading the tree stamps nothing on the page: the asserts change no attribute.
    for (const id of ['check', 'again']) {
      const dom = run.steps.find((s) => s.id === id)?.domMutations
      expect(dom?.attributes ?? 0, `${id}: ${JSON.stringify(dom)}`).toBe(0)
    }
  }, 60_000)
})
