// Run against the current macOS desktop build: node frontend/design-desktop/test/sketch-typography-2203.mjs
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { forma_decode_json, forma_encode_json, initSync } from '../../design-client/src/generated/design-kernel/design_kernel.js'
import { certifiedPixels, importLocal, openBuild, withReviewWindow } from './desktop-review/window.mjs'

assert.equal(process.platform, 'darwin')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const build = await openBuild(root)
const files = await mkdtemp(path.join(tmpdir(), 'futureox-sketch-typography-2203-'))
const uuid = serial => 'a2203000-0000-4000-a000-' + String(serial).padStart(12, '0')
const specimen = uuid(1)
const anchor = uuid(2)
const document = {
  id: uuid(0), name: 'Sketch typography', schemaVersion: 39, rasterProfile: 'analytic',
  pages: [{ id: uuid(10), name: 'Typography', background: '#ffffff', children: [specimen, anchor] }],
  nodes: {
    [specimen]: {
      id: specimen, name: 'Editing specimen', kind: 'text', width: 280, height: 135,
      transform: [1, 0, 0, 1, 95, 96], children: [], visible: true, locked: false, opacity: 1, blend: 'normal',
      fills: [{ id: uuid(100), kind: 'solid', color: '#273943', opacity: 1, visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal' }],
      strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: false, mask: false, points: 5, innerRadius: .45,
      text: 'AV Office\nSecond line', fontSize: 28, textStyle: {
        fontId: 'default', fallbacks: [], weight: 400, wrap: true, align: 'start', direction: 'auto', letterSpacing: 0, lineHeight: 1.35,
      },
    },
    [anchor]: {
      id: anchor, name: 'Reference rectangle', kind: 'rectangle', width: 110, height: 81,
      transform: [1, 0, 0, 1, 430, 110], children: [], visible: true, locked: false, opacity: 1, blend: 'normal',
      fills: [{ id: uuid(101), kind: 'solid', color: '#e5cf9a', opacity: 1, visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal' }],
      strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, mask: false, points: 5, innerRadius: .45,
      text: '', fontSize: 28,
    },
  },
}
const state = canvas => canvas.evaluate((element, specimen) => {
  let owner = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
  while (owner && !owner.memoizedProps?.editor) owner = owner.return
  const editor = owner.memoizedProps.editor
  return { doc: editor.authoredDocument, node: editor.authoredDocument.nodes[specimen], tool: editor.state.tool }
}, specimen)

function menuAccess(app, labels, action = false) {
  return app.evaluate(({ Menu, BrowserWindow }, { labels, action }) => {
    const find = (items, alternatives) => items.find(item => alternatives.includes(item.label))
    let item = find(Menu.getApplicationMenu().items, ['Text', '文本', '文字', '字符'])
    for (const names of labels) item = item?.submenu && find(item.submenu.items, names)
    if (!item) throw Error('Required native Sketch typography item missing')
    const window = BrowserWindow.getAllWindows()[0]
    if (!window.isVisible()) throw Error('Expected a real editor window')
    if (action) item.click(item, window)
    return { label: item.label, accelerator: item.accelerator ?? null, items: item.submenu?.items.map(item => item.label) ?? [] }
  }, { labels, action })
}
const click = (app, ...labels) => menuAccess(app, labels, true)
const keyboard = {
  bigger: 'Alt+Meta+Equal', smaller: 'Alt+Meta+Minus', tighten: 'Control+Alt+t', loosen: 'Control+Alt+l',
}

try {
  initSync({ module: await readFile(path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm')) })
  const fixture = path.join(files, 'Sketch typography.fd')
  await writeFile(fixture, new Uint8Array(forma_encode_json(JSON.stringify(document))))
  const sketch = await withReviewWindow(build, { timeoutMs: 130000 }, async window => {
    const { page, app, expect } = window
    const { canvas } = await importLocal(window, fixture, 'Sketch typography.fd', 'Sketch')
    await certifiedPixels(canvas, page)
    const textMenu = await menuAccess(app, [])
    assert.ok(textMenu.items.length >= 13)
    const bigger = ['Bigger', '增大字号'], smaller = ['Smaller', '减小字号'], kern = ['Kern', '字距']
    const align = ['Align', '对齐'], list = ['List Type', '列表类型'], ligature = ['Ligature', '连字']
    assert.match((await menuAccess(app, [bigger])).accelerator, /Alt\+Command\+=/)
    assert.match((await menuAccess(app, [kern, ['Tighten', '收紧']])).accelerator, /Control\+Alt\+T/)
    await page.getByTestId('layer-' + specimen).click()
    await canvas.focus()
    await click(app, ['Bold', '加粗'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.weight).toBe(700)
    await page.keyboard.press('Meta+b')
    await expect.poll(async () => (await state(canvas)).node.textStyle.weight).toBe(400)
    await click(app, ['Italic', '斜体'])
    await expect.poll(async () => (await state(canvas)).node.textRuns?.some(run => run.italic) ?? false).toBe(true)
    await page.keyboard.press('Meta+i')
    await expect.poll(async () => (await state(canvas)).node.textRuns?.some(run => run.italic) ?? false).toBe(false)
    await page.keyboard.press(keyboard.bigger)
    await expect.poll(async () => (await state(canvas)).node.fontSize).toBe(29)
    await page.keyboard.press(keyboard.smaller)
    await expect.poll(async () => (await state(canvas)).node.fontSize).toBe(28)
    await page.keyboard.press(keyboard.tighten)
    await expect.poll(async () => (await state(canvas)).node.textStyle.letterSpacing).toBe(-.385)
    await page.keyboard.press(keyboard.loosen)
    await expect.poll(async () => (await state(canvas)).node.textStyle.letterSpacing).toBe(0)
    await page.keyboard.press('Shift+Meta+Backslash')
    await expect.poll(async () => (await state(canvas)).node.textStyle.align).toBe('center')
    await page.keyboard.press('Meta+Shift+7')
    await expect.poll(async () => (await state(canvas)).node.textStyle.list).toBe('ordered')
    await click(app, list, ['Bullet', '项目符号'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.list).toBe('bullet')
    await click(app, list, ['List Options…', '列表选项…'])
    await expect(page.locator('[data-testid="sketch-list-options-dialog"]')).toBeVisible()
    await expect(page.locator('[data-testid="sketch-list-options-kind"]')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-testid="sketch-list-options-dialog"]')).toHaveCount(0)
    await canvas.focus()
    await click(app, list, ['None', '无'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.list ?? null).toBeNull()
    await click(app, align, ['Align Middle', '上下居中对齐'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.verticalAlign).toBe('center')
    await click(app, ['Transformation', '大小写转换'], ['Uppercase', '大写'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.textCase).toBe('upper')
    await click(app, ['Transformation', '大小写转换'], ['None', '无'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.textCase ?? 'original').toBe('original')
    await click(app, ['Reverse Writing Direction', '翻转书写方向'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.direction).toBe('rtl')
    await click(app, ['Reverse Writing Direction', '翻转书写方向'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.direction).toBe('ltr')
    await click(app, ligature, ['Use None', '不使用'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.features).toContain('-liga')
    await click(app, ligature, ['Use Default', '使用默认值'])
    await click(app, ['OpenType Features', 'OpenType 字体特性'], ['Tabular Numbers', '等宽数字'])
    await expect.poll(async () => (await state(canvas)).node.textStyle.features).toEqual(['tnum'])
    await click(app, ['OpenType Features', 'OpenType 字体特性'], ['Tabular Numbers', '等宽数字'])
    await click(app, ['Change Typeface…', '更改字体…'])
    await expect(page.locator('select[data-layer-typeface]').first()).toBeFocused()
    await page.keyboard.press('Escape')

    await canvas.focus()
    await page.keyboard.press('Meta+k')
    await page.locator('.command-search-dialog input').fill('Bigger')
    const command = page.locator('[data-command="increase-font-size"]')
    await expect(command).toBeVisible()
    await expect(command.locator('kbd')).toContainText(/⌥|Alt|Option/)
    await command.click()
    await expect.poll(async () => (await state(canvas)).node.fontSize).toBe(29)
    await click(app, smaller)
    await expect.poll(async () => (await state(canvas)).node.fontSize).toBe(28)

    await canvas.focus()
    await page.keyboard.press('Enter')
    const field = page.getByRole('textbox', { name: '画布文字编辑', exact: true })
    await expect(field).toBeFocused()
    await field.evaluate(element => element.setSelectionRange(0, 2))
    await page.keyboard.press(keyboard.bigger)
    await expect.poll(async () => (await state(canvas)).node.textRuns?.find(run => run.start === 0)?.fontSize).toBe(29)
    await page.keyboard.press(keyboard.tighten)
    await expect.poll(async () => (await state(canvas)).node.textRuns?.find(run => run.start === 0)?.letterSpacing).toBe(-.39875)
    await click(app, bigger)
    await expect.poll(async () => (await state(canvas)).node.textRuns?.find(run => run.start === 0)?.fontSize).toBe(30)
    await click(app, ['Underline', '下划线'])
    await page.keyboard.press('Escape')
    await expect(field).toHaveCount(0)
    const finished = await state(canvas)
    assert.equal(finished.node.fontSize, 28)
    assert.equal(finished.node.textRuns[0].underline, true)
    assert.equal(finished.node.textRuns[0].start, 0)
    assert.equal(finished.node.textRuns[0].end, 2)
    assert.equal(finished.node.text, document.nodes[specimen].text)
    const reopened = JSON.parse(forma_decode_json(forma_encode_json(JSON.stringify(finished.doc))))
    assert.deepEqual(reopened.nodes[specimen].textRuns, finished.node.textRuns)
    await canvas.focus()
    await click(app, ['Text on Path', '路径文本'])
    await expect.poll(async () => (await state(canvas)).tool).toBe('text-path')
    await certifiedPixels(canvas, page)
    return { nativeStructure: true, nativeCommands: true, selectedTypography: true, rangeTypography: true,
      activeTypefaceControl: true, keyboardListAlignment: true, commandBadges: true, fdRoundtrip: true, textOnPath: true }
  })
  const figma = await withReviewWindow(build, { timeoutMs: 60000 }, async window => {
    const { page, expect } = window
    const { canvas } = await importLocal(window, fixture, 'Sketch typography.fd', 'Figma')
    await page.getByTestId('layer-' + specimen).click()
    await canvas.focus()
    await page.keyboard.press(keyboard.bigger)
    assert.equal((await state(canvas)).node.fontSize, 28)
    await page.keyboard.press('Meta+Shift+Period')
    await expect.poll(async () => (await state(canvas)).node.fontSize).toBe(29)
    return { figmaControl: true }
  })
  const result = { ...sketch, ...figma }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally {
  await rm(files, { recursive: true, force: true })
}
