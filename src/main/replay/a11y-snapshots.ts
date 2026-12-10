/**
 * Roadmap DT1d (part 2): the page's accessibility tree after each step of a browser run, as `a11y.json` next to
 * run.json (opt-in: `nawi run --a11y`, run_flow `a11y: true`).
 *
 * What each snapshot is: the browser's own accessibility tree of the main frame (`Accessibility.getFullAXTree`, the
 * one the Accessibility panel shows), read once the step has finished, as a nested tree of `{ role, name, value,
 * states, children }`. Nodes the browser marks ignored and unnamed `generic`/`none` wrappers are left out (their
 * children move up), `InlineTextBox` nodes (layout detail) are dropped, and only the states that tell a person or an
 * agent something are kept (checked, disabled, expanded, focused, level, pressed, required, selected...). A step that
 * left the tree exactly as the previous snapshot had it gets `same_as: <that step's id>` instead of a copy.
 *
 * Secret-safe (FR-SEC.2), fail closed:
 * - **Fields holding a secret** keep their role and `secret: true` and nothing else (no name, value, states or
 *   children): elements secret by their markup (password, one-time-code and current/new-password fields,
 *   `data-nawi-secret`, the probe's marker), found in the browser's own DOM tree (`DOM.getDocument` piercing shadow
 *   roots, closed ones too, and same-origin frames), the fields this run typed a secret into and the fields its secret
 *   locators find (listed by the page without changing it, so the step's DOM counts stay the page's own, then named
 *   by `DOM.describeNode`), plus every accessibility node under them (`secretAxNodeIds`, the harvest's own rule).
 * - **Names that can carry a secret field's text are withheld** (`name_withheld: true`, children kept): a node that
 *   contains a secret field and takes its name from its contents (a table cell or button around the field), and a
 *   node named after a secret field or anything holding one (`aria-labelledby`).
 * - **The page may not change under the read.** The tree is read first, the secret fields listed after it; a tree
 *   node the DOM no longer has (rendered or replaced in between, possibly a secret field) fails the read, which is
 *   tried once more. When the secret fields cannot be listed (helpers missing, more than MAX_SECRET_ELEMENTS, a failed
 *   command) the step gets no tree, only `error`.
 * - **Every name, value and text state** passes the run's scrub (`scrub`: the flow's secret values, the Tier B
 *   pattern scan and the workspace's rules) before it is cut to MAX_TEXT_CHARS. URLs (`url` state) are not kept.
 *
 * Bounded: at most MAX_A11Y_NODES nodes per snapshot (the rest counted in `dropped`), MAX_A11Y_FILE_CHARS of trees
 * per run (later steps get `error`) and READ_MS per read; after two slow reads in a row the run stops reading the tree,
 * so steps are not held up for nothing. Best effort and never into the run's result.
 */

import { secretAxNodeIds } from '../harvest/snapshot'
import type { ReplayClient } from './replay'

/** One node of a step's accessibility tree. */
export interface A11yNode {
  role: string
  /** The accessible name, scrubbed. */
  name?: string
  /** The value (a text field's text, a slider's position), scrubbed. */
  value?: string
  /** The states the browser reported that say something (see KEPT_STATES); `false` only where it means something. */
  states?: Record<string, string | number | boolean>
  /** On or inside a field holding a secret: nothing but the role is recorded. */
  secret?: true
  /** The name (and value) would carry a secret field's text: not recorded. */
  name_withheld?: true
  children?: A11yNode[]
}

/** The tree after one step. */
export interface A11ySnapshot {
  step_id: string
  /** Milliseconds from the run's start when the tree was read. */
  t_ms: number
  /** The main frame's tree (its root is the page itself, role `RootWebArea`). */
  tree?: A11yNode
  /** Nodes in `tree`. */
  nodes?: number
  /** Nodes past MAX_A11Y_NODES (or nested deeper than MAX_DEPTH), counted but not kept. */
  dropped?: number
  /** The tree was the same as the one recorded after this earlier step. */
  same_as?: string
  /** Why the step has no tree. */
  error?: string
}

/** `a11y.json`. */
export interface A11yFile {
  version: 1
  snapshots: A11ySnapshot[]
}

