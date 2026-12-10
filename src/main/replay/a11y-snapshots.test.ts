import { describe, expect, it, vi } from 'vitest'
import { A11ySnapshotter, MAX_A11Y_FILE_CHARS, MAX_TEXT_CHARS, READ_MS, a11yTree, secretByMarkup, walkDocument } from './a11y-snapshots'

/** A raw `Accessibility.getFullAXTree` node. */
const ax = (
  nodeId: string,
  role: string,
  opts: {
    name?: string
    /** The name's sources, as the browser reports them: [type, related backend ids]. Default: from an attribute. */
    from?: Array<[string, number[]?]>
    value?: string
    parent?: string
    children?: string[]
    ignored?: boolean
    backend?: number
    props?: Record<string, unknown>
  } = {}
): Record<string, unknown> => ({
  nodeId,
  role: { type: 'role', value: role },
  ...(opts.name !== undefined
    ? {
        name: {
          type: 'computedString',
          value: opts.name,
          sources: (opts.from ?? [['attribute']]).map(([type, related]) => ({
            type,
            value: { type: 'computedString', value: opts.name },
            ...(related ? { attributeValue: { type: 'idrefList', relatedNodes: related.map((b) => ({ backendDOMNodeId: b })) } } : {})
          }))
        }
      }
    : {}),
  ...(opts.value !== undefined ? { value: { type: 'string', value: opts.value } } : {}),
  ...(opts.parent !== undefined ? { parentId: opts.parent } : {}),
  childIds: opts.children ?? [],
  ...(opts.ignored ? { ignored: true } : {}),
  ...(opts.backend !== undefined ? { backendDOMNodeId: opts.backend } : {}),
  properties: Object.entries(opts.props ?? {}).map(([name, value]) => ({ name, value: { type: 'booleanOrUndefined', value } }))
})

const same = (t: string): string => t

