/**
 * The annotation editor in a real browser (a real canvas and real key handling), against the stub bridge: what it
 * saves, and what its keys may do while a dialog is up. Pixel-level behaviour is e2e/annotation.spec.ts's.
 */
import { expect, test, type Page } from '@playwright/test'
import { canvas, encodePng } from '../src/main/mobile/fixtures/make-png'
import { callsTo, sampleItems, stubApi } from './api-stub'

const [SHOT] = sampleItems()
/** A blank PNG at the item's own size, so the editor fits it to the window as it does a real capture. */
const PNG = [...encodePng(canvas(SHOT.width, SHOT.height, [240, 240, 240]))]

async function openEditor(page: Page): Promise<void> {
  await stubApi(page, {
    theme: 'light',
    items: sampleItems(),
    answers: { readItemBytes: { data: PNG, mime: 'image/png' }, saveAnnotations: SHOT }
  })
  await page.goto('/index.html')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library', exact: true }).click()
  await page.getByRole('button', { name: SHOT.name, exact: true }).dblclick()
  await expect(page.getByLabel('Annotation canvas')).toBeVisible()
}

async function drawRectangle(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Rectangle', exact: true }).click()
  const box = (await page.getByLabel('Annotation canvas').boundingBox())!
  await page.mouse.move(box.x + 40, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 160, box.y + 120, { steps: 4 })
  await page.mouse.up()
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible()
}

/** The shape kinds in each save the editor has asked for. */
async function savedShapes(page: Page): Promise<string[][]> {
  const saves = await callsTo(page, 'saveAnnotations')
  return saves.map(([, doc]) => (doc as { shapes: { kind: string }[] }).shapes.map((s) => s.kind))
}

test('a drawn shape is saved with Ctrl+S, and undo takes it out again', async ({ page }) => {
  await openEditor(page)
  await drawRectangle(page)
  await page.keyboard.press('Control+s')
  await expect.poll(() => savedShapes(page)).toEqual([['rect']])

  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+s')
  await expect.poll(() => savedShapes(page)).toEqual([['rect'], []])
})

test('closing with unsaved work asks, and no key edits the image behind the question', async ({ page }) => {
  await openEditor(page)
  await drawRectangle(page)
  // Select the rectangle by its edge, then ask to close.
  await page.keyboard.press('v')
  const box = (await page.getByLabel('Annotation canvas').boundingBox())!
  await page.mouse.click(box.x + 40, box.y + 80)
  await page.keyboard.press('Control+w')

  const dialog = page.getByRole('dialog', { name: 'Discard unsaved changes?' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  await page.keyboard.press('Control+s')
  await expect.poll(() => savedShapes(page)).toEqual([['rect']])
})
