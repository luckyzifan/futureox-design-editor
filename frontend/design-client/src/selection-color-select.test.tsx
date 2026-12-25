// Sketch color-row selection. jsdom + real Editor/WASM. No Electron, canvas pixels, or native Sketch GUI.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { blank, effect, node, paint, type DesignDocument, type DesignNode } from './model'
import { displayColorHex } from './color'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { selectionColorLayerIds, selectionColors } from './selection-colors'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

let dom: JSDOM, mount: HTMLDivElement, root: Root, editor: Editor
let consoleErrors: unknown[][]
beforeEach(() => {
  consoleErrors = []
  const originalError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { consoleErrors.push(args); originalError(...args) })
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  localStorage.clear()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(consoleErrors).toEqual([])
})

const BLUE = '#2B74FF'
const importedBlue = `color(srgb ${43 / 255} ${116 / 255} 1 / 1)`

function put(doc: DesignDocument, ...nodes: DesignNode[]) {
  for (const n of nodes) doc.nodes[n.id] = n
}

function colorFacts(doc: DesignDocument) {
  return Object.fromEntries(Object.values(doc.nodes).map(n => [n.id, {
    fills: n.fills.map(p => ({ color: p.color, opacity: p.opacity, kind: p.kind, visible: p.visible, stops: p.stops.map(stop => stop.color) })),
    strokes: n.strokes.map(s => ({ color: s.paint.color, opacity: s.paint.opacity })),
    effects: n.effects.map(e => ({ color: e.color, opacity: e.opacity, kind: e.kind })),
    textRuns: n.textRuns?.map(run => run.color),
    opacity: n.opacity, visible: n.visible, locked: n.locked,
  }]))
}

function fixture() {
  const doc = blank('117'), frame = node('frame', 0, 0, 400, 300)
  frame.name = '117'; frame.fills = [paint('#ffffff')]
  const solid = node('rectangle', 10, 10, 40, 20); solid.name = '实色'; solid.fills = [paint(BLUE)]
  const faded = node('rectangle', 60, 10, 40, 20); faded.name = '半透明'; faded.fills = [paint(BLUE)]; faded.fills[0].opacity = 0.4
  const other = node('rectangle', 110, 10, 40, 20); other.name = '其他颜色'; other.fills = [paint('#ff0000')]
  const gradient = node('rectangle', 160, 10, 40, 20); gradient.name = '渐变'
  gradient.fills = [{ ...paint(BLUE), kind: 'linear', stops: [{ offset: 0, color: BLUE }, { offset: 1, color: '#00ff00' }] }]
  const otherGradient = node('rectangle', 210, 10, 40, 20); otherGradient.name = '其他渐变'
  otherGradient.fills = [{ ...paint(), kind: 'linear', stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#445566' }] }]
  const hidden = node('rectangle', 10, 50, 40, 20); hidden.name = '隐藏'; hidden.fills = [paint(BLUE)]; hidden.visible = false
  const locked = node('rectangle', 60, 50, 40, 20); locked.name = '锁定'; locked.fills = [paint(BLUE)]; locked.locked = true
  const hiddenGroup = node('group', 110, 50, 40, 20); hiddenGroup.name = '隐藏编组'; hiddenGroup.visible = false
  const hiddenChild = node('rectangle', 0, 0, 20, 10); hiddenChild.name = '隐藏编组内'; hiddenChild.fills = [paint(BLUE)]
  hiddenGroup.children = [hiddenChild.id]
  const shadow = node('rectangle', 160, 50, 40, 20); shadow.name = '阴影'
  shadow.fills = [paint('#111111')]; const shade = effect('shadow'); shade.color = BLUE; shadow.effects = [shade]
  const imported = node('rectangle', 210, 50, 40, 20); imported.name = '导入不透明度'
  imported.fills = [paint('#000000')]; imported.fills[0].color = importedBlue; imported.fills[0].opacity = 0.4
  const outside = node('rectangle', 500, 10, 40, 20); outside.name = '画框外'; outside.fills = [paint(BLUE)]
  // A container that paints its own fill but holds no colored layer.
  const bareBox = node('frame', 0, 400, 100, 50); bareBox.name = '无色内容'
  const bareGroup = node('group', 0, 0, 20, 20); bareGroup.name = '空编组'
  bareBox.children = [bareGroup.id]
  frame.children = [solid.id, faded.id, other.id, gradient.id, otherGradient.id, hidden.id, locked.id, hiddenGroup.id, shadow.id, imported.id]
  put(doc, frame, solid, faded, other, gradient, otherGradient, hidden, locked, hiddenGroup, hiddenChild, shadow, imported, outside, bareBox, bareGroup)
  doc.pages[0].children = [frame.id, outside.id, bareBox.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  return { frame, solid, faded, other, gradient, otherGradient, hidden, locked, hiddenGroup, hiddenChild, shadow, imported, outside, bareBox, bareGroup }
}

async function render() {
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>))
}
// Sketch shows selection colors for one container with colors inside it or for
// several layers; one plain layer has none. Figma lists them for any selection.
// Selecting a frame plus one of its children reaches the same color groups as
// the frame alone: selectionColors dedupes descendants already visited through
// the frame.
async function renderSketchColors(frameId: string, childId: string) {
  await act(async () => { editor.select([frameId, childId]) })
  await render()
}
function colorRow(color: string) {
  return [...mount.querySelectorAll<HTMLElement>('.selection-color-row')].find(row => row.dataset.selectionColor === color)
}
function selectButton(row: HTMLElement) {
  const button = [...row.querySelectorAll<HTMLButtonElement>('button')].find(item => item.getAttribute('aria-label') === '选择使用此颜色的图层')
  expect(button, 'missing select-layers button').toBeTruthy()
  return button!
}
async function click(button: HTMLElement) {
  await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })) })
}
function treeSelected() {
  return [...mount.querySelectorAll<HTMLElement>('[role="treeitem"]')].filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.dataset.layerId)
}