describe('a11yTree', () => {
  it('nests the tree, lifts the children of ignored nodes and unnamed wrappers, and drops inline text boxes', () => {
    const nodes = [
      ax('1', 'RootWebArea', { name: 'Shop', children: ['2', '3'] }),
      ax('2', 'generic', { parent: '1', children: ['4'] }),
      ax('3', 'none', { parent: '1', ignored: true, children: ['5'] }),
      ax('4', 'button', { parent: '2', name: 'Buy', children: ['6'] }),
      ax('5', 'generic', { parent: '3', name: 'Named region' }),
      ax('6', 'StaticText', { parent: '4', name: 'Buy', children: ['7'] }),
      ax('7', 'InlineTextBox', { parent: '6', name: 'Buy' })
    ]
    expect(a11yTree(nodes, [], same)).toEqual({
      tree: {
        role: 'RootWebArea',
        name: 'Shop',
        children: [
          { role: 'button', name: 'Buy', children: [{ role: 'StaticText', name: 'Buy' }] },
          { role: 'generic', name: 'Named region' }
        ]
      },
      nodes: 4,
      dropped: 0
    })
  })

  it('keeps the states that say something: false only for checked/pressed/expanded/selected', () => {
    const nodes = [
      ax('1', 'RootWebArea', { children: ['2', '3'] }),
      ax('2', 'checkbox', { parent: '1', name: 'Agree', props: { checked: 'false', disabled: false, focusable: true, focused: true } }),
      ax('3', 'heading', { parent: '1', name: 'Title', props: { level: 2, invalid: 'false', url: 'https://x.test/?token=abc' } })
    ]
    const { tree } = a11yTree(nodes, [], same)
    expect(tree?.children, 'focusable and url are not kept; disabled/invalid false are defaults').toEqual([
      { role: 'checkbox', name: 'Agree', states: { checked: 'false', focused: true } },
      { role: 'heading', name: 'Title', states: { level: 2 } }
    ])
  })

  it('keeps only the role of a secret field and records nothing under it, wherever the subtree is listed', () => {
    const nodes = [
      // Children listed before their parent: the secret rule must not depend on order.
      ax('4', 'StaticText', { parent: '3', name: 'hunter2' }),
      ax('1', 'RootWebArea', { children: ['2', '3'] }),
      ax('2', 'textbox', { parent: '1', name: 'Email', value: 'a@b.test' }),
      ax('3', 'textbox', { parent: '1', name: 'Code hunter2', value: 'hunter2', backend: 77, children: ['4'], props: { focused: true } })
    ]
    const { tree, nodes: count } = a11yTree(nodes, [77], same)
    expect(tree?.children).toEqual([
      { role: 'textbox', name: 'Email', value: 'a@b.test' },
      { role: 'textbox', secret: true }
    ])
    expect(JSON.stringify(tree)).not.toContain('hunter2')
    expect(count).toBe(3)
  })

  it('scrubs every name, value and text state before cutting it', () => {
    const scrub = (t: string): string => t.replaceAll('sk-live-123', '[REDACTED:key]')
    const long = `sk-live-123 ${'x'.repeat(MAX_TEXT_CHARS * 2)}`
    const nodes = [
      ax('1', 'RootWebArea', { children: ['2'] }),
      ax('2', 'slider', { parent: '1', name: long, value: 'sk-live-123', props: { valuetext: 'at sk-live-123' } })
    ]
    const slider = a11yTree(nodes, [], scrub).tree?.children?.[0]
    expect(JSON.stringify(slider)).not.toContain('sk-live-123')
    expect(slider?.name?.startsWith('[REDACTED:key] xxx'), slider?.name?.slice(0, 40)).toBe(true)
    expect(slider?.name?.length, 'cut after the scrub, with an ellipsis').toBe(MAX_TEXT_CHARS + 1)
    expect(slider?.value).toBe('[REDACTED:key]')
    expect(slider?.states).toEqual({ valuetext: 'at [REDACTED:key]' })
  })

  it('counts the nodes past the limit in dropped, the whole subtree of a cut node included', () => {
    const nodes = [
      ax('1', 'RootWebArea', { children: ['2', '3'] }),
      ax('2', 'list', { parent: '1', children: ['4'] }),
      ax('4', 'listitem', { parent: '2', name: 'one' }),
      ax('3', 'list', { parent: '1', children: ['5', '6'] }),
      ax('5', 'listitem', { parent: '3', name: 'two' }),
      ax('6', 'listitem', { parent: '3', name: 'three', children: ['7'] }),
      ax('7', 'StaticText', { parent: '6', name: 'three' })
    ]
    const out = a11yTree(nodes, [], same, 3)
    expect(out.nodes).toBe(3)
    expect(out.dropped, JSON.stringify(out)).toBe(4)
    expect(out.tree?.children).toEqual([{ role: 'list', children: [{ role: 'listitem', name: 'one' }] }])
  })

  it('withholds names that could carry a secret field\'s text: holders named from contents, and labelledby a secret', () => {
    const nodes = [
      ax('1', 'RootWebArea', { name: 'Shop', from: [['relatedElement']], children: ['2', '5', '6', '7'], backend: 1 }),
      ax('2', 'row', { parent: '1', name: 'Code 481516', from: [['contents']], children: ['3'], backend: 2 }),
      ax('3', 'cell', { parent: '2', name: '481516', from: [['contents']], children: ['4'], backend: 3, props: { valuetext: '481516' } }),
      ax('4', 'textbox', { parent: '3', value: '481516', backend: 77 }),
      ax('5', 'button', { parent: '1', name: '481516', from: [['relatedElement', [77]]], backend: 5 }),
      ax('6', 'button', { parent: '1', name: 'Code 481516', from: [['relatedElement', [3]]], backend: 6 }),
      ax('7', 'button', { parent: '1', name: 'Save', from: [['contents']], backend: 7 })
    ]
    const { tree } = a11yTree(nodes, [77], same)
    expect(JSON.stringify(tree), 'the field\'s text appears nowhere').not.toContain('481516')
    expect(tree).toEqual({
      role: 'RootWebArea',
      name: 'Shop',
      children: [
        { role: 'row', name_withheld: true, children: [{ role: 'cell', name_withheld: true, children: [{ role: 'textbox', secret: true }] }] },
        { role: 'button', name_withheld: true },
        { role: 'button', name_withheld: true },
        { role: 'button', name: 'Save' }
      ]
    })
  })

  it('withholds a holder\'s name when the browser gives no name source (fail closed), keeps an aria-label', () => {
    const bare = (id: string, parent: string, children: string[]): Record<string, unknown> => ({
      nodeId: id,
      parentId: parent,
      role: { value: 'group' },
      name: { value: 'Card 4111' },
      childIds: children
    })
    const nodes = [
      ax('1', 'RootWebArea', { children: ['2', '4'] }),
      bare('2', '1', ['3']),
      ax('3', 'textbox', { parent: '2', backend: 77 }),
      ax('4', 'group', { parent: '1', name: 'Payment', from: [['attribute']], children: ['5'] }),
      ax('5', 'textbox', { parent: '4', backend: 78 })
    ]
    expect(a11yTree(nodes, [77, 78], same).tree?.children).toEqual([
      { role: 'group', name_withheld: true, children: [{ role: 'textbox', secret: true }] },
      { role: 'group', name: 'Payment', children: [{ role: 'textbox', secret: true }] }
    ])
  })

  it('cuts a very deep chain of unnamed wrappers at the depth limit instead of overflowing the stack', () => {
    const depth = 20_000
    const nodes = [ax('n0', 'RootWebArea', { children: ['n1'] })]
    for (let i = 1; i <= depth; i++) nodes.push(ax(`n${i}`, 'generic', { parent: `n${i - 1}`, children: i < depth ? [`n${i + 1}`] : ['leaf'] }))
    nodes.push(ax('leaf', 'button', { parent: `n${depth}`, name: 'Deep' }))
    const out = a11yTree(nodes, [], same)
    expect(out.tree, 'a tree, not a RangeError').toEqual({ role: 'RootWebArea' })
    expect(out.dropped, 'the button below the limit is counted').toBe(1)
  })

  it('gives no tree for an empty answer', () => {
    expect(a11yTree([], [], same)).toEqual({ nodes: 0, dropped: 0 })
  })
})

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>

