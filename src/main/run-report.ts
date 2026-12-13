import { A11Y_JSON, CONSOLE_JSON, NETWORK_HAR, TRACE_JSON, describe, evidenceLines, missReason, scoreText, type RecordedEvidence, type RecordedStep, type RunRecord } from './run-record'

/**
 * Roadmap F4c: the run's self-contained HTML report (`runs/<run-id>/report.html`).
 *
 * One file a person can open from a CI artifact, an e-mail or a chat: no
 * script, no network, no other file. Screenshots are embedded as data URIs, so
 * the report still works when it is moved away from its run folder. The page
 * carries a Content-Security-Policy that forbids everything except inline
 * styles and data images, so even text the page under test produced (console
 * messages, URLs) cannot run anything here; all of that text is HTML-escaped
 * as well.
 *
 * Pure: the screenshot bytes come from the same map the run record writes, and
 * the text from the run record, which has been scrubbed of secret values.
 */

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg' }

/** Requests listed under one step; the rest are in network.har. */
export const MAX_REPORT_REQUESTS_PER_STEP = 50

/** Console messages listed under one step; the rest are in console.json. */
export const MAX_REPORT_CONSOLE_PER_STEP = 50

/** One console message as the report lists it. */
interface ReportConsole {
  level: string
  message: string
  location?: string
  t: number
}

/** One request as the report lists it. */
interface ReportRequest {
  method: string
  url: string
  status: number
  error?: string
  t: number
  time: number
  /** Still open when the run ended (`_unfinished`): no response yet, or its body never finished. */
  unfinished: boolean
}

/** A request that failed: an error, an HTTP error status, or no response although it finished (an open one is not). */
function isFailedRequest(r: ReportRequest): boolean {
  return r.error !== undefined || r.status >= 400 || (r.status === 0 && !r.unfinished)
}

/**
 * Roadmap DT1: the run's requests by step (key: step id, or '' while opening), read from the run's network.har.
 * Empty when the run has none or the file is not a HAR; the report never fails on it.
 */
function requestsByStep(record: RunRecord, assets: ReadonlyMap<string, Buffer>): Map<string, ReportRequest[]> {
  const out = new Map<string, ReportRequest[]>()
  const bytes = record.network_har === NETWORK_HAR ? assets.get(NETWORK_HAR) : undefined
  if (!bytes) return out
  let entries: unknown
  try {
    entries = (JSON.parse(bytes.toString('utf8')) as { log?: { entries?: unknown } }).log?.entries
  } catch {
    return out
  }
  if (!Array.isArray(entries)) return out
  for (const e of entries as Array<Record<string, unknown>>) {
    const request = e?.request as { method?: unknown; url?: unknown } | undefined
    const response = e?.response as { status?: unknown; _error?: unknown } | undefined
    if (typeof request?.url !== 'string') continue
    const key = typeof e._step_id === 'string' ? e._step_id : ''
    const list = out.get(key) ?? []
    list.push({
      method: typeof request.method === 'string' ? request.method : 'GET',
      url: request.url,
      status: typeof response?.status === 'number' ? response.status : 0,
      ...(typeof response?._error === 'string' ? { error: response._error } : {}),
      t: typeof e._t_ms === 'number' ? e._t_ms : 0,
      time: typeof e.time === 'number' ? e.time : 0,
      unfinished: e._unfinished === true
    })
    out.set(key, list)
  }
  return out
}

/**
 * Roadmap DT1c: the run's console messages by step (key: step id, or '' while opening), read from console.json.
 * Empty when the run has none or the file is not one; the report never fails on it.
 */
