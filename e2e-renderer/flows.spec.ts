/**
 * User flows on the main window in a real browser, where focus, key activation and dialogs behave as they do in
 * the app: what each flow asks main to do, against the stub bridge.
 */
import { expect, test, type Page } from '@playwright/test'
import { callsTo, sampleItems, stubApi } from './api-stub'

const [SHOT, VIDEO] = sampleItems()

async function open(page: Page, rail: 'Capture' | 'Library', answers: Record<string, unknown> = {}): Promise<void> {
  await stubApi(page, { theme: 'light', items: sampleItems(), answers })
  await page.goto('/index.html')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: rail, exact: true }).click()
}

const card = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.describe('library, from the keyboard', () => {
  test('Delete then Enter cancels, because Cancel has focus', async ({ page }) => {
    await open(page, 'Library')
    await card(page, SHOT.name).click()
    await page.keyboard.press('Delete')
    const dialog = page.getByRole('dialog', { name: 'Delete this capture?' })
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Enter')

    await expect(dialog).toBeHidden()
    await expect(card(page, SHOT.name), 'the grid is still showing: nothing was opened').toBeFocused()
    expect(await callsTo(page, 'deleteLibraryItem')).toEqual([])
    expect(await callsTo(page, 'readItemBytes')).toEqual([])
  })

  test('confirming with Enter deletes, and Undo restores', async ({ page }) => {
    await open(page, 'Library', { deleteLibraryItem: SHOT, restoreLibraryItem: SHOT })
    await card(page, SHOT.name).click()
    await page.keyboard.press('Delete')
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).press('Enter')

    await expect(card(page, SHOT.name)).toBeHidden()
    expect(await callsTo(page, 'deleteLibraryItem')).toEqual([[SHOT.id]])

    await page.getByTestId('toast-action').click()
    await expect(card(page, SHOT.name)).toBeVisible()
    expect(await callsTo(page, 'restoreLibraryItem')).toEqual([[SHOT.id]])
  })

  test('Enter on another card’s Export exports it instead of opening the selection', async ({ page }) => {
    await open(page, 'Library')
    await card(page, SHOT.name).click()
    await page
      .getByRole('listitem')
      .filter({ hasText: VIDEO.name })
      .getByRole('button', { name: 'Export' })
      .press('Enter')

    await expect.poll(() => callsTo(page, 'exportOriginal')).toEqual([[VIDEO.id]])
    await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible()
  })

  test('F2 renames the selected capture', async ({ page }) => {
    await open(page, 'Library', { renameLibraryItem: { ...SHOT, name: 'Cart' } })
    await card(page, SHOT.name).click()
    await page.keyboard.press('F2')
    await page.getByRole('textbox', { name: 'Capture name' }).fill('Cart')
    await page.keyboard.press('Enter')

    await expect(card(page, 'Cart')).toBeVisible()
    expect(await callsTo(page, 'renameLibraryItem')).toEqual([[SHOT.id, 'Cart']])
  })
})

test.describe('recording', () => {
  const answers = {
    listSources: [{ id: 'screen:1', name: 'Display 1', thumbnail: 'data:,', appIcon: null, displayId: '1' }]
  }

  test('the chosen source and tracks are what main is asked to record', async ({ page }) => {
    await open(page, 'Capture', answers)
    await page.getByRole('button', { name: /^Record/ }).click()
    const picker = page.getByRole('dialog', { name: 'Choose what to record' })
    await picker.getByRole('checkbox', { name: 'Microphone' }).check()
    await picker.getByRole('button', { name: 'Display 1' }).click()

    await expect(picker).toBeHidden()
    await expect.poll(() => callsTo(page, 'startRecording')).toEqual([
      [{ sourceId: 'screen:1', tracks: { system: false, mic: true, camera: false }, countdown: true }]
    ])
  })

  test('Escape closes the source picker without recording', async ({ page }) => {
    await open(page, 'Capture', answers)
    await page.getByRole('button', { name: /^Record/ }).click()
    const picker = page.getByRole('dialog', { name: 'Choose what to record' })
    await expect(picker.getByRole('button', { name: 'Display 1' })).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(picker).toBeHidden()
    expect(await callsTo(page, 'startRecording')).toEqual([])
  })
})