/** A page with one secret element (backend 77) and a tree that `tree()` returns. */
function fakeClient(tree: () => unknown[], overrides: Partial<Record<string, Send>> = {}): { send: ReturnType<typeof vi.fn>; methods: string[] } {
  const methods: string[] = []
  const send = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    methods.push(method)
    const override = overrides[method]
    if (override) return override(method, params)
    switch (method) {
      case 'Runtime.evaluate':
        return { result: { type: 'object', subtype: 'array', objectId: 'list-1' } }
      case 'Runtime.getProperties':
        return { result: [{ name: '0', value: { objectId: 'el-1' } }, { name: 'length', value: { value: 1 } }] }
      case 'DOM.describeNode':
        return { node: { backendNodeId: 77 } }
      case 'Accessibility.getFullAXTree':
        return { nodes: tree() }
      case 'DOM.getDocument':
        return { root: { backendNodeId: 1, children: [{ backendNodeId: 77, nodeName: 'INPUT', attributes: ['type', 'text'] }] } }
      default:
        return {}
    }
  })
  return { send, methods }
}

const PAGE = (): unknown[] => [
  ax('1', 'RootWebArea', { name: 'Shop', children: ['2'] }),
  ax('2', 'textbox', { parent: '1', name: 'Code', value: 'hunter2', backend: 77 })
]