test.each(['figma', 'sketch'] as const)('selection color accepts hex typing in the %s inspector/colors surface', async uiMode => {
  const { solid, faded } = fixture()
  interfacePreference.set({ uiMode })
  // Both Figma and Sketch hide Selection Colors for a single plain leaf layer (#4649).
  await act(async () => { editor.select([solid.id]) })
  await render()
  expect(mount.querySelector('.selection-color-row')).toBeNull()
  expect(mount.querySelector('input[aria-label="选区颜色 1"]')).toBeNull()
  await act(async () => { editor.select([solid.id, faded.id]) })
  const original = editor.state.doc
  await render()
  const field = () => mount.querySelector<HTMLInputElement>('input[type="text"][aria-label="选区颜色 1"]')!
  const update = async (text: string) => {
    const input = field()
    await act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  }
  const key = async (value: string) => {
    await act(async () => field().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })))
  }

  expect(field()?.value).toBe(BLUE)
  await update('incorrect')
  await key('Enter')
  expect(field().value).toBe('incorrect')
  expect(field().validationMessage).not.toBe('')
  expect(editor.state.doc).toBe(original)
  await key('Escape')
  expect(field().value).toBe(BLUE)

  await update('#00ff88')
  await key('Enter')
  expect(editor.state.doc.nodes[solid.id].fills[0].color).toBe('#00ff88')
  expect(field().value).toBe('#00FF88')
  expect(mount.querySelector('button.color-swatch-trigger[aria-label="选区颜色 1 色板"]')).not.toBeNull()
  await update('112233')
  await act(async () => field().blur())
  expect(editor.state.doc.nodes[solid.id].fills[0].color).toBe('#112233')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[solid.id].fills[0].color).toBe('#00ff88')
  await act(async () => editor.undo())
  expect(editor.state.doc).toBe(original)
  expect(editor.canUndo).toBe(false)
})

