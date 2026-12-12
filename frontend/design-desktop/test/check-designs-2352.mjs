// Run with the current desktop build: node frontend/design-desktop/test/check-designs-2352.mjs
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { forma_decode_json, forma_encode_json, initSync } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { certifiedPixels, importLocal, openBuild, samplePixels, withReviewWindow } from './desktop-review/window.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const primary = process.platform === 'darwin' ? 'Meta' : 'Control'
const fixtureDir = await mkdtemp(path.join(tmpdir(), 'futureox-check-designs-2352-'))
const build = await openBuild(root)
initSync({ module: await readFile(path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')) })
const fixturePath = path.join(fixtureDir, 'Design review.fd')
const library = '3547bb78-d5df-4de3-b890-8ee5f15c43c5'
const missing = '72a9ee97-fdcf-4684-a2ae-f481a8610404'
const uuid = serial => 'a2352000-0000-4000-a000-' + String(serial).padStart(12, '0')
const style = { fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35,
  letterSpacing: 0, wrap: true, align: 'start', direction: 'auto' }
const shape = (serial, kind, name, x, y, width, height, color) => ({
  id: uuid(serial), kind, name, width, height, transform: [1, 0, 0, 1, x, y], children: [],
  visible: true, locked: false, opacity: 1, blend: 'normal',
  fills: [{ id: uuid(serial + 100), kind: 'solid', color, opacity: 1, visible: true,
    angle: 0, stops: [], fit: 'cover', blend: 'normal' }],
  strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: false, mask: false,
  points: 5, innerRadius: .45, text: '', fontSize: 16,
})
const section = shape(1, 'section', 'Release review', 55, 70, 490, 300, '#f4f5f7')
section.devStatus = 'ready'
const first = shape(2, 'rectangle', 'First card', 42, 58, 92, 64, '#d24559')
const second = shape(3, 'rectangle', 'Second card', 175, 58, 92, 64, '#d24559')
const text = shape(4, 'text', 'Review note', 42, 153, 260, 36, '#c5c5c5')
text.text = 'Review this text'
text.textStyle = { ...style }
const copied = shape(5, 'rectangle', 'Copied from library', 312, 58, 105, 64, '#656565')
copied.bindings = { 'fills.0.color': missing + '/gray' }
section.children = [first.id, second.id, text.id, copied.id]
const source = shape(6, 'frame', 'Source component', 0, 0, 100, 54, '#f8ba22')
source.component = { variants: {}, properties: {} }
const placement = shape(7, 'frame', 'Library component', 580, 135, 100, 54, '#f8ba22')
placement.instance = { componentId: source.id, overrides: {}, propertyValues: {} }
const variable = (name, kind, value, scopes) => ({ name, collection: 'tokens', kind, scopes, values: { base: value } })
const document = {
  schemaVersion: 39, rasterProfile: 'analytic', id: uuid(0), name: 'Design review',
  pages: [
    { id: uuid(90), name: 'Review', background: '#ffffff', children: [section.id, placement.id] },
    { id: uuid(91), name: 'Brand kit', background: '#ffffff', children: [source.id] },
  ],
  nodes: Object.fromEntries([section, first, second, text, copied, source, placement].map(item => [item.id, item])),
  designSystem: {
    collections: { tokens: { name: 'Tokens', modes: ['base'], defaultMode: 'base' } },
    variables: {
      rose: variable('Brand / Rose', 'color', '#d24559', ['SHAPE_FILL']),
      teal: variable('Brand / Teal', 'color', '#006b67', ['SHAPE_FILL']),
      [library + '/gold']: variable('Brand / Gold', 'color', '#f8ba22', ['SHAPE_FILL']),
      [missing + '/gray']: variable('Copied / Gray', 'color', '#656565', ['SHAPE_FILL']),
      dimension: variable('Size / Card', 'number', 96, ['WIDTH_HEIGHT']),
      corner: variable('Corner / Small', 'number', 6, ['CORNER_RADIUS']),
    },
    styles: { body: { name: 'Body / Review', kind: 'text', value: { ...style, weight: 500, fontSize: 20 } } },
    activeModes: {},
    libraries: { [library]: { name: 'Brand kit', version: 1, digest: '0'.repeat(64),
      componentIds: [source.id], nodeMap: { [uuid(8)]: source.id }, pageId: uuid(91) } },
  },
}

function readEditor(canvas) {
  return canvas.evaluate(element => {
    let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (owner && !owner.memoizedProps?.editor) owner = owner.return
    const editor = owner.memoizedProps.editor
    return { doc: editor.authoredDocument, selection: editor.state.selection, revision: editor.state.version,
      view: editor.effectiveView() }
  })
}

async function searchCommand(page, name) {
  await page.keyboard.press(primary + '+k')
  const search = page.locator('.command-search-dialog input')
  await search.fill(name)
}
const checks = page => page.getByRole('dialog', { name: /^(Check designs|检查设计)$/ })
const tabNames = { Colors: /^(Colors|颜色)/, Dimensions: /^(Dimensions|尺寸)/,
  Typography: /^(Typography|文字)/, Components: /^(Components|组件)/ }
const chooseTab = (panel, name) => panel.getByRole('tab', { name: tabNames[name] }).click()
const rows = (panel, field) => panel.locator(`[data-check-field="${field}"]`)
const close = panel => panel.getByRole('button', { name: /^(Close design check|关闭设计检查)$/ }).click()
const applyOne = row => row.getByRole('button', { name: /^(Apply|应用)$/ })
const applyAll = panel => panel.getByRole('button', { name: /^(Apply all|全部应用)$/ })
const settings = panel => panel.getByText(/^(Settings|设置)$/).click()

async function openFixture(window, mode) {
  try { return await importLocal(window, fixturePath, 'Design review.fd', mode) }
  catch (error) {
    const message = await window.page.locator('.local-home-error').textContent({ timeout: 1000 }).catch(() => null)
    if (message) throw Error(message, { cause: error })
    throw error
  }
}

try {
  await writeFile(fixturePath, new Uint8Array(forma_encode_json(JSON.stringify(document))))
  const result = await withReviewWindow(build, { timeoutMs: 140_000 }, async window => {
    const { page, expect } = window
    const { canvas } = await openFixture(window, 'Figma')
    const shapeRow = page.getByTestId('layer-' + section.id)
    await shapeRow.click()
    await expect.poll(async () => (await readEditor(canvas)).selection).toEqual([section.id])
    const original = await readEditor(canvas)
    await page.getByRole('button', { name: /^(Check designs|检查设计)$/ }).click()
    let panel = checks(page)
    await expect(panel).toBeVisible()
    await expect(panel.getByText(/^(5 layers checked|已检查 5 个图层)$/)).toBeVisible()
    await chooseTab(panel, 'Colors')
    const missingRow = panel.locator('[data-check-reason="missing-library"]')
    await expect(missingRow.getByText(/^(Source library is missing from this document|来源库未加入文件)$/)).toBeVisible()
    const fill = rows(panel, 'fills.0.color').filter({ hasText: 'First card' })
    await expect(fill.getByRole('combobox').locator('option:checked')).toHaveText(/Brand \/ Rose.*(Match|完全匹配)/)
    const before = await certifiedPixels(canvas, page)
    await fill.getByRole('combobox').selectOption('teal')
    await fill.getByRole('button', { name: /^(Preview Fill 1|预览填充 1)$/ }).hover()
    await expect(canvas.locator('[data-design-check-highlight]')).toHaveCount(2)
    await expect(canvas).toHaveAttribute('data-design-check-preview', 'true', { timeout: 25000 })
    const proposed = await samplePixels(canvas, '.kernel-compositor', true)
    assert.notEqual(proposed.hash, before.hash)
    assert.deepEqual(await readEditor(canvas), original)
    await panel.getByRole('heading').hover()
    await expect.poll(async () => (await certifiedPixels(canvas, page)).hash).toBe(before.hash)
    await applyOne(fill).click()
    await expect.poll(async () => (await readEditor(canvas)).doc.nodes[first.id].bindings?.['fills.0.color']).toBe('teal')
    assert.equal((await readEditor(canvas)).doc.nodes[second.id].bindings?.['fills.0.color'], 'teal')
    await close(panel)
    const colorCommit = await readEditor(canvas)
    assert.equal(colorCommit.revision, original.revision + 1)
    await expect.poll(async () => (await certifiedPixels(canvas, page)).hash).toBe(proposed.hash)
    await canvas.focus()
    await page.keyboard.press(primary + '+z')
    await expect.poll(async () => (await readEditor(canvas)).doc).toEqual(original.doc)
    await expect.poll(async () => (await certifiedPixels(canvas, page)).hash).toBe(before.hash)
    await page.keyboard.press(primary + '+Shift+z')
    await expect.poll(async () => (await readEditor(canvas)).doc).toEqual(colorCommit.doc)

    // A real canvas context click on a shape reaches the same check as Commands.
    const live = await readEditor(canvas)
    const box = await canvas.boundingBox()
    const x = box.x + live.view.x + (section.transform[4] + first.transform[4] + 15) * live.view.zoom
    const y = box.y + live.view.y + (section.transform[5] + first.transform[5] + 15) * live.view.zoom
    await page.mouse.click(x, y, { button: 'right' })
    await page.getByRole('menuitem', { name: /^(Check designs|检查设计)$/ }).click()
    panel = checks(page)
    await expect(panel.getByText(/^(1 layers? checked|已检查 1 个图层)$/)).toBeVisible()
    await chooseTab(panel, 'Dimensions')
    await expect(rows(panel, 'width').getByRole('combobox').locator('option:checked')).toHaveText(/Size \/ Card.*96/)
    const beforeDimensions = await readEditor(canvas)
    await applyAll(panel).click()
    try { await expect.poll(async () => (await readEditor(canvas)).doc.nodes[first.id].bindings?.width).toBe('dimension') }
    catch (error) {
      const alert = await panel.getByRole('alert').allTextContents()
      const message = await canvas.evaluate(element => {
        let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
        while (owner && !owner.memoizedProps?.editor) owner = owner.return
        return owner.memoizedProps.editor.state.message
      })
      throw Error(`Dimension commit failed: ${JSON.stringify({ alert, message })}`, { cause: error })
    }
    await close(panel)
    const dimensionsCommit = await readEditor(canvas)
    assert.equal(dimensionsCommit.revision, beforeDimensions.revision + 1)
    assert.equal(dimensionsCommit.doc.nodes[first.id].width, 96)
    assert.equal(dimensionsCommit.doc.nodes[first.id].bindings.height, 'dimension')
    for (let i = 0; i < 4; i++) assert.equal(dimensionsCommit.doc.nodes[first.id].bindings['radii.' + i], 'corner')
    assert.equal(dimensionsCommit.doc.nodes[second.id].width, 92)

    await shapeRow.click()
    await canvas.focus()
    await searchCommand(page, 'Check designs')
    await page.locator('[data-command="check-designs"]').click()
    panel = checks(page)
    await chooseTab(panel, 'Typography')
    await applyOne(rows(panel, 'textStyle')).click()
    await expect.poll(async () => (await readEditor(canvas)).doc.nodes[text.id].fontSize).toBe(20)
    assert.equal((await readEditor(canvas)).doc.nodes[text.id].styleRefs.textStyle, 'body')
    await settings(panel)
    await panel.getByLabel(/^(Contrast|对比度)$/).selectOption('AAA')
    await chooseTab(panel, 'Colors')
    await expect(rows(panel, 'Contrast')).toContainText('WCAG AAA')
    await close(panel)

    await page.getByTestId('layer-' + placement.id).click()
    await canvas.focus()
    await searchCommand(page, 'Check designs')
    await page.locator('[data-command="check-designs"]').click()
    panel = checks(page)
    await settings(panel)
    await panel.getByRole('checkbox', { name: 'Brand kit', exact: true }).uncheck()
    await chooseTab(panel, 'Components')
    await expect(panel.getByText(/^(Source library is excluded from this check|来源库未加入本次检查)$/)).toBeVisible()
    await expect(applyAll(panel)).toBeDisabled()
    await close(panel)
    await canvas.focus()
    await searchCommand(page, 'Detach instance')
    await page.locator('[data-command="detach-instance"]').click()
    await expect.poll(async () => (await readEditor(canvas)).doc.nodes[placement.id].instance ?? null).toBeNull()
    await canvas.focus()
    await searchCommand(page, 'Check designs')
    await page.locator('[data-command="check-designs"]').click()
    panel = checks(page)
    await chooseTab(panel, 'Components')
    await expect(panel.getByText(/^(Component detached from its source library|组件已与来源库分离)$/)).toBeVisible()
    await close(panel)
    const finished = (await readEditor(canvas)).doc
    const persisted = JSON.parse(forma_decode_json(forma_encode_json(JSON.stringify(finished))))
    assert.equal(persisted.nodes[first.id].bindings['fills.0.color'], 'teal')
    assert.equal(persisted.nodes[text.id].styleRefs.textStyle, 'body')
    assert.equal(persisted.designSystem.sketchContainers.detachedLibraryComponents[placement.id], library)
    const saved = path.join(window.scratch.root, 'checked-design.fd')
    await window.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, saved)
    await canvas.focus()
    await page.keyboard.press(`${primary}+Shift+s`)
    await expect.poll(async () => (await readFile(saved).catch(() => Buffer.alloc(0))).length).toBeGreaterThan(0)
    return { contextMenu: true, commandSearch: true, sectionStatusAction: true, matching: true, selectedAlternative: true,
      livePreview: true, previewHistoryClean: true, exactUndoGpu: true, applyAll: true, typography: true,
      contrastAAA: true, missingLibrary: true, excludedComponent: true, detachedComponent: true, fdRoundtrip: true }
  })
  const negative = await withReviewWindow(build, { timeoutMs: 60_000 }, async window => {
    const { page, expect } = window
    const { canvas } = await openFixture(window, 'Sketch')
    await canvas.focus()
    await searchCommand(page, 'Check designs')
    await expect(page.locator('[data-command="check-designs"]')).toHaveCount(0)
    return { sketchControl: true }
  })
  const evidence = { ...result, ...negative }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence))
} finally {
  await rm(fixtureDir, { recursive: true, force: true })
}