function consoleByStep(record: RunRecord, assets: ReadonlyMap<string, Buffer>): Map<string, ReportConsole[]> {
  const out = new Map<string, ReportConsole[]>()
  const bytes = record.console_json === CONSOLE_JSON ? assets.get(CONSOLE_JSON) : undefined
  if (!bytes) return out
  let entries: unknown
  try {
    entries = (JSON.parse(bytes.toString('utf8')) as { entries?: unknown }).entries
  } catch {
    return out
  }
  if (!Array.isArray(entries)) return out
  for (const e of entries as Array<Record<string, unknown>>) {
    if (typeof e?.message !== 'string') continue
    const key = typeof e.step_id === 'string' ? e.step_id : ''
    const list = out.get(key) ?? []
    list.push({
      level: typeof e.level === 'string' ? e.level : 'info',
      message: e.message,
      ...(typeof e.location === 'string' ? { location: e.location } : {}),
      t: typeof e.t_ms === 'number' ? e.t_ms : 0
    })
    out.set(key, list)
  }
  return out
}

/** A step's DOM changes in one line (roadmap DT1c), or '' when it has none recorded. */
export function domLine(e: Pick<RecordedEvidence, 'dom_mutations'>): string {
  const d = e.dom_mutations
  if (!d) return ''
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
  const parts = [`${plural(d.added, 'node')} added`, `${d.removed} removed`, plural(d.attributes, 'attribute change'), plural(d.text, 'text change')]
  return `DOM: ${parts.join(', ')}${d.navigated ? ' (a new page loaded: counts are from it)' : ''}`
}

const STORAGE_AREA: Record<string, string> = { cookie: 'cookie', local: 'localStorage', session: 'sessionStorage' }

/**
 * A step's cookie and web storage changes in one line (roadmap DT1d), or '' when it has none recorded:
 * `Storage: cookie sid added (example.com/), localStorage cart changed (https://example.com)`. Names only, never values.
 */
export function storageLine(e: Pick<RecordedEvidence, 'storage_changes' | 'storage_changes_dropped'>): string {
  const list = e.storage_changes ?? []
  const more = e.storage_changes_dropped ?? 0
  if (list.length === 0 && more === 0) return ''
  const parts = list.map((c) => {
    const area = STORAGE_AREA[c.area] ?? c.area
    return c.change === 'cleared' ? `${area} cleared (${c.where})` : `${area} ${c.name ?? ''} ${c.change} (${c.where})`
  })
  if (more > 0) parts.push(`${more} more not kept`)
  return `Storage: ${parts.join(', ')}`
}

export function htmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const STATUS_LABEL: Record<string, string> = {
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped',
  not_run: 'Not run'
}

const ms = (value: number | undefined): string => {
  if (value === undefined) return ''
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(2)} s`
}

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1f24;--muted:#57606a;--line:#d0d7de;--ok:#1a7f37;--bad:#cf222e;--warn:#9a6700;--card:#f6f8fa}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#9198a1;--line:#30363d;--ok:#3fb950;--bad:#f85149;--warn:#d29922;--card:#161b22}}
*{box-sizing:border-box}
body{margin:0;padding:1rem;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:64rem;margin:0 auto}
h1{font-size:1.5rem;margin:0 0 .25rem}
h2{font-size:1.1rem;margin:1.5rem 0 .5rem}
.muted{color:var(--muted)}
.intent{color:var(--fg);font-style:italic}
.drift{color:var(--warn);font-weight:600}
.badge{display:inline-block;padding:0 .5rem;border:1px solid currentColor;border-radius:1rem;font-size:.85rem;font-weight:600}
.passed{color:var(--ok)}.failed{color:var(--bad)}.skipped,.not_run{color:var(--muted)}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.15rem 1rem;margin:.5rem 0}
dt{color:var(--muted)}dd{margin:0}
ol.steps{list-style:none;margin:0;padding:0}
ol.steps>li{border:1px solid var(--line);border-left:.35rem solid currentColor;border-radius:.4rem;margin:.6rem 0;padding:.5rem .75rem;background:var(--card)}
.head{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:baseline}
.head strong{color:var(--fg)}
pre{margin:.25rem 0;padding:.5rem;background:var(--bg);border:1px solid var(--line);border-radius:.3rem;white-space:pre-wrap;color:var(--fg)}
.shots{display:flex;flex-wrap:wrap;gap:.75rem;margin:.5rem 0}
figure{margin:0;flex:1 1 14rem;max-width:100%}
figcaption{font-size:.85rem;color:var(--muted)}
img{max-width:100%;height:auto;border:1px solid var(--line);border-radius:.3rem;display:block}
details{margin:.35rem 0}
summary{cursor:pointer}
ul{margin:.25rem 0;padding-left:1.25rem}
ol.timeline{list-style:none;margin:.5rem 0;padding:0}
ol.timeline>li{display:grid;grid-template-columns:minmax(0,12rem) minmax(0,1fr);gap:0 .75rem;align-items:center;padding:.15rem 0;border-bottom:1px solid var(--line)}
ol.timeline a,ol.timeline .label{display:inline-block;min-height:1.5rem;line-height:1.5rem}
.track{position:relative;height:1.5rem;background:var(--card);border:1px solid var(--line);border-radius:.2rem;overflow:hidden}
.track span{position:absolute}
.track .bar{top:.3rem;height:.6rem;min-width:2px;background:currentColor;border-radius:.15rem}
.track .req,.track .log{width:2px;height:.3rem;background:var(--muted)}
.track .req{bottom:0}.track .log{top:0}
.track .bad{background:var(--bad)}.track .warn{background:var(--warn)}
.opening{color:var(--muted)}
ol.timeline .note{grid-column:2;font-size:.85rem}
@media (max-width:40rem){ol.timeline>li{grid-template-columns:minmax(0,1fr)}ol.timeline .note{grid-column:1}}
`