describe('secret fields by markup in the DOM tree', () => {
  it.each([
    ['a password input', { nodeName: 'INPUT', attributes: ['type', ' PassWord '] }, true],
    ['a one-time-code field', { nodeName: 'INPUT', attributes: ['autocomplete', 'one-time-code'] }, true],
    ['a new-password field', { nodeName: 'INPUT', attributes: ['AUTOCOMPLETE', 'New-Password'] }, true],
    ['a data-nawi-secret element', { nodeName: 'DIV', attributes: ['data-nawi-secret', ''] }, true],
    ['an element the probe marked', { nodeName: 'SPAN', attributes: ['data-nawi-secret-target', '1'] }, true],
    ['a text input', { nodeName: 'INPUT', attributes: ['type', 'text', 'autocomplete', 'email'] }, false],
    ['a div typed password', { nodeName: 'DIV', attributes: ['type', 'password'] }, false]
  ])('%s', (_what, node, secret) => {
    expect(secretByMarkup(node)).toBe(secret)
  })

  it('finds them inside closed shadow roots, frames, templates and pseudo elements alike, with every node id', () => {
    const doc = {
      backendNodeId: 1,
      children: [
        { backendNodeId: 2, nodeName: 'DIV', shadowRoots: [{ backendNodeId: 3, children: [{ backendNodeId: 4, nodeName: 'INPUT', attributes: ['type', 'password'] }] }] },
        { backendNodeId: 5, nodeName: 'IFRAME', contentDocument: { backendNodeId: 6, children: [{ backendNodeId: 7, nodeName: 'INPUT', attributes: ['autocomplete', 'current-password'] }] } },
        { backendNodeId: 8, nodeName: 'LI', pseudoElements: [{ backendNodeId: 9 }] },
        { backendNodeId: 10, nodeName: 'TEMPLATE', templateContent: { backendNodeId: 11 } }
      ]
    }
    const { all, secret } = walkDocument(doc)
    expect(secret.sort((a, b) => a - b)).toEqual([4, 7])
    expect([...all].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  })
})

describe('A11ySnapshotter', () => {
  it('names the secret fields to the browser, reads the tree, and points an unchanged tree at the step that had it', async () => {
    const { send, methods } = fakeClient(PAGE)
    const locators = [[{ id: 'code' }]]
    const snap = new A11ySnapshotter({ send } as never, 'S1', same, () => locators)
    await snap.capture('type', 10)
    await snap.capture('check', 20)
    expect(snap.file()).toEqual({
      version: 1,
      snapshots: [
        { step_id: 'type', t_ms: 10, tree: { role: 'RootWebArea', name: 'Shop', children: [{ role: 'textbox', secret: true }] }, nodes: 2 },
        { step_id: 'check', t_ms: 20, same_as: 'type' }
      ]
    })
    const evaluate = send.mock.calls.find(([m]) => m === 'Runtime.evaluate')
    expect(String(evaluate?.[1]?.expression), 'the run\'s secret locators reach the page').toContain(JSON.stringify(locators))
    expect(evaluate?.[1]?.returnByValue, 'elements come back as objects, not copies').toBe(false)
    expect(methods.slice(0, 3), 'the tree first, then the secret fields').toEqual(['Accessibility.getFullAXTree', 'DOM.getDocument', 'Runtime.evaluate'])
    const groups = send.mock.calls.filter(([m]) => m === 'Runtime.releaseObjectGroup').map(([, p]) => p?.objectGroup)
    expect(groups, 'every read releases its own handles, in a group of its own').toEqual([
      send.mock.calls.filter(([m]) => m === 'Runtime.evaluate')[0]?.[1]?.objectGroup,
      send.mock.calls.filter(([m]) => m === 'Runtime.evaluate')[1]?.[1]?.objectGroup
    ])
    expect(new Set(groups).size).toBe(2)
    expect(send.mock.calls.every(([, , sessionId]) => sessionId === 'S1'), 'every command goes to the run\'s page').toBe(true)
  })

  it('records a tree again once it changed, even back to an earlier one, against the last recorded tree', async () => {
    const trees = [PAGE(), [ax('1', 'RootWebArea', { name: 'Done' })], PAGE()]
    let i = 0
    const { send } = fakeClient(() => trees[i++]!)
    const snap = new A11ySnapshotter({ send } as never, undefined, same)
    for (const id of ['a', 'b', 'c']) await snap.capture(id, 0)
    expect(snap.file()?.snapshots.map((s) => [s.step_id, s.same_as ?? (s.tree ? 'tree' : 'none')])).toEqual([
      ['a', 'tree'],
      ['b', 'tree'],
      ['c', 'tree']
    ])
  })

  it.each([
    ['the page cannot list its secret fields (helpers gone)', { 'Runtime.evaluate': async () => ({ result: { type: 'object', subtype: 'null' } }) }],
    ['the listing threw in the page', { 'Runtime.evaluate': async () => ({ result: { type: 'object' }, exceptionDetails: { text: 'boom' } }) }],
    ['a listed element has no handle', { 'Runtime.getProperties': async () => ({ result: [{ name: '0', value: {} }] }) }],
    ['the browser cannot name an element', { 'DOM.describeNode': async () => ({ node: {} }) }]
  ])('fails closed when %s: no tree, never a tree without the secret rule', async (_why, overrides) => {
    const { send, methods } = fakeClient(PAGE, overrides as Partial<Record<string, Send>>)
    const snap = new A11ySnapshotter({ send } as never, undefined, same)
    await snap.capture('s1', 5)
    const [only] = snap.file()?.snapshots ?? []
    expect(only?.tree).toBeUndefined()
    expect(only?.error, JSON.stringify(only)).toMatch(/^not read: /)
    expect(JSON.stringify(snap.file()), 'nothing of the tree is kept').not.toContain('hunter2')
    expect(methods).toContain('Accessibility.getFullAXTree')
  })

  it('masks a field secret by its markup that the page itself cannot see (closed shadow root)', async () => {
    const { send } = fakeClient(PAGE, {
      'Runtime.getProperties': async () => ({ result: [] }),
      'DOM.getDocument': async () => ({
        root: { backendNodeId: 1, children: [{ backendNodeId: 5, shadowRoots: [{ backendNodeId: 6, children: [{ backendNodeId: 77, nodeName: 'INPUT', attributes: ['type', 'password'] }] }] }] }
      })
    })
    const snap = new A11ySnapshotter({ send } as never, undefined, same)
    await snap.capture('s1', 1)
    expect(snap.file()?.snapshots[0]?.tree?.children).toEqual([{ role: 'textbox', secret: true }])
  })

  it('reads again when a tree node is gone from the DOM read after it, and fails closed when the page keeps changing', async () => {
    let docs = 0
    const gone = { root: { backendNodeId: 1 } }
    const there = { root: { backendNodeId: 1, children: [{ backendNodeId: 77, nodeName: 'INPUT', attributes: [] }] } }
    const { send, methods } = fakeClient(PAGE, { 'DOM.getDocument': async () => (docs++ === 0 ? gone : there) })
    const snap = new A11ySnapshotter({ send } as never, undefined, same)
    await snap.capture('once', 1)
    expect(methods.filter((m) => m === 'Accessibility.getFullAXTree'), 'read twice').toHaveLength(2)
    expect(snap.file()?.snapshots[0]?.tree?.children, 'the second read is used').toEqual([{ role: 'textbox', secret: true }])

    const always = fakeClient(PAGE, { 'DOM.getDocument': async () => gone })
    const flaky = new A11ySnapshotter({ send: always.send } as never, undefined, same)
    await flaky.capture('never', 1)
    expect(flaky.file()?.snapshots[0]).toEqual({ step_id: 'never', t_ms: 1, error: 'not read: the page kept changing while its tree was read' })
  })

  it('stops keeping trees once the run has kept MAX_A11Y_FILE_CHARS of them', async () => {
    const big = 'x'.repeat(MAX_TEXT_CHARS - 1)
    let i = 0
    const perTree = JSON.stringify({ role: 'RootWebArea', children: Array.from({ length: 1000 }, () => ({ role: 'button', name: big })) }).length
    const { send } = fakeClient(() => [
      ax('1', 'RootWebArea', { children: Array.from({ length: 1000 }, (_, k) => `b${k}`) }),
      ...Array.from({ length: 1000 }, (_, k) => ax(`b${k}`, 'button', { parent: '1', name: k === 0 ? `${i++}` + big.slice(1) : big }))
    ])
    const snap = new A11ySnapshotter({ send } as never, undefined, same)
    const fits = Math.floor(MAX_A11Y_FILE_CHARS / perTree)
    for (let k = 0; k < fits + 2; k++) await snap.capture(`s${k}`, k)
    const snaps = snap.file()?.snapshots ?? []
    expect(snaps.filter((s) => s.tree).length).toBe(fits)
    expect(snaps.slice(fits).map((s) => s.error)).toEqual([
      `not kept: the run's accessibility snapshots reached ${MAX_A11Y_FILE_CHARS} characters`,
      `not kept: the run's accessibility snapshots reached ${MAX_A11Y_FILE_CHARS} characters`
    ])
  })

  it('records a tree again when only the dropped count changed', async () => {
    let n = 2
    const { send } = fakeClient(() => [ax('1', 'RootWebArea', { children: ['a', 'b', 'c'].slice(0, n++) }), ax('a', 'button', { parent: '1', name: 'A' }), ax('b', 'button', { parent: '1', name: 'B' }), ax('c', 'button', { parent: '1', name: 'C' })])
    // Two nodes kept at most: the root and A; B, then B and C, are dropped.
    const snap = new A11ySnapshotter({ send } as never, undefined, same, () => [], 2)
    await snap.capture('s1', 1)
    await snap.capture('s2', 2)
    expect(snap.file()?.snapshots.map((s) => [s.dropped, s.same_as])).toEqual([
      [1, undefined],
      [2, undefined]
    ])
  })

  it('records a failed command as the step\'s error, scrubbed, and goes on with the next step', async () => {
    let fail = true
    const { send } = fakeClient(PAGE, {
      'Accessibility.getFullAXTree': async () => {
        if (fail) {
          fail = false
          throw new Error('Target closed while reading hunter2')
        }
        return { nodes: PAGE() }
      }
    })
    const snap = new A11ySnapshotter({ send } as never, undefined, (t) => t.replaceAll('hunter2', '${secret.pw}'))
    await snap.capture('s1', 5)
    await snap.capture('s2', 6)
    const [first, second] = snap.file()?.snapshots ?? []
    expect(first).toEqual({ step_id: 's1', t_ms: 5, error: 'Target closed while reading ${secret.pw}' })
    expect(second?.tree?.role).toBe('RootWebArea')
  })

  it(`gives up on a read after ${READ_MS} ms, and stops reading after two slow reads in a row`, async () => {
    vi.useFakeTimers()
    try {
      const { send, methods } = fakeClient(PAGE, { 'Accessibility.getFullAXTree': () => new Promise(() => undefined) })
      const snap = new A11ySnapshotter({ send } as never, undefined, same)
      for (const id of ['s1', 's2']) {
        const done = snap.capture(id, 0)
        await vi.advanceTimersByTimeAsync(READ_MS)
        await done
      }
      const reads = methods.filter((m) => m === 'Accessibility.getFullAXTree').length
      await snap.capture('s3', 0)
      expect(methods.filter((m) => m === 'Accessibility.getFullAXTree').length, 'no third read').toBe(reads)
      expect(snap.file()?.snapshots.map((s) => s.error)).toEqual([
        `the accessibility tree took longer than ${READ_MS} ms`,
        `the accessibility tree took longer than ${READ_MS} ms`,
        `not read: 2 reads in a row took longer than ${READ_MS} ms`
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('has no file when no step was read', () => {
    expect(new A11ySnapshotter({ send: vi.fn() } as never, undefined, same).file()).toBeUndefined()
  })
})