export const MAX_A11Y_NODES = 3_000
/** A name, value or text state, after scrubbing. */
export const MAX_TEXT_CHARS = 500
/** Elements the page may name as secret before the read fails closed. */
export const MAX_SECRET_ELEMENTS = 500
/** How long one read (secret fields + tree) may take. */
export const READ_MS = 3_000
/** Serialized trees one run keeps (well under the 8 MiB MCP read limit's order); later steps say why they have none. */
export const MAX_A11Y_FILE_CHARS = 6_000_000
/** Deeper nodes are counted in `dropped` (pages nest a few dozen levels; this only stops runaway recursion). */
const MAX_DEPTH = 256
/** Slow reads in a row before the run stops reading. */
const SLOW_READS_TO_STOP = 2
const OBJECT_GROUP = 'nawi-a11y'

/** States kept, with whether `false` is worth writing (an unchecked checkbox is; "not disabled" is the default). */
const KEPT_STATES: ReadonlyMap<string, boolean> = new Map([
  ['checked', true],
  ['pressed', true],
  ['expanded', true],
  ['selected', true],
  ['disabled', false],
  ['focused', false],
  ['invalid', false],
  ['required', false],
  ['readonly', false],
  ['modal', false],
  ['multiselectable', false],
  ['hasPopup', false],
  ['level', false],
  ['valuemin', false],
  ['valuemax', false],
  ['valuetext', false]
])
/** Wrappers that say nothing unless named: their children take their place. */
const TRANSPARENT_ROLES = new Set(['generic', 'none', 'presentation'])
/** Layout detail under every text node: dropped with what is under it. */
const DROPPED_ROLES = new Set(['InlineTextBox'])

interface RawValue {
  type?: string
  value?: unknown
}

interface RawNameSource {
  type?: string
  value?: RawValue
  superseded?: boolean
  attributeValue?: { relatedNodes?: Array<{ backendDOMNodeId?: number }> }
  nativeSourceValue?: { relatedNodes?: Array<{ backendDOMNodeId?: number }> }
}

interface RawNode {
  nodeId?: string
  ignored?: boolean
  role?: RawValue
  name?: RawValue & { sources?: RawNameSource[] }
  value?: RawValue
  properties?: Array<{ name?: string; value?: RawValue }>
  parentId?: string
  childIds?: string[]
  backendDOMNodeId?: number
}

/** `promise`'s value, or `late` once `ms` passed (the promise is left to settle on its own). */
async function within<T, L>(promise: Promise<T>, ms: number, late: L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([promise, new Promise<L>((done) => (timer = setTimeout(() => done(late), ms)))]).finally(() =>
    clearTimeout(timer)
  )
}

function text(v: RawValue | undefined): string | undefined {
  if (!v || v.value === undefined || v.value === null) return undefined
  return typeof v.value === 'string' ? v.value : String(v.value)
}

/**
 * The nested tree of `rawNodes` (`Accessibility.getFullAXTree`'s nodes) with the rules in the file comment:
 * `secretBackendIds` are the DOM nodes holding a secret, `scrub` cleans each kept string.
 */