test('sketch color row selects referenced layers without rewriting color or history', async () => {
  expect(displayColorHex(importedBlue)).toBe(BLUE)
  const layers = fixture()
  const authored = editor.state.doc
  const blue = selectionColors(authored, [layers.frame.id]).find(group => group.color === BLUE)!
  const expected = [layers.solid.id, layers.faded.id, layers.gradient.id, layers.hidden.id, layers.locked.id, layers.hiddenChild.id, layers.shadow.id, layers.imported.id]
  expect(selectionColorLayerIds(blue)).toEqual(expected)
  expect(selectionColors(authored, [layers.frame.id]).some(group => group.color === importedBlue)).toBe(false)
  expect(blue.uses).toHaveLength(8)
  const beforeColors = JSON.stringify(colorFacts(authored))
  const version = editor.state.version
  await renderSketchColors(layers.frame.id, layers.solid.id)

  // Sketch splits different paint opacities by default (#3163): 100% (5 uses), 40% (faded + imported), and 25% (shadow).
  const splitRows = [...mount.querySelectorAll<HTMLElement>(`.selection-color-row[data-selection-color="${BLUE}"]`)]
  expect(splitRows.length).toBe(3)
  expect(splitRows[0].textContent).toContain('5 处')
  expect(splitRows[1].textContent).toContain('2 处')

  // Enabling Combine Opacity merges all 8 uses of #2B74FF into one row.
  await act(async () => { interfacePreference.set({ sketchSelectionColorsCombineOpacity: true }) })
  const row = colorRow(BLUE)
  expect(row, 'missing #2B74FF row').toBeTruthy()
  expect(row!.textContent).toContain('8 处')
  expect(row!.querySelector('.color-swatch-trigger')).not.toBeNull()
  expect(row!.querySelector('button[title="从画布取样"]')).not.toBeNull()
  expect(mount.querySelector('aside.inspector')?.getAttribute('data-geometry-mode')).toBe('sketch')
  expect(treeSelected()).toEqual([layers.frame.id, layers.solid.id])

  await act(async () => { editor.select([layers.frame.id, layers.solid.id]) })
  await click(selectButton(colorRow(BLUE)!))
  expect(editor.state.selection).toEqual(expected)
  expect(editor.state.doc).toBe(authored)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(false)
  expect(JSON.stringify(colorFacts(editor.state.doc))).toBe(beforeColors)
  expect(new Set(treeSelected())).toEqual(new Set(expected))
  expect(mount.querySelector(`[data-layer-id="${layers.frame.id}"]`)?.getAttribute('aria-selected')).toBe('false')
  // Sketch starts in Focus Mode, which omits unrelated roots entirely once
  // the color action selects children of one frame. Reveal all layers using
  // the real control before asserting their explicit unselected state.
  expect(mount.querySelector(`[data-layer-id="${layers.outside.id}"]`)).toBeNull()
  const closeFocus = mount.querySelector<HTMLButtonElement>('button[aria-label="关闭聚焦模式"]')
  expect(closeFocus).not.toBeNull()
  await click(closeFocus!)
  expect(editor.state.selection).toEqual(expected)
  expect(editor.state.doc).toBe(authored)
  expect(editor.state.version).toBe(version)
  expect(mount.querySelector(`[data-layer-id="${layers.outside.id}"]`)?.getAttribute('aria-selected')).toBe('false')
  expect(mount.querySelector(`[data-layer-id="${layers.other.id}"]`)?.getAttribute('aria-selected')).toBe('false')
  expect(mount.querySelector(`[data-layer-id="${layers.hidden.id}"]`)?.className).toContain('hidden-layer')
  expect(mount.querySelector(`[data-layer-id="${layers.hidden.id}"]`)?.getAttribute('aria-selected')).toBe('true')
  expect(mount.querySelector(`[data-layer-id="${layers.locked.id}"]`)?.getAttribute('aria-selected')).toBe('true')
  expect(mount.querySelector(`[data-layer-id="${layers.hiddenChild.id}"]`)?.getAttribute('aria-selected')).toBe('true')
  expect(authored.nodes[layers.hidden.id].visible).toBe(false)
  expect(authored.nodes[layers.locked.id].locked).toBe(true)
  expect(authored.nodes[layers.hiddenGroup.id].visible).toBe(false)
  const inspector = mount.querySelector('aside.inspector')
  expect(inspector?.getAttribute('aria-label')).toBe('多选属性')
  expect(inspector?.getAttribute('data-geometry-mode')).toBe('sketch')
  expect(inspector?.textContent).toContain(`${expected.length} 个图层`)
  expect(mount.querySelector('input[aria-label="X"]')?.getAttribute('placeholder')).toBe('混合')
  const selectedRow = colorRow(BLUE)!
  expect(selectedRow.querySelector('.color-swatch-trigger')).not.toBeNull()
  expect(selectedRow.querySelector('button[title="从画布取样"]')).not.toBeNull()
  expect(selectedRow.querySelector('button[aria-label="选择使用此颜色的图层"]')).not.toBeNull()

  await click(selectButton(selectedRow))
  expect(editor.state.selection).toEqual(expected)
  expect(editor.canUndo).toBe(false)
  expect(editor.state.doc).toBe(authored)

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  expect(colorRow(BLUE)?.querySelector('button[aria-label="Select layers using this color"]')).not.toBeNull()
  expect(colorRow(BLUE)?.querySelector('button[title="Sample from canvas"]')).not.toBeNull()
  expect(editor.state.doc).toBe(authored)
  expect(editor.state.selection).toEqual(expected)
  await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })

  // Sketch inspector treats a locked layer as read-only: a color edit whose
  // selection includes the locked layer is blocked wholesale (current contract).
  const blockedSwatch = colorRow(BLUE)!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  expect(blockedSwatch.matches(':disabled')).toBe(true)
  await click(blockedSwatch)
  expect(document.querySelector('.property-color-popover')).toBeNull()
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)

  // Editing the unlocked blue layers replaces the color while preserving
  // opacity, gradient stops, hidden/locked flags, and undo.
  const editable = expected.filter(id => id !== layers.locked.id)
  await act(async () => { editor.select(editable) })
  const swatchTrigger = colorRow(BLUE)!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  await click(swatchTrigger)
  const hexField = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(hexField, '#112233')
    hexField.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  await act(async () => {
    hexField.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(editor.state.version).toBe(version + 1)
  expect(editor.canUndo).toBe(true)
  for (const id of editable) {
    const node = editor.state.doc.nodes[id]
    const colors = [
      ...node.fills.filter(p => p.kind === 'solid').map(p => p.color),
      ...node.fills.filter(p => p.kind !== 'solid').flatMap(p => p.stops.map(stop => stop.color)),
      ...node.effects.map(item => item.color),
    ]
    expect(colors).toContain('#112233')
  }
  expect(editor.state.doc.nodes[layers.locked.id].fills[0].color).toBe(BLUE)
  expect(editor.state.doc.nodes[layers.faded.id].fills[0].opacity).toBe(0.4)
  expect(editor.state.doc.nodes[layers.shadow.id].fills[0].color).toBe('#111111')
  expect(editor.state.doc.nodes[layers.shadow.id].effects[0].opacity).toBe(authored.nodes[layers.shadow.id].effects[0].opacity)
  expect(editor.state.doc.nodes[layers.hidden.id].visible).toBe(false)
  expect(editor.state.doc.nodes[layers.locked.id].locked).toBe(true)
  expect(editor.state.doc.nodes[layers.gradient.id].fills[0].kind).toBe('linear')
  expect(editor.state.doc.nodes[layers.gradient.id].fills[0].stops[1].color).toBe('#00ff00')
  expect(editor.state.doc.nodes[layers.imported.id].fills[0].color).toBe('#112233')
  expect(editor.state.doc.nodes[layers.imported.id].fills[0].opacity).toBe(0.4)
  expect(editor.state.doc.nodes[layers.other.id].fills[0].color).toBe('#ff0000')
  await act(async () => { editor.undo() })
  expect(editor.state.doc).toBe(authored)
  expect(editor.canUndo).toBe(false)
  expect(editor.state.selection).toEqual(editable)
  expect(JSON.stringify(colorFacts(editor.state.doc))).toBe(beforeColors)
})

