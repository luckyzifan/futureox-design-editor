// Run against the current desktop build: node frontend/design-desktop/test/specifications-2353.mjs
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { initSync, forma_decode_json, forma_encode_json } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'
import { certifiedPixels } from './desktop-review/window.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = path.resolve(desktop, '../design-client')
const requireClient = createRequire(path.join(client, 'package.json'))
const requireDesktop = createRequire(path.join(desktop, 'package.json'))
const { _electron, expect } = requireClient('@playwright/test')
const check = expect.configure({ timeout: 20000 })
const standalone = '# API contract\n\n- **Ready**\n\n> 客户端保留文字。\n\n```js\nconst valid = true\n```\n\n```bad!\n\n<example>Literal markup</example>\n'
const embedded = '# Design handoff\n\n1. Keep the canvas design.\n2. Preserve the Markdown source.\n'
await assertCurrentDesktopBuild(desktop)
initSync({ module: await readFile(path.join(client, 'public/kernel/design_kernel_bg.wasm')) })
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))

async function inWindow(scratch, work) {
  let app, child, failure
  try {
    app = await _electron.launch({ executablePath: requireDesktop('electron'),
      args: [desktop, '--desktop-isolated-profile'], cwd: desktop, chromiumSandbox: true,
      env: scratch.environment(environment), timeout: 90000 })
    child = app.process()
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.setContentSize(1440, 910)
      window.webContents.setBackgroundThrottling(false)
    })
    await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 90000 })
    await page.locator('.local-home').getByRole('button', { name: 'Figma', exact: true }).click()
    assert.equal(await page.evaluate(async () => (await navigator.gpu.requestAdapter()).info.isFallbackAdapter), false)
    return await work(page, app)
  } catch (error) { failure = error }
  finally { await closeTestElectron(scratch, app, child, { priorError: failure }) }
}

function state(page) {
  return page.getByTestId('canvas').evaluate(element => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    return { document: editor.authoredDocument, selection: editor.state.selection, view: editor.effectiveView() }
  })
}

const dialog = page => page.getByRole('dialog', { name: /^(Edit specification|编辑规格文档)$/ })
const specs = snapshot => Object.values(snapshot.document.nodes).filter(node => node.board?.kind === 'spec')
const save = page => dialog(page).getByRole('button', { name: /^(Save|保存)$/ }).click()

async function exportMarkdown(page, app, scratch, expected) {
  const destination = path.join(scratch.root, 'specification.md')
  await app.evaluate(({ BrowserWindow }, destination) => {
    const session = BrowserWindow.getAllWindows()[0].webContents.session
    session.once('will-download', (_event, item) => {
      globalThis.specificationDownloadName = item.getFilename()
      item.setSavePath(destination)
      item.once('done', (_event, state) => { globalThis.specificationDownload = state })
    })
  }, destination)
  await dialog(page).getByRole('button', { name: /^(Export Markdown|导出 Markdown)$/ }).click()
  await check.poll(() => app.evaluate(() => globalThis.specificationDownload)).toBe('completed')
  assert.equal(await app.evaluate(() => globalThis.specificationDownloadName), 'API contract.md')
  assert.deepEqual(await readFile(destination), Buffer.from(expected, 'utf8'))
}