export function a11yTree(
  rawNodes: readonly unknown[],
  secretBackendIds: readonly number[],
  scrub: (text: string) => string,
  maxNodes = MAX_A11Y_NODES
): { tree?: A11yNode; nodes: number; dropped: number } {
  const nodes = rawNodes as RawNode[]
  const byId = new Map<string, RawNode>()
  for (const node of nodes) if (typeof node.nodeId === 'string') byId.set(node.nodeId, node)
  const secret = secretAxNodeIds(nodes, secretBackendIds)
  // Nodes holding a secret node (its ancestors), and the DOM nodes of both, for the name rules.
  const holders = new Set<string>()
  const secretOrHolderBackend = new Set<number>()
  for (const id of secret) {
    const node = byId.get(id)
    if (typeof node?.backendDOMNodeId === 'number') secretOrHolderBackend.add(node.backendDOMNodeId)
    let parentId = node?.parentId
    for (let hops = 0; parentId !== undefined && hops < 10_000 && !holders.has(parentId); hops++) {
      holders.add(parentId)
      const parent = byId.get(parentId)
      if (typeof parent?.backendDOMNodeId === 'number') secretOrHolderBackend.add(parent.backendDOMNodeId)
      parentId = parent?.parentId
    }
  }
  /** The node's name could carry a secret field's text (see the file comment). */
  const withheld = (node: RawNode): boolean => {
    const sources = (node.name?.sources ?? []).filter((src) => src.superseded !== true)
    const related = sources.flatMap((src) => [...(src.attributeValue?.relatedNodes ?? []), ...(src.nativeSourceValue?.relatedNodes ?? [])])
    if (related.some((r) => typeof r.backendDOMNodeId === 'number' && secretOrHolderBackend.has(r.backendDOMNodeId))) return true
    if (!holders.has(node.nodeId as string)) return false
    // A holder named from its contents, or whose name source the browser didn't say: fail closed.
    const named = sources.filter((src) => src.value !== undefined || src.attributeValue !== undefined)
    return named.length === 0 || named.some((src) => src.type === 'contents')
  }
  const root = nodes.find((n) => typeof n.nodeId === 'string' && (n.parentId === undefined || !byId.has(n.parentId)))
  let kept = 0
  let dropped = 0
  const seen = new Set<string>()

  const clean = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined
    const s = scrub(raw).trim()
    if (s === '') return undefined
    return s.length > MAX_TEXT_CHARS ? `${s.slice(0, MAX_TEXT_CHARS)}…` : s
  }

  /** Would `node` be a node of the output (not ignored, not an unnamed wrapper)? For `dropped`. */
  const keepable = (node: RawNode): boolean =>
    node.ignored !== true && !(TRANSPARENT_ROLES.has(text(node.role) ?? '') && !(text(node.name) ?? '').trim())
  /** Every node under `node` that would have been kept, for `dropped`. */
  const countUnder = (node: RawNode): number => {
    let n = 0
    const stack = [...(node.childIds ?? [])]
    while (stack.length > 0) {
      const id = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      const child = byId.get(id)
      if (!child) continue
      const role = text(child.role) ?? ''
      if (DROPPED_ROLES.has(role)) continue
      if (keepable(child)) n++
      stack.push(...(child.childIds ?? []))
    }
    return n
  }

  /** `node` as zero or more output nodes (a skipped node hands up its children). */
  const visit = (node: RawNode, depth: number): A11yNode[] => {
    const id = node.nodeId as string
    if (seen.has(id)) return []
    seen.add(id)
    const role = text(node.role) ?? 'unknown'
    if (DROPPED_ROLES.has(role)) return []
    if (depth > MAX_DEPTH) {
      // Before the wrappers are lifted, so a long chain of them cannot recurse without bound.
      dropped += (keepable(node) ? 1 : 0) + countUnder(node)
      return []
    }
    if (secret.has(id)) {
      if (node.ignored === true) return []
      if (kept >= maxNodes) {
        dropped++
        return []
      }
      kept++
      // Its subtree is all secret: not walked, not counted.
      return [{ role, secret: true }]
    }
    const childNodes = (): A11yNode[] => {
      const out: A11yNode[] = []
      for (const childId of node.childIds ?? []) {
        const child = byId.get(childId)
        if (child) out.push(...visit(child, depth + 1))
      }
      return out
    }
    const rawName = text(node.name)
    const hide = node.ignored !== true && rawName !== undefined && rawName !== '' && withheld(node)
    const name = hide ? undefined : clean(text(node.name))
    if (node.ignored === true || (TRANSPARENT_ROLES.has(role) && name === undefined && !hide)) return childNodes()
    if (kept >= maxNodes) {
      dropped += 1 + countUnder(node)
      return []
    }
    kept++
    const out: A11yNode = { role }
    if (name !== undefined) out.name = name
    if (hide) out.name_withheld = true
    const value = hide ? undefined : clean(text(node.value))
    if (value !== undefined) out.value = value
    const states: Record<string, string | number | boolean> = {}
    for (const prop of node.properties ?? []) {
      if (typeof prop.name !== 'string' || !KEPT_STATES.has(prop.name)) continue
      const v = prop.value?.value
      if (v === undefined || v === null) continue
      if ((v === false || v === 'false') && !KEPT_STATES.get(prop.name)) continue
      if (typeof v === 'boolean' || typeof v === 'number') states[prop.name] = v
      else if (!hide) {
        const s = clean(String(v))
        if (s !== undefined) states[prop.name] = s
      }
    }
    if (Object.keys(states).length > 0) out.states = states
    const children = childNodes()
    if (children.length > 0) out.children = children
    return [out]
  }

  if (!root) return { nodes: 0, dropped: 0 }
  const top = visit(root, 0)
  // The root is the page (RootWebArea), never transparent; guard anyway: a bare list gets a synthetic root.
  const tree = top.length === 1 ? top[0] : top.length > 1 ? { role: 'RootWebArea', children: top } : undefined
  return { ...(tree ? { tree } : {}), nodes: kept, dropped }
}