const sketch117 = (() => {
  try {
    const bytes = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
    return bytes.subarray(0, 2).toString() === 'PK' ? new Uint8Array(bytes) : null
  } catch {
    return null
  }
})()

test('imported 117 artboard selects each #2B74FF entry without a history entry', async (ctx) => {
  if (!sketch117) ctx.skip('117.sketch is not a zip in this checkout (Git LFS pointer); the synthetic fixture above still ran')
  const opened = parseDocumentJson(import_sketch_json(sketch117!)).document
  editor = new Editor(opened)
  const artboard = Object.values(editor.state.doc.nodes).find(n => n.name === '117' && n.kind === 'frame')
  expect(artboard, 'artboard 117').toBeTruthy()
  editor.select([artboard!.id, artboard!.children[0]])
  const groups = selectionColors(editor.state.doc, [artboard!.id]).filter(group => displayColorHex(group.color) === '#2B74FF')
  // `#2B74FF` and `color(srgb …)` now normalize into one row with every use.
  expect(groups.length).toBeGreaterThan(0)
  expect(groups.some(group => group.uses.length > 1) || groups.length > 1).toBe(true)
  const authored = editor.state.doc
  const version = editor.state.version
  // Enable Combine Opacity so the panel's combined rows match `selectionColors(doc, [artboard.id])`.
  interfacePreference.set({ sketchSelectionColorsCombineOpacity: true })
  await render()
  const expandAllColors = async () => {
    const expandBtn = mount.querySelector<HTMLButtonElement>('section[aria-label="选区颜色"] h3 .sketch-color-options > button[aria-expanded="false"]')
    if (expandBtn) await click(expandBtn)
    const showAllBtn = mount.querySelector<HTMLButtonElement>('.sketch-selection-colors-show-all')
    if (showAllBtn) await click(showAllBtn)
  }
  await expandAllColors()
  const parents = editor.parentMap()
  const underArtboard = (id: string) => {
    for (let parent = parents.get(id); parent; parent = parents.get(parent)) if (parent === artboard!.id) return true
    return false
  }
  const colors = new Set<string>()
  for (const group of groups) {
    const ids = selectionColorLayerIds(group)
    expect(ids.length).toBeGreaterThan(0)
    expect(colors.has(group.color), group.color).toBe(false)
    colors.add(group.color)
    expect(ids).not.toContain(artboard!.id)
    for (const id of ids) expect(underArtboard(id)).toBe(true)
    const row = colorRow(group.color)
    expect(row, group.color).toBeTruthy()
    expect(row!.textContent).toContain(`${group.uses.length} 处`)
    expect(row!.querySelector('.color-swatch-trigger')).not.toBeNull()
    expect(row!.querySelector('button[title="从画布取样"]')).not.toBeNull()
    await click(selectButton(row!))
    expect(editor.state.selection).toEqual(ids)
    expect(editor.state.doc).toBe(authored)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
    const mounted = [...mount.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    expect(mounted.length).toBeGreaterThan(0)
    for (const item of mounted) expect(item.getAttribute('aria-selected') === 'true').toBe(editor.state.selection.includes(item.dataset.layerId!))
    expect(mounted.some(item => item.getAttribute('aria-selected') === 'true')).toBe(true)
    if (ids.length > 1) {
      const inspector = mount.querySelector('aside.inspector')
      expect(inspector?.getAttribute('aria-label')).toBe('多选属性')
      expect(inspector?.getAttribute('data-geometry-mode')).toBe('sketch')
      expect(inspector?.textContent).toContain(`${ids.length} 个图层`)
      expect(mount.querySelector('input[aria-label="X"]')?.getAttribute('placeholder')).toBe('混合')
    }
    await act(async () => { editor.select([artboard!.id, artboard!.children[0]]) })
    await expandAllColors()
  }
})

test('Sketch colors rank by frequency, preview all matches, and leave selection and history unchanged', async () => {
  const { frame, solid, faded, outside } = fixture()
  interfacePreference.set({ sketchSelectionColorsCombineOpacity: true })
  await renderSketchColors(frame.id, solid.id)
  const first = () => mount.querySelector<HTMLElement>('.selection-color-row')!
  expect(first().dataset.selectionColor).toBe(BLUE)
  const before = editor.state.doc, history = editor.canUndo
  await act(async () => first().dispatchEvent(new Event('pointerover', { bubbles: true })))
  expect(editor.state.sketchColorHover).toContain(solid.id)
  expect(editor.state.sketchColorHover).toContain(faded.id)
  expect(editor.state.sketchColorHover).not.toContain(outside.id)
  expect(editor.state.selection).toEqual([frame.id, solid.id])
  expect(mount.querySelector('.sketch-selection-sort select')).toBeNull()
  const sort = mount.querySelector<HTMLButtonElement>('.sketch-selection-sort button[aria-label="颜色排序"]')!
  expect(sort).not.toBeNull()
  expect(sort.getAttribute('role')).toBe('combobox')
  await act(async () => sort.click())
  const sortMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="颜色排序"]')!
  expect(sortMenu).not.toBeNull()
  await act(async () => { sortMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="hue"]')!.click() })
  expect(first().dataset.selectionColor).not.toBe(BLUE)
  expect(editor.state.sketchColorHover).toBeUndefined()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(mount.querySelector('.sketch-selection-sort')).not.toBeNull()
  expect(mount.querySelector('.sketch-selection-sort select')).toBeNull()
  expect(mount.querySelector('.sketch-selection-sort .app-select-label')?.textContent).toBe('色相')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(history)
})

test('clicking a selection color swatch opens the viewport-clamped custom color popover instead of an unpositioned native picker (#1833)', async () => {
  const { solid, faded } = fixture()
  editor.select([solid.id, faded.id])
  interfacePreference.set({ uiMode: 'figma' })
  await render()
  const swatch = mount.querySelector<HTMLButtonElement>('button.color-swatch-trigger[aria-label="选区颜色 1 色板"]')!
  expect(swatch).not.toBeNull()
  Object.defineProperty(swatch, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 1360, top: 640, width: 24, height: 24, right: 1384, bottom: 664, x: 1360, y: 640, toJSON() {} }),
  })
  const click = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })
  await act(async () => { swatch.dispatchEvent(click) })
  expect(click.defaultPrevented).toBe(true)
  const popover = document.querySelector<HTMLElement>('.property-color-popover')
  expect(popover).not.toBeNull()
  const left = Number.parseFloat(popover!.style.left)
  expect(left).toBeGreaterThanOrEqual(8)
  expect(left + 252).toBeLessThanOrEqual(window.innerWidth - 8)
  const hexField = popover!.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(hexField, '#12ab34')
    hexField.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  await act(async () => { hexField.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.property-color-popover')).toBeNull()
  expect(editor.state.doc.nodes[solid.id].fills[0].color).toBe('#12ab34')
})

