// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { LibraryItem } from '@shared/types'
import { defaultSettings } from '@shared/settings'
import { LibraryView } from './LibraryView'

/** The library grid: search, selection, the keyboard map, and the delete and rename dialogs. */

const item = (id: string, name: string, over: Partial<LibraryItem> = {}): LibraryItem => ({
  id,
  name,
  kind: 'image',
  captureKind: 'region',
  filePath: `/x/${id}.png`,
  width: 100,
  height: 50,
  size: 2048,
  durationMs: null,
  createdAt: '2026-01-15T10:00:00.000Z',
  annotations: null,
  ...over
})

const ITEMS = [
  item('a', 'Checkout page'),
  item('b', 'Sign-up flow', { kind: 'video', durationMs: 42_000 }),
  item('c', 'Settings screen')
]

const exportOriginal = vi.fn()

beforeEach(() => {
  exportOriginal.mockReset()
  exportOriginal.mockResolvedValue({ ok: true, value: '/home/u/out.png' })
  ;(window as unknown as { api: unknown }).api = {
    getSettings: async () => ({ ok: true, value: defaultSettings() }),
    onSettingsChanged: () => () => undefined,
    exportOriginal
  }
})
afterEach(cleanup)

function setup(over: Partial<Parameters<typeof LibraryView>[0]> = {}) {
  const props = {
    items: ITEMS,
    loading: false,
    error: null,
    onReload: vi.fn(),
    onOpen: vi.fn(),
    onDelete: vi.fn(async () => undefined),
    onRename: vi.fn(async () => undefined),
    notify: vi.fn(),
    onNewCapture: vi.fn(),
    ...over
  }
  const user = userEvent.setup()
  render(<LibraryView {...props} />)
  return { props, user, notify: vi.mocked(props.notify) }
}

const card = (name: string) => screen.getByRole('button', { name })
const cardRow = (name: string) => within(card(name).closest('li')!)

describe('states', () => {
  it('shows a skeleton while loading, never the empty state', () => {
    setup({ items: [], loading: true })
    expect(screen.getByTestId('library-skeleton')).toBeDefined()
    expect(screen.queryByText('No captures yet')).toBeNull()
  })

  it('offers a first capture when the library is empty', async () => {
    const { props, user } = setup({ items: [] })
    await user.click(screen.getByRole('button', { name: 'Take a capture' }))
    expect(props.onNewCapture).toHaveBeenCalled()
  })

  it('explains a failed index read and retries', async () => {
    const { props, user } = setup({ error: 'EACCES' })
    expect(screen.getByRole('alert').textContent).toContain('still on disk')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(props.onReload).toHaveBeenCalled()
  })

  it('filters by name, case-insensitively, and can clear a search with no match', async () => {
    const { user } = setup()
    const search = screen.getByRole('textbox', { name: 'Search captures' })
    await user.type(search, 'SIGN')
    expect(screen.queryByRole('button', { name: 'Checkout page' })).toBeNull()
    expect(card('Sign-up flow')).toBeDefined()

    await user.type(search, 'zzz')
    expect(screen.getByText('No matches')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(card('Checkout page')).toBeDefined()
  })
})

describe('keyboard', () => {
  it('moves the selection with arrows, Home and End, stopping at the ends', async () => {
    const { user } = setup()
    const pressed = () => ITEMS.filter((i) => card(i.name).getAttribute('aria-pressed') === 'true').map((i) => i.id)
    await user.click(card('Checkout page'))
    await user.keyboard('{ArrowLeft}')
    expect(pressed()).toEqual(['a'])
    await user.keyboard('{ArrowRight}')
    expect(pressed()).toEqual(['b'])
    await user.keyboard('{End}{ArrowRight}')
    expect(pressed()).toEqual(['c'])
    await user.keyboard('{Home}')
    expect(pressed()).toEqual(['a'])
  })

  it('focuses search with Ctrl+F, where Delete and arrows only edit the text', async () => {
    const { props, user } = setup()
    await user.click(card('Checkout page'))
    await user.keyboard('{Control>}f{/Control}')
    const search = screen.getByRole('textbox', { name: 'Search captures' })
    expect(document.activeElement).toBe(search)
    await user.keyboard('{Delete}{Backspace}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.keyboard('{Escape}')
    expect(document.activeElement).not.toBe(search)
    expect(props.onDelete).not.toHaveBeenCalled()
  })

  it('opens the focused card once with Enter', async () => {
    const { props, user } = setup()
    await user.click(card('Checkout page'))
    await user.keyboard('{Enter}')
    expect(props.onOpen).toHaveBeenCalledTimes(1)
    expect(props.onOpen).toHaveBeenCalledWith(ITEMS[0])
  })

  it('leaves Enter to a focused button instead of opening the selected capture', async () => {
    const { props, user } = setup()
    await user.click(card('Checkout page'))
    cardRow('Sign-up flow').getByRole('button', { name: 'Export' }).focus()
    await user.keyboard('{Enter}')
    expect(exportOriginal).toHaveBeenCalledWith('b')
    expect(props.onOpen).not.toHaveBeenCalled()
  })
})

describe('delete', () => {
  it('asks first, with Cancel focused, then deletes exactly that capture', async () => {
    const { props, user } = setup()
    await user.click(card('Sign-up flow'))
    await user.keyboard('{Delete}')
    const dialog = screen.getByRole('dialog', { name: 'Delete this capture?' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(props.onDelete).toHaveBeenCalledWith(ITEMS[1])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('cancels on Enter from the focused Cancel button, without opening the capture', async () => {
    const { props, user } = setup()
    await user.click(card('Checkout page'))
    await user.keyboard('{Delete}')
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(props.onOpen).not.toHaveBeenCalled()
    expect(props.onDelete).not.toHaveBeenCalled()
  })

  it('deletes on Enter from the focused Delete button', async () => {
    const { props, user } = setup()
    await user.click(card('Checkout page'))
    await user.keyboard('{Delete}')
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }).focus()
    await user.keyboard('{Enter}')
    expect(props.onDelete).toHaveBeenCalledWith(ITEMS[0])
    expect(props.onOpen).not.toHaveBeenCalled()
  })
})

describe('rename and export', () => {
  it('renames from F2, submitting with Enter', async () => {
    const { props, user } = setup()
    await user.click(card('Checkout page'))
    await user.keyboard('{F2}')
    const input = screen.getByRole('textbox', { name: 'Capture name' })
    await user.clear(input)
    await user.type(input, 'Cart{Enter}')
    expect(props.onRename).toHaveBeenCalledTimes(1)
    expect(props.onRename).toHaveBeenCalledWith(ITEMS[0], 'Cart')
  })

  it('reports where the export went, or what failed and that the original is safe', async () => {
    const { notify, user } = setup()
    await user.click(cardRow('Checkout page').getByRole('button', { name: 'Export' }))
    expect(notify).toHaveBeenLastCalledWith('Exported to /home/u/out.png')

    exportOriginal.mockResolvedValue({ ok: false, error: 'ENOSPC' })
    await user.click(cardRow('Checkout page').getByRole('button', { name: 'Export' }))
    const [message, tone] = notify.mock.calls.at(-1)!
    expect(tone).toBe('err')
    expect(message).toContain('original is still in your library')

    exportOriginal.mockResolvedValue({ ok: true, value: null })
    notify.mockClear()
    await user.click(cardRow('Checkout page').getByRole('button', { name: 'Export' }))
    expect(notify).not.toHaveBeenCalled()
  })
})