type ReadResult = { tree?: A11yNode; nodes: number; dropped: number } | { error: string }

/** A node of `DOM.getDocument`'s tree. */
interface DomNode {
  backendNodeId?: number
  nodeName?: string
  /** Flat `[name, value, name, value, …]`. */
  attributes?: string[]
  children?: DomNode[]
  shadowRoots?: DomNode[]
  contentDocument?: DomNode
  pseudoElements?: DomNode[]
  templateContent?: DomNode
}

const SECRET_AUTOCOMPLETE = new Set(['one-time-code', 'current-password', 'new-password'])

/** Is this element secret by its markup? The probe's isSecretElement rule (FR-SEC.2) plus its marker attribute. */
export function secretByMarkup(node: DomNode): boolean {
  const attrs = node.attributes ?? []
  const attr = (name: string): string | undefined => {
    for (let i = 0; i + 1 < attrs.length; i += 2) if (attrs[i]?.toLowerCase() === name) return attrs[i + 1]
    return undefined
  }
  if (attr('data-nawi-secret') !== undefined || attr('data-nawi-secret-target') !== undefined) return true
  if (node.nodeName?.toUpperCase() === 'INPUT' && attr('type')?.trim().toLowerCase() === 'password') return true
  const autocomplete = attr('autocomplete')?.trim().toLowerCase()
  return autocomplete !== undefined && SECRET_AUTOCOMPLETE.has(autocomplete)
}

/** Every backend node id in `root` (shadow roots, frames, pseudo elements included) and those secret by markup. */
export function walkDocument(root: DomNode | undefined): { all: Set<number>; secret: number[] } {
  const all = new Set<number>()
  const secret: number[] = []
  const stack: DomNode[] = root ? [root] : []
  while (stack.length > 0) {
    const node = stack.pop()!
    if (typeof node.backendNodeId === 'number') {
      all.add(node.backendNodeId)
      if (secretByMarkup(node)) secret.push(node.backendNodeId)
    }
    for (const branch of [node.children, node.shadowRoots, node.pseudoElements]) stack.push(...(branch ?? []))
    if (node.contentDocument) stack.push(node.contentDocument)
    if (node.templateContent) stack.push(node.templateContent)
  }
  return { all, secret }
}

/** Records the tree after each step (see the file comment). */
export class A11ySnapshotter {
  private readonly snapshots: A11ySnapshot[] = []
  /** The last recorded tree, serialized with its dropped count, and the step it was recorded for (for `same_as`). */
  private last: { key: string; stepId: string } | undefined
  private slowInARow = 0
  private chars = 0
  /** Each read has its own object group, so a late read releasing its handles never frees the next read's. */
  private reads = 0

  /**
   * `secretLocators` gives the selector lists of the fields this run typed a secret into (the page also remembers
   * the elements themselves); `scrub` cleans a string the way the rest of the run's evidence is cleaned.
   */
  constructor(
    private readonly client: ReplayClient,
    private readonly sessionId: string | undefined,
    private readonly scrub: (text: string) => string,
    private readonly secretLocators: () => readonly unknown[] = () => [],
    private readonly maxNodes = MAX_A11Y_NODES
  ) {}