test('Sketch lists selection colors for one container with colors inside it, not for one plain layer', async () => {
  const { frame, solid, bareBox } = fixture()
  const section = () => mount.querySelector<HTMLElement>('section[aria-label="选区颜色"]')
  const rows = () => [...mount.querySelectorAll<HTMLElement>('.selection-color-row')].map(row => row.dataset.selectionColor)
  // The fixture selects the frame alone: the layers inside it supply the colors.
  await render()
  expect(editor.state.selection).toEqual([frame.id])
  expect(section()).not.toBeNull()
  expect(rows().length).toBeGreaterThan(1)
  expect(colorRow(BLUE)).toBeTruthy()
  expect(mount.querySelector('.sketch-selection-sort')).not.toBeNull()

  // One plain layer edits its own fill in its style list instead.
  await act(async () => { editor.select([solid.id]) })
  await render()
  expect(section()).toBeNull()
  expect(rows()).toEqual([])

  // A container paints its own fill but has nothing to list until a layer
  // inside it carries a color.
  await act(async () => { editor.select([bareBox.id]) })
  await render()
  expect(section()).toBeNull()

  // Figma also hides Selection Colors for one plain leaf layer (#4649),
  // and displays them for containers with colored children or multi-selection.
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }); editor.select([solid.id]) })
  await render()
  expect(section()).toBeNull()
  expect(rows()).toEqual([])
  await act(async () => { editor.select([frame.id]) })
  await render()
  expect(rows()).toContain(BLUE)
})