/** Request and console ticks drawn on one timeline row (each kind); the row's note still counts all of them. */
export const MAX_TIMELINE_MARKS_PER_ROW = 100

/** One timeline row: the opening (key '') or a step, its span on the run clock (ms since the run started). */
interface TimelineRow {
  key: string
  label: string
  href: string
  status: string
  start?: number
  /** Absent when the record has no duration for the step: the note says so instead of claiming 0 ms. */
  duration?: number
  evidence?: RecordedEvidence
}

/**
 * At most `cap` of a row's items to draw as ticks, in their original order: the bad ones (failed requests, console
 * errors) first, latest kept when even they are too many, then the others sampled evenly across the list.
 */
function ticksToDraw<T>(list: readonly T[], isBad: (item: T) => boolean, cap: number): T[] {
  if (list.length <= cap) return [...list]
  const bad = list.filter(isBad).slice(-cap)
  const others = list.filter((item) => !isBad(item))
  const room = cap - bad.length
  const sampled = Array.from({ length: Math.min(room, others.length) }, (_, i) => others[Math.floor((i * others.length) / room)])
  const keep = new Set<T>([...bad, ...sampled])
  return list.filter((item) => keep.has(item))
}

/**
 * Roadmap DT1e: the run's step timeline, one row per step on the run's clock (the opening first when anything was
 * recorded while opening): the step's bar, a tick per request it sent (failed in red) and per console error or
 * warning, and a text note with the counts (the drawing is hidden from screen readers). The counts come from the
 * record when it counted more than the files kept (network.har and console.json have run caps). Each row links to
 * its step, where the requests, console and screenshots are listed. No script: the report's CSP allows none.
 * '' when no step has a start time (a run from before the record kept them, or one that stopped before any step).
 */