  /** Read the tree after step `stepId` (at `tMs` on the run's clock). Never throws. */
  async capture(stepId: string, tMs: number): Promise<void> {
    const failed = (error: string): void => {
      this.snapshots.push({ step_id: stepId, t_ms: tMs, error })
    }
    if (this.slowInARow >= SLOW_READS_TO_STOP) {
      return failed(`not read: ${SLOW_READS_TO_STOP} reads in a row took longer than ${READ_MS} ms`)
    }
    if (this.chars >= MAX_A11Y_FILE_CHARS) return failed(`not kept: the run's accessibility snapshots reached ${MAX_A11Y_FILE_CHARS} characters`)
    const result = await within(
      this.read().catch((error: unknown): ReadResult => ({ error: error instanceof Error ? error.message : String(error) })),
      READ_MS,
      'late' as const
    )
    if (result === 'late') {
      this.slowInARow++
      return failed(`the accessibility tree took longer than ${READ_MS} ms`)
    }
    this.slowInARow = 0
    if ('error' in result) return failed(this.scrub(result.error).slice(0, MAX_TEXT_CHARS))
    const json = JSON.stringify(result.tree ?? null)
    const key = `${result.dropped}:${json}`
    if (this.last && this.last.key === key) {
      this.snapshots.push({ step_id: stepId, t_ms: tMs, same_as: this.last.stepId })
      return
    }
    if (this.chars + json.length > MAX_A11Y_FILE_CHARS) {
      this.chars = MAX_A11Y_FILE_CHARS
      return failed(`not kept: the run's accessibility snapshots reached ${MAX_A11Y_FILE_CHARS} characters`)
    }
    this.chars += json.length
    this.last = { key, stepId }
    this.snapshots.push({
      step_id: stepId,
      t_ms: tMs,
      ...(result.tree ? { tree: result.tree } : {}),
      nodes: result.nodes,
      ...(result.dropped > 0 ? { dropped: result.dropped } : {})
    })
  }

  /** The run's `a11y.json`; undefined when no step was read. */
  file(): A11yFile | undefined {
    return this.snapshots.length > 0 ? { version: 1, snapshots: [...this.snapshots] } : undefined
  }

  /** The tree, then the secret fields; once more when the page changed in between (see the file comment). */
  private async read(): Promise<ReadResult> {
    let changed = false
    for (let attempt = 0; attempt < 2; attempt++) {
      const ax = await this.client.send<{ nodes?: unknown[] }>('Accessibility.getFullAXTree', {}, this.sessionId)
      const nodes = ax.nodes ?? []
      const { root } = await this.client.send<{ root?: DomNode }>('DOM.getDocument', { depth: -1, pierce: true }, this.sessionId)
      const dom = walkDocument(root)
      const typed = await this.listedSecrets()
      if (typeof typed === 'string') return { error: typed }
      changed = (nodes as RawNode[]).some((n) => typeof n.backendDOMNodeId === 'number' && !dom.all.has(n.backendDOMNodeId))
      if (!changed) return a11yTree(nodes, [...dom.secret, ...typed], this.scrub, this.maxNodes)
    }
    return { error: 'not read: the page kept changing while its tree was read' }
  }

  /** The backend node ids of the fields the run typed a secret into, or why they could not be listed. */
  private async listedSecrets(): Promise<number[] | string> {
    const lists = JSON.stringify(this.secretLocators())
    const objectGroup = `${OBJECT_GROUP}-${++this.reads}`
    try {
      const listed = await this.client.send<{ result?: { objectId?: string; subtype?: string }; exceptionDetails?: unknown }>(
        'Runtime.evaluate',
        {
          expression: `(() => { const r = window.__nawiReplay; return r && r.secretElements ? r.secretElements(${lists}, ${MAX_SECRET_ELEMENTS}) : null })()`,
          objectGroup,
          returnByValue: false
        },
        this.sessionId
      )
      const objectId = listed.result?.objectId
      if (listed.exceptionDetails || objectId === undefined || listed.result?.subtype !== 'array') {
        return 'not read: the page could not list the fields it received a secret in'
      }
      const { result: props = [] } = await this.client.send<{
        result?: Array<{ name?: string; value?: { objectId?: string } }>
      }>('Runtime.getProperties', { objectId, ownProperties: true }, this.sessionId)
      const ids: number[] = []
      for (const prop of props) {
        if (typeof prop.name !== 'string' || !/^\d+$/.test(prop.name)) continue
        const elementId = prop.value?.objectId
        if (elementId === undefined) return 'not read: a secret field could not be named'
        const described = await this.client.send<{ node?: { backendNodeId?: number } }>(
          'DOM.describeNode',
          { objectId: elementId },
          this.sessionId
        )
        const id = described.node?.backendNodeId
        if (typeof id !== 'number') return 'not read: a secret field could not be named'
        ids.push(id)
      }
      return ids
    } finally {
      await this.client.send('Runtime.releaseObjectGroup', { objectGroup }, this.sessionId).catch(() => undefined)
    }
  }
}