const primary = await createTestScratch('specifications-2353-')
const bytes = await inWindow(primary, async (page, app) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const canvas = page.getByTestId('canvas')
  await page.getByTestId('home-new-specification').click()
  const firstDialog = dialog(page)
  await check(firstDialog.getByRole('textbox', { name: 'Markdown', exact: true })).toBeFocused()
  await firstDialog.getByRole('textbox', { name: 'Markdown', exact: true }).fill(standalone)
  await firstDialog.getByRole('textbox', { name: /^(Name|名称)$/ }).fill('API contract')
  const preview = firstDialog.getByRole('region', { name: /^(Preview|预览)$/ })
  await check(preview.getByRole('heading', { name: 'API contract' })).toBeVisible()
  await check(preview.locator('strong')).toHaveText('Ready')
  await check(preview.getByText('<example>Literal markup</example>', { exact: true })).toBeVisible()
  await exportMarkdown(page, app, primary, standalone)
  assert.notEqual(specs(await state(page))[0].text, standalone)
  await save(page)
  await check(firstDialog).toHaveCount(0)
  await waitForNativeZoomFrame(page, { timeoutMs: 90000 })
  const original = await state(page)
  const source = specs(original)[0]
  assert.equal(source.text, standalone)
  assert.equal(source.name, 'API contract')
  const box = await canvas.boundingBox()
  const view = original.view
  const point = {
    x: box.x + view.x + (source.transform[4] + 20) * view.zoom,
    y: box.y + view.y + (source.transform[5] + 12) * view.zoom,
  }
  await page.mouse.dblclick(point.x, point.y)
  await check(dialog(page).getByRole('textbox', { name: 'Markdown', exact: true })).toHaveValue(standalone)
  await dialog(page).getByRole('textbox', { name: 'Markdown', exact: true }).fill('# Discarded draft\n')
  await page.keyboard.press('Escape')
  await check(dialog(page)).toHaveCount(0)
  assert.deepEqual((await state(page)).document, original.document)

  await canvas.focus()
  await page.keyboard.press('r')
  await page.mouse.move(box.x + 65, box.y + 310)
  await page.mouse.down()
  try { await page.mouse.move(box.x + 138, box.y + 368, { steps: 5 }) }
  finally { await page.mouse.up() }
  await page.keyboard.press('v')
  await check.poll(async () => Object.values((await state(page)).document.nodes).some(node => node.kind === 'rectangle')).toBe(true)
  const design = await state(page)
  await page.getByTestId('canvas-specification').click()
  const embeddedDialog = dialog(page)
  await check(embeddedDialog.getByRole('textbox', { name: 'Markdown', exact: true })).toBeFocused()
  const template = await state(page)
  await embeddedDialog.getByRole('textbox', { name: 'Markdown', exact: true }).fill(embedded)
  await save(page)
  await check(embeddedDialog).toHaveCount(0)
  const final = await state(page)
  assert.equal(final.document.id, design.document.id)
  assert.deepEqual(specs(final).map(node => node.text).sort(), [standalone, embedded].sort())
  const finalRgba = await certifiedPixels(canvas, page)
  await canvas.focus()
  await page.keyboard.press('Meta+z')
  await check.poll(async () => (await state(page)).document).toEqual(template.document)
  assert.notEqual((await certifiedPixels(canvas, page)).hash, finalRgba.hash)
  await page.keyboard.press('Meta+Shift+z')
  await check.poll(async () => (await state(page)).document).toEqual(final.document)
  assert.deepEqual(await certifiedPixels(canvas, page), finalRgba)
  await page.keyboard.press('Meta+s')
  await check.poll(() => page.evaluate(async id => {
    const saved = await window.coreDesktop.workspace.open({ id })
    if (saved.status !== 'ok') return null
    const document = JSON.parse(saved.documentJson)
    return Object.values(document.nodes).filter(node => node.board?.kind === 'spec').map(node => node.text).sort()
  }, final.document.id)).toEqual([standalone, embedded].sort())
  const encoded = new Uint8Array(forma_encode_json(JSON.stringify(final.document)))
  assert.deepEqual(JSON.parse(forma_decode_json(encoded)), final.document)
  assert.deepEqual(errors, [])
  return encoded
})

const reopened = await createTestScratch('specifications-reopened-2353-')
await inWindow(reopened, async page => {
  const input = path.join(reopened.root, 'specifications.fd')
  await writeFile(input, bytes)
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(input)
  const canvas = page.getByTestId('canvas')
  await canvas.waitFor({ timeout: 90000 })
  await check.poll(async () => specs(await state(page)).length, { timeout: 90000 }).toBe(2)
  await waitForNativeZoomFrame(page, { timeoutMs: 90000 })
  assert.deepEqual(specs(await state(page)).map(node => node.text).sort(), [standalone, embedded].sort())
  const node = specs(await state(page)).find(node => node.text === embedded)
  await page.getByTestId('layer-' + node.id).click()
  await canvas.focus()
  await page.keyboard.press('Enter')
  await check(dialog(page).getByRole('textbox', { name: 'Markdown', exact: true })).toHaveValue(embedded)
  await page.keyboard.press('Escape')
  await check(dialog(page)).toHaveCount(0)
})
const result = { standalone: true, canvas: true, markdownFileExact: true, binaryRoundTrip: true,
  previewEscapesMarkup: true, undoRedoExactRgba: true, reopenedEditor: true, workspaceSaved: true }
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2))
console.log(JSON.stringify(result))