function timelineSection(
  record: RunRecord,
  requests: ReadonlyMap<string, ReportRequest[]>,
  messages: ReadonlyMap<string, ReportConsole[]>
): string {
  const runStart = Date.parse(record.started_at)
  if (!Number.isFinite(runStart)) return ''
  const startOf = (s: RecordedStep): number | undefined => {
    const t = s.started_at === undefined ? NaN : Date.parse(s.started_at)
    return Number.isFinite(t) ? Math.max(0, t - runStart) : undefined
  }
  const rows: TimelineRow[] = record.steps.map((s, i) => ({
    key: s.id,
    label: `${i + 1}. ${s.id}`,
    href: `#step-${i + 1}`,
    status: s.status,
    start: startOf(s),
    duration: s.duration_ms,
    evidence: s
  }))
  if (!rows.some((r) => r.start !== undefined)) return ''
  const firstStart = Math.min(...rows.flatMap((r) => (r.start === undefined ? [] : [r.start])))
  // The same condition as the report's "While opening the target" section, which the row links to.
  if (record.opening || requests.has('') || messages.has('')) {
    rows.unshift({ key: '', label: 'Opening', href: '#opening', status: 'opening', start: 0, duration: firstStart, evidence: record.opening })
  }

  // The scale ends at whatever ended last: the run, a step, a finished request or a console message.
  let end = record.duration_ms
  for (const r of rows) if (r.start !== undefined) end = Math.max(end, r.start + (r.duration ?? 0))
  for (const list of requests.values()) for (const q of list) end = Math.max(end, q.t + (q.unfinished ? 0 : q.time))
  for (const list of messages.values()) for (const c of list) end = Math.max(end, c.t)
  const scale = Math.max(end, 1)
  const percent = (value: number): number => Math.min(100, Math.max(0, (value / scale) * 100))
  const pct = (value: number): string => `${percent(value).toFixed(2)}%`
  // A 2 px tick at 100% would start at the track's right edge and be clipped: pull it back inside.
  const tickLeft = (value: number): string => (percent(value) >= 100 ? 'calc(100% - 2px)' : pct(value))
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

  const row = (r: TimelineRow): string => {
    const ev = r.evidence
    const sent = requests.get(r.key) ?? []
    const logged = (messages.get(r.key) ?? []).filter((c) => c.level === 'error' || c.level === 'warning')
    const isError = (c: ReportConsole): boolean => c.level === 'error'
    const sentCount = Math.max(sent.length, ev?.requests ?? 0)
    const failed = Math.max(sent.filter(isFailedRequest).length, (ev?.failed_requests?.length ?? 0) + (ev?.failed_requests_dropped ?? 0))
    const errors = Math.max(logged.filter(isError).length, ev?.console_counts?.error ?? 0)
    const warnings = Math.max(logged.length - logged.filter(isError).length, ev?.console_counts?.warning ?? 0)
    const marks: string[] = []
    if (r.start !== undefined) {
      marks.push(`<span class="bar" style="left:${pct(r.start)};width:${pct(r.duration ?? 0)}"></span>`)
    }
    for (const q of ticksToDraw(sent, isFailedRequest, MAX_TIMELINE_MARKS_PER_ROW)) {
      marks.push(`<span class="req${isFailedRequest(q) ? ' bad' : ''}" style="left:${tickLeft(q.t)}"></span>`)
    }
    for (const c of ticksToDraw(logged, isError, MAX_TIMELINE_MARKS_PER_ROW)) {
      marks.push(`<span class="log ${isError(c) ? 'bad' : 'warn'}" style="left:${tickLeft(c.t)}"></span>`)
    }
    const note: string[] = []
    if (r.start === undefined) note.push(STATUS_LABEL[r.status] ?? r.status)
    else note.push(`at ${ms(r.start)}`, r.duration === undefined ? 'duration not recorded' : `took ${ms(r.duration)}`)
    if (sentCount > 0) note.push(`${plural(sentCount, 'request')}${failed > 0 ? ` (${failed} failed)` : ''}`)
    if (errors > 0) note.push(plural(errors, 'console error'))
    if (warnings > 0) note.push(plural(warnings, 'console warning'))
    return (
      `<li class="${htmlEscape(r.status)}"><a href="${r.href}">${htmlEscape(r.label)}</a>` +
      `<div class="track" aria-hidden="true">${marks.join('')}</div>` +
      `<span class="note muted">${htmlEscape(note.join(' · '))}</span></li>`
    )
  }

  // Name only the ticks this run can have (an Android run has neither file).
  const legend = [`Each step on the run's clock, from 0 to ${ms(scale)}: the bar is the step`]
  if (record.network_har === NETWORK_HAR) legend.push('ticks below it are its requests (red: failed)')
  if (record.console_json === CONSOLE_JSON) legend.push('ticks above it its console errors (red) and warnings')
  return (
    `<h2>Timeline</h2><p class="muted">${htmlEscape(`${legend.join(', ')}. Select a step to see what it did.`)}</p>` +
    `<ol class="timeline">${rows.map(row).join('')}</ol>`
  )
}

export function toHtmlReport(record: RunRecord, assets: ReadonlyMap<string, Buffer>): string {
  const image = (path: string | undefined, caption: string): string => {
    if (path === undefined) return ''
    const bytes = assets.get(path)
    const mime = MIME[path.slice(path.lastIndexOf('.') + 1)]
    if (!bytes || !mime) return `<figure><figcaption>${htmlEscape(caption)}: file not available</figcaption></figure>`
    // The alt text is the caption, so the image still means something to a screen reader.
    return `<figure><img alt="${htmlEscape(caption)}" src="data:${mime};base64,${bytes.toString('base64')}"><figcaption>${htmlEscape(caption)}</figcaption></figure>`
  }

  const byStep = requestsByStep(record, assets)
  /** The requests a step (or the opening, key '') sent, as a collapsed list: the step's slice of the network panel. */
  const network = (key: string): string => {
    const list = byStep.get(key)
    if (!list || list.length === 0) return ''
    const shown = list.slice(0, MAX_REPORT_REQUESTS_PER_STEP).map((r) => {
      const outcome = r.error !== undefined ? r.error : r.status === 0 ? (r.unfinished ? 'no response yet' : 'no response') : String(r.status)
      // An open request (a long poll, a stream) is not a failure; its time is not known.
      const bad = isFailedRequest(r)
      const took = r.unfinished ? 'still open when the run ended' : ms(r.time)
      return `<li${bad ? ' class="failed"' : ''}>${htmlEscape(`${r.method} ${r.url}`)} <span class="muted">${htmlEscape(`${outcome} · ${took} · at ${ms(r.t)}`)}</span></li>`
    })
    const more = list.length - shown.length
    return (
      `<details><summary>Network (${list.length} request${list.length === 1 ? '' : 's'})</summary><ul>${shown.join('')}` +
      (more > 0 ? `<li class="muted">${more} more in ${NETWORK_HAR}</li>` : '') +
      '</ul></details>'
    )
  }

  const consoleMessages = consoleByStep(record, assets)
  /** A step's console messages of every level (or the opening's, key ''), collapsed: the step's slice of the console. */
  const consoleList = (key: string, counts: RecordedEvidence['console_counts']): string => {
    const list = consoleMessages.get(key) ?? []
    const total = Object.values(counts ?? {}).reduce((sum, n) => sum + (typeof n === 'number' ? n : 0), 0)
    if (list.length === 0 && total === 0) return ''
    const byLevel = (['error', 'warning', 'info', 'debug'] as const)
      .filter((level) => counts?.[level])
      .map((level) => `${counts?.[level]} ${level}`)
      .join(', ')
    const shown = list.slice(0, MAX_REPORT_CONSOLE_PER_STEP).map((c) => {
      const where = c.location !== undefined ? ` · ${c.location}` : ''
      return `<li${c.level === 'error' ? ' class="failed"' : ''}><span class="muted">${htmlEscape(c.level)}</span> ${htmlEscape(c.message)} <span class="muted">${htmlEscape(`at ${ms(c.t)}${where}`)}</span></li>`
    })
    // In the file but not listed here, and counted but past the file's cap (never kept anywhere).
    const inFile = list.length - shown.length
    const notKept = Math.max(0, total - list.length)
    return (
      `<details><summary>Console (${byLevel || `${list.length}`})</summary><ul>${shown.join('')}` +
      (inFile > 0 ? `<li class="muted">${inFile} more in ${CONSOLE_JSON}</li>` : '') +
      (notKept > 0 ? `<li class="muted">${notKept} more not kept (past the run's console cap)</li>` : '') +
      '</ul></details>'
    )
  }
  const dom = (e: Pick<RecordedEvidence, 'dom_mutations' | 'storage_changes' | 'storage_changes_dropped'>): string =>
    [domLine(e), storageLine(e)]
      .filter((line) => line !== '')
      .map((line) => `<div class="muted">${htmlEscape(line)}</div>`)
      .join('')

  const evidence = (e: Parameters<typeof evidenceLines>[0]): string => {
    const lines = evidenceLines(e)
    if (lines.length === 0) return ''
    return `<details><summary>Evidence (${lines.length})</summary><ul>${lines.map((l) => `<li>${htmlEscape(l)}</li>`).join('')}</ul></details>`
  }

  const step = (s: RecordedStep, index: number): string => {
    // A step's "before" is usually the previous step's "after" (one file): show it only where it is new,
    // so the report holds each image once.
    const before = s.shots?.before !== undefined && s.shots.before === record.steps[index - 1]?.shots?.after ? undefined : s.shots?.before
    const detail: string[] = []
    if (s.error) detail.push(`<pre>${htmlEscape(s.error)}</pre>`)
    if (s.intent !== undefined) detail.push(`<div class="intent">${htmlEscape(s.intent)}</div>`)
    if (s.matched) {
      const layer = typeof s.matched.layer === 'string' ? ` by ${htmlEscape(s.matched.layer)}` : ''
      const drift = s.matched.fallback && s.status === 'passed'
        ? ' <span class="drift">fallback: a more stable locator found nothing, update the flow</span>'
        : ''
      detail.push(`<div class="muted">Matched locator ${s.matched.index}${layer}: ${htmlEscape(describe(s.matched.selector as Record<string, unknown>) + scoreText(s.matched.score))}${drift}</div>`)
    }
    for (const miss of s.misses ?? []) {
      const why = missReason(miss)
      detail.push(`<div class="muted">Locator ${miss.index} ${htmlEscape(describe(miss.selector as Record<string, unknown>))}: ${htmlEscape(why)}</div>`)
    }
    if (s.url !== undefined) detail.push(`<div class="muted">Page after the step: ${htmlEscape(s.url)}</div>`)
    for (const d of s.dialogs ?? []) detail.push(`<div class="muted">Dialog (${htmlEscape(d.type)}): ${htmlEscape(d.message)}</div>`)
    const shots = [
      image(before, 'Before the step'),
      image(s.shots?.after, 'After the step'),
      image(s.screenshot, 'Screenshot taken by the step')
    ].join('')
    return (
      `<li id="step-${index + 1}" class="${htmlEscape(s.status)}">` +
      `<div class="head"><strong>${index + 1}. ${htmlEscape(s.id)}</strong>` +
      `<span class="muted">${htmlEscape(s.action)}</span>` +
      `<span class="badge">${htmlEscape(STATUS_LABEL[s.status] ?? s.status)}</span>` +
      `<span class="muted">${htmlEscape(ms(s.duration_ms))}</span></div>` +
      detail.join('') +
      dom(s) +
      evidence(s) +
      consoleList(s.id, s.console_counts) +
      network(s.id) +
      (shots ? `<div class="shots">${shots}</div>` : '') +
      '</li>'
    )
  }

  const t = record.totals
  const failedIndex = record.failed_step_id === undefined ? -1 : record.steps.findIndex((s) => s.id === record.failed_step_id)
  const env = record.environment
  const rows: Array<[string, string]> = [
    ['Flow file', record.flow.file],
    [typeof record.heal_of === 'string' ? 'Proposed flow SHA-256' : 'Flow SHA-256', record.flow.sha256],
    ['Started', record.started_at],
    ['Duration', ms(record.duration_ms)],
    ['Run id', record.run_id],
    ['System', `${env.os.platform} ${env.os.release} (${env.os.arch})`]
  ]
  if (env.app_version) rows.push(['Nawi', env.app_version])
  if (env.browser) rows.push(['Browser', env.browser.product])
  if (env.device) {
    rows.push(['Device', `${env.device.name}${env.device.kind === 'avd' ? ' (virtual device)' : ''}${env.device.api !== null ? `, Android API ${env.device.api}` : ''}`])
    rows.push(['App', env.device.launched_activity ? `${env.device.package} (started ${env.device.launched_activity})` : env.device.package])
  }
  if (env.viewport) rows.push(['Viewport', `${env.viewport.width}x${env.viewport.height} at ${env.viewport.device_scale_factor}x`])
  if (record.final_url) rows.push(['Final page', record.final_url])

  const summary = `${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped, ${t.not_run} not run`
  const fallbackIds = Array.isArray(record.fallback_step_ids) ? record.fallback_step_ids : []
  const drift =
    fallbackIds.length > 0
      ? `<p class="drift">${fallbackIds.length} step${fallbackIds.length === 1 ? '' : 's'} found ${fallbackIds.length === 1 ? 'its' : 'their'} target only by a fallback locator: ${fallbackIds
          .map((id) => {
            const i = record.steps.findIndex((s) => s.id === id)
            return i >= 0 ? `<a href="#step-${i + 1}">${htmlEscape(id)}</a>` : htmlEscape(id)
          })
          .join(', ')}. The flow is drifting from the app; update those locators before they fail.</p>`
      : ''
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    // No script, no network, no frames: only the inline style and the embedded images.
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${htmlEscape(`${record.flow.name}: ${STATUS_LABEL[record.status] ?? record.status}`)}</title>`,
    `<style>${CSS}</style></head><body><main>`,
    `<h1>${htmlEscape(record.flow.name)} <span class="badge ${htmlEscape(record.status)}">${htmlEscape(STATUS_LABEL[record.status] ?? record.status)}</span></h1>`,
    `<p class="muted">${htmlEscape(summary)}${failedIndex >= 0 ? ` · first failure: <a href="#step-${failedIndex + 1}">${htmlEscape(record.steps[failedIndex].id)}</a>` : ''}</p>`,
    record.error ? `<pre>${htmlEscape(record.error)}</pre>` : '',
    typeof record.heal_of === 'string'
      ? `<p class="muted">Replay of the healing proposals of run ${htmlEscape(record.heal_of)}: it ran the proposed flow, not the file as it was. The file holds that flow only if the heal was applied.</p>`
      : '',
    drift,
    `<dl>${rows.map(([k, v]) => `<dt>${htmlEscape(k)}</dt><dd>${htmlEscape(v)}</dd>`).join('')}</dl>`,
    timelineSection(record, byStep, consoleMessages),
    record.opening || byStep.has('') || consoleMessages.has('')
      ? `<h2 id="opening">While opening the target</h2>${record.opening ? dom(record.opening) + evidence(record.opening) : ''}${consoleList('', record.opening?.console_counts)}${network('')}`
      : '',
    record.network_har === NETWORK_HAR
      ? `<p class="muted">Every request of the run, by step, is in ${NETWORK_HAR} next to this report (opens in a browser's network panel).</p>`
      : '',
    record.console_json === CONSOLE_JSON
      ? `<p class="muted">Every console message of the run (all levels), by step, is in ${CONSOLE_JSON} next to this report.</p>`
      : '',
    record.trace_json === TRACE_JSON
      ? `<p class="muted">The run's performance trace is in ${TRACE_JSON} next to this report (load it in the browser's Performance panel; each step is marked on its Timings track).</p>`
      : typeof record.trace_error === 'string'
        ? `<p class="muted">No performance trace: ${htmlEscape(record.trace_error)}</p>`
        : '',
    record.a11y_json === A11Y_JSON
      ? `<p class="muted">The page's accessibility tree after each step is in ${A11Y_JSON} next to this report (fields holding a secret keep only their role).</p>`
      : '',
    `<h2>Steps (${record.steps.length})</h2>`,
    record.steps.length === 0 ? '<p class="muted">No step ran.</p>' : `<ol class="steps">${record.steps.map(step).join('')}</ol>`,
    '</main></body></html>',
    ''
  ].join('\n')
}
