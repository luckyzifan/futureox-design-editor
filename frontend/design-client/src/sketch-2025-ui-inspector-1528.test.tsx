// Real React/jsdom + Editor + WASM .fd & .sketch roundtrip covering Issue #1528 Sketch 2025.1.3 UI parity.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act, createRef } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { SketchComponentsView, type SketchComponentCategory } from './SketchComponentsView'
import { SketchWindowTools } from './SketchWindowTools'
import { SketchPropertiesWorkspace } from './WorkspaceLayoutHosts'
import { planAllAssets } from './all-assets-plan'
import { isSketchFrameFillIncludedInExport } from './export-metadata'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  VectorEngine,
  export_sketch_json,
  forma_decode_json,
  forma_encode_json,
  geometry_json,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, stroke, uid, validateDocument, type DesignDocument } from './model'
import { isSketchRoundedRectangleMode, isSketchTriangleMode } from './editor-commands'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
let canvas: HTMLDivElement
const editors: Editor[] = []

function roundtripFd(doc: DesignDocument): DesignDocument {
  return parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(doc)))) as DesignDocument
}

function roundtripSketch(doc: DesignDocument): DesignDocument {
  const bytes = export_sketch_json(JSON.stringify(doc))
  return (parseDocumentJson(import_sketch_json(bytes)) as { document: DesignDocument }).document
}

function makeEditor(doc: DesignDocument): Editor {
  const instance = new Editor(doc)
  Object.assign(instance, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  editors.push(instance)
  return instance
}

function press(target: EventTarget, key: string, init: KeyboardEventInit & { code?: string; keyCode?: number } = {}) {
  const code = init.code ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key)
  const event = new dom.window.KeyboardEvent('keydown', {
    key,
    code,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  target.dispatchEvent(event)
  return event
}

async function chooseMenu(el: HTMLButtonElement, value: string) {
  await act(async () => { el.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)!
  expect(option, value).not.toBeNull()
  await act(async () => { option.click() })
}

async function commitInput(el: HTMLInputElement, value: string) {
  await act(async () => {
    el.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  await act(async () => {
    press(el, 'Enter')
  })
}

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'KeyboardEvent', 'FocusEvent', 'MouseEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  localStorage.clear()
  interfacePreference.reset()
  applyInterfaceLayout('sketch')
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  mount = document.createElement('div')
  canvas = document.createElement('div')
  canvas.tabIndex = 0
  canvas.dataset.testid = 'canvas'
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 960 })
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 640 })
  document.body.append(mount, canvas)
  canvas.focus()
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Issue #1528 Sketch 2025.1.3 Toolbar, Sidebar Filters, Components View & Inspector Parity', () => {
  test('Toolbar swaps core insert tools for selection actions, includes Ghent Section, and arms Rounded Rectangle (U) & Triangle', async () => {
    const doc = blank('Toolbar 1528')
    const box = node('rectangle', 40, 40, 120, 80)
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]
    const editor = makeEditor(doc)
    editor.select([box.id])
    const noop = () => {}

    const renderToolbar = async () => {
      await act(async () => {
        root.render(
          <SketchWindowTools
            editor={editor}
            disabled={false}
            onPresets={noop}
            onImages={noop}
            onSystems={noop}
            onShapeBuilder={noop}
            onSection={noop}
            onEditText={noop}
          />,
        )
      })
    }
    await renderToolbar()

    expect(mount.querySelector('.sketch-edit-tool')).not.toBeNull()
    expect(mount.querySelector('.sketch-main-tool')).not.toBeNull()
    expect(mount.querySelector('button[aria-label="画框"]')).not.toBeNull()
    expect(mount.querySelector('button[aria-label="剪刀"]')).not.toBeNull()
    expect(mount.querySelector('button[aria-label="层叠"]')).not.toBeNull()
    await act(async () => { editor.select([]) })
    expect(mount.querySelector('button[aria-label="画框"]')).not.toBeNull()
    expect(mount.querySelector<HTMLButtonElement>('button[aria-label="编辑"]')?.disabled).toBe(true)
    for (const label of ['画框', '图形', '字符', '形状', '矢量']) {
      expect(mount.querySelector(`button[aria-label="${label}"]`), label).not.toBeNull()
    }

    await act(async () => { editor.select([box.id]) })
    // The Ghent insert popover includes Section and retains both shape presets.
    await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="置入"]')!.click())
    const insertMenu = document.querySelector<HTMLElement>('[role="menu"][aria-label="置入"]')!
    const itemLabel = (btn: Element) => btn.querySelector('span')?.textContent ?? btn.textContent
    const items = [...insertMenu.querySelectorAll('button')].map(itemLabel)
    expect(items).toContain('分区')
    expect(items).toContain('形状')
    await act(async () => insertMenu.querySelector<HTMLButtonElement>('[data-insert-submenu="shapes"]')!.click())
    const shapesSubmenu = document.querySelector<HTMLElement>('[data-insert-submenu-panel="shapes"]')!
    const shapeItems = [...shapesSubmenu.querySelectorAll('button')].map(itemLabel)
    expect(shapeItems).toContain('圆角矩形')
    expect(shapeItems).toContain('三角形')

    // Click Triangle in + Insert > Shapes submenu -> arms the polygon drag tool with a
    // three-point preset instead of placing a default-size layer.
    const triBtn = [...shapesSubmenu.querySelectorAll('button')].find(btn => itemLabel(btn) === '三角形')!
    await act(async () => triBtn.click())
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
    expect(editor.state.tool).toBe('polygon')
    expect(isSketchTriangleMode(editor)).toBe(true)

    // Press plain U on canvas -> arms the Rounded Rectangle drag tool.
    canvas.focus()
    await act(async () => { press(canvas, 'u', { code: 'KeyU' }) })
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
    expect(editor.state.tool).toBe('rectangle')
    expect(isSketchRoundedRectangleMode(editor)).toBe(true)

    // Input focus does not hijack U.
    await act(async () => editor.set({ tool: 'select' }))
    const textInput = document.createElement('input')
    document.body.append(textInput)
    textInput.focus()
    await act(async () => { press(textInput, 'u', { code: 'KeyU' }) })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
    textInput.remove()
  })

  test('Sketch Layers omits duplicate Assets tab, toggles Pages collapse, and filters by all 7 layer-type pills + search', async () => {
    const doc = blank('Layers 1528')
    doc.schemaVersion = 10
    const artboard = node('frame', 0, 0, 400, 300); artboard.name = '首页画板'
    const title = node('text', 10, 10, 120, 28); title.name = '主标题'; title.text = 'Hello'
    const shape = node('rectangle', 10, 50, 80, 40); shape.name = '按钮底板'
    const photo = node('rectangle', 10, 100, 80, 60); photo.name = '封面图'
    photo.fills = [{ ...paint('#ffffff', 'image'), image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==' }]
    const folder = node('group', 10, 170, 100, 60); folder.name = '内容编组'
    const nestedText = node('text', 0, 0, 60, 20); nestedText.name = '嵌套副标题'; nestedText.text = 'Sub'
    folder.children = [nestedText.id]
    const master = node('frame', 500, 0, 100, 40); master.name = '主按钮控件'
    master.component = { variants: {}, properties: {} }
    const exported = node('ellipse', 200, 20, 48, 48); exported.name = '导出图标'
    exported.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
    doc.prototype = {
      interactions: {
        [shape.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: master.id }] }],
      },
    }
    artboard.children = [title.id, shape.id, photo.id, folder.id, exported.id]
    for (const item of [artboard, title, shape, photo, folder, nestedText, master, exported]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [artboard.id, master.id]
    const editor = makeEditor(doc)

    await act(async () => {
      root.render(<Layers editor={editor} />)
    })

    // No duplicate Layers | Components tablist in Sketch sidebar.
    expect(document.querySelector('.layer-heading [role="tablist"]')).toBeNull()

    // Pages header exposes dedicated Sketch collapse/expand toggle button.
    const pagesToggle = document.querySelector<HTMLButtonElement>('[data-testid="sketch-pages-toggle"]')!
    const pageBody = document.querySelector<HTMLElement>('.page-list-body')!
    expect(pagesToggle).not.toBeNull()
    expect(pageBody.hidden).toBe(false)
    await act(async () => pagesToggle.click())
    expect(pageBody.hidden).toBe(true)
    await act(async () => pagesToggle.click())
    expect(pageBody.hidden).toBe(false)

    const visibleIds = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].map(el => el.dataset.layerId!)
    const pill = (kind: string) => document.querySelector<HTMLButtonElement>(`[data-layer-filter="${kind}"]`)!

    // Text filter finds both top-level and collapsed-group-nested text layers!
    await act(async () => pill('text').click())
    expect(new Set(visibleIds())).toEqual(new Set([title.id, nestedText.id]))

    // Combine Text + Image pills.
    await act(async () => pill('image').click())
    expect(new Set(visibleIds())).toEqual(new Set([title.id, nestedText.id, photo.id]))

    // Combine with text search.
    const searchInput = document.querySelector<HTMLInputElement>('.sketch-layer-search input[aria-label="搜索图层"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(searchInput, '嵌套')
      searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    expect(visibleIds()).toEqual([nestedText.id])

    // Clear filters restores full layer list.
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="clear-layer-filters"]')!.click())
    expect(searchInput.value).toBe('')
    expect(visibleIds()).toContain(artboard.id)

    // Verify remaining pills: shape, group, symbol, prototyping, exportable.
    for (const [filterKey, expectedId] of [
      ['shape', shape.id],
      ['group', folder.id],
      ['symbol', master.id],
      ['prototyping', shape.id],
      ['exportable', exported.id],
    ] as const) {
      await act(async () => pill(filterKey).click())
      expect(visibleIds(), filterKey).toContain(expectedId)
      await act(async () => pill(filterKey).click())
    }
  })

  test('SketchComponentsView supports Grid/List toggle, creating Color Variables, and applying/inserting all 6 categories', async () => {
    const doc = blank('Components 1528')
    doc.schemaVersion = 32
    const system = emptySystem()
    system.styles = {
      txt1: { name: '标题样式', kind: 'text', value: { ...defaultTextStyle(), fontSize: 36, weight: 700 } },
      lay1: { name: '主按钮样式', kind: 'paint', value: [paint('#ff3366')], strokes: [stroke('#112233', 2)], effects: [] },
    }
    doc.designSystem = system

    const master = node('frame', 0, 0, 120, 44); master.name = 'Primary Symbol'
    master.component = { variants: {}, properties: {} }
    const tmplFrame = node('frame', 200, 0, 375, 667); tmplFrame.name = 'iPhone 模板'; tmplFrame.sketchTemplate = true
    const tmplGraphic = node('frame', 620, 0, 64, 64); tmplGraphic.name = '图标模板'; tmplGraphic.graphic = true; tmplGraphic.sketchTemplate = true
    const targetText = node('text', 20, 100, 140, 32); targetText.text = 'Target'
    const targetRect = node('rectangle', 20, 160, 100, 60)

    for (const item of [master, tmplFrame, tmplGraphic, targetText, targetRect]) doc.nodes[item.id] = item
    doc.pages[0].children = [master.id, tmplFrame.id, tmplGraphic.id, targetText.id, targetRect.id]
    const editor = makeEditor(doc)
    const searchRef = createRef<HTMLInputElement>()

    const mountCategory = async (category: SketchComponentCategory) => {
      await act(async () => {
        root.render(
          <SketchComponentsView
            document={editor.authoredDocument}
            editor={editor}
            category={category}
            onCategory={() => {}}
            searchField={searchRef}
            onInsert={id => editor.insertComponent(id)}
          />,
        )
      })
    }

    // 1. Symbols + Grid/List toggle
    await mountCategory('symbols')
    const viewRoot = () => document.querySelector<HTMLElement>('.sketch-components-view')!
    expect(viewRoot().dataset.viewMode).toBe('grid')
    const size = document.querySelector<HTMLButtonElement>('button[aria-label="缩略图大小"]')!
    expect(document.querySelector('select[aria-label="缩略图大小"]')).toBeNull()
    expect(size.getAttribute('role')).toBe('combobox')
    await act(async () => { size.click() })
    const sizeMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="缩略图大小"]')!
    expect(sizeMenu).not.toBeNull()
    await act(async () => { sizeMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="list"]')!.click() })
    expect(document.querySelector('[role="listbox"][aria-label="缩略图大小"]')).toBeNull()
    expect(size.textContent).toContain('紧凑')
    expect(viewRoot().dataset.viewMode).toBe('list')
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="插入 Primary Symbol"]')!.click())
    expect(Object.values(editor.state.doc.nodes).some(n => n.instance?.componentId === master.id)).toBe(true)

    // 2. Text Styles: apply to selected text layer, plus insert new styled text
    await act(async () => editor.select([targetText.id]))
    await mountCategory('text')
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="应用 标题样式"]')!.click())
    expect(editor.state.doc.nodes[targetText.id].fontSize).toBe(36)
    expect(editor.state.doc.nodes[targetText.id].styleRefs?.textStyle).toBe('txt1')

    // 3. Layer Styles: apply to selected shape
    await act(async () => editor.select([targetRect.id]))
    await mountCategory('layer')
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="应用 主按钮样式"]')!.click())
    expect(editor.state.doc.nodes[targetRect.id].fills[0].color).toBe('#ff3366')
    expect(editor.state.doc.nodes[targetRect.id].styleRefs?.fills).toBe('lay1')

    // 4. Colors: create new color variable swatch and apply to selected shape
    await mountCategory('color')
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="新建颜色变量"]')!.click())
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="颜色变量名称"]')!
    const hexInput = document.querySelector<HTMLInputElement>('input[aria-label="颜色值"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(nameInput, '品牌蓝')
      nameInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(hexInput, '#0055ff')
      hexInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      document.querySelector<HTMLFormElement>('.sketch-color-variable-form')!
        .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
    })
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="应用 品牌蓝"]')!.click())
    expect(editor.state.doc.nodes[targetRect.id].fills[0].color).toBe('#0055ff')
    const swatchId = editor.state.doc.nodes[targetRect.id].bindings?.['fills.0.color']
    expect(editor.state.doc.designSystem?.variables[swatchId!]?.name).toBe('品牌蓝')

    // 5. Frame Templates & Graphic Templates: insert non-template copies onto page
    await mountCategory('frames')
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="插入 iPhone 模板"]')!.click())
    const placedFrame = editor.state.doc.nodes[editor.state.selection[0]]
    expect(placedFrame.width).toBe(375)
    expect(placedFrame.sketchTemplate).toBeUndefined()

    await mountCategory('graphics')
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="插入 图标模板"]')!.click())
    const placedGraphic = editor.state.doc.nodes[editor.state.selection[0]]
    expect(placedGraphic.graphic).toBe(true)
    expect(placedGraphic.sketchTemplate).toBeUndefined()

    expect(validateDocument(roundtripFd(editor.state.doc))).toBeTruthy()
  })

  test('Sketch Inspector removes duplicate empty tab bar, splits Shadows/Inner Shadows/Blur/Color Adjust (degrees + Reset) & Tints', async () => {
    const doc = blank('Inspector 1528')
    const card = node('rectangle', 20, 20, 160, 100); card.name = 'Card'
    const grp = node('group', 220, 20, 120, 80); grp.name = 'Icon Group'
    const grpChild = node('ellipse', 10, 10, 40, 40)
    grp.children = [grpChild.id]
    for (const item of [card, grp, grpChild]) doc.nodes[item.id] = item
    doc.pages[0].children = [card.id, grp.id]
    const editor = makeEditor(doc)

    const renderWorkspaceInspector = async () => {
      await act(async () => {
        root.render(
          <SketchPropertiesWorkspace
            documentView={!editor.state.selection.length}
            panelRef={null}
            label="属性工作区"
            resize={null}
            agent={null}
            titles={{ design: '设计', prototype: '原型' }}
          >
            <PendingEditContext.Provider value={editor}>
              <Inspector editor={editor} />
            </PendingEditContext.Provider>
          </SketchPropertiesWorkspace>,
        )
      })
    }

    // An empty selection shows the document inspector without layer tabs.
    await renderWorkspaceInspector()
    expect(document.querySelectorAll('[role="tablist"]')).toHaveLength(0)
    expect(document.querySelector('.panel-tabs')).toBeNull()

    // 2. Select shape: compact 3-header Sketch 2026 layout (shadows, inner-shadows, effects) with on-demand color-adjust / noise-texture (#8137).
    await act(async () => editor.select([card.id]))
    await renderWorkspaceInspector()
    expect(document.querySelector('[data-property-section="effects"]')).toBeNull()
    for (const section of ['shadows', 'inner-shadows', 'blur']) {
      expect(document.querySelector(`[data-property-section="${section}"]`), section).not.toBeNull()
    }
    expect(document.querySelector('[data-property-section="color-adjust"]')).toBeNull()
    expect(document.querySelector('[data-property-section="noise-texture"]')).toBeNull()
    expect(document.querySelector('select[aria-label="添加效果"]')).toBeNull()
    const blurAddTrigger = document.querySelector<HTMLButtonElement>('button.app-select-trigger[aria-label="添加效果"]')!
    expect(blurAddTrigger).not.toBeNull()
    await act(async () => blurAddTrigger.click())
    const blurAddMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="添加效果"]')!
    expect(blurAddMenu).not.toBeNull()
    const blurOptions = [...blurAddMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .map(opt => opt.dataset.value)
    expect(blurOptions).toContain('gaussian-blur')
    expect(blurOptions).toContain('color-controls')
    await act(async () => blurAddTrigger.click())
    expect(document.querySelector('[role="listbox"][aria-label="添加效果"]')).toBeNull()

    // Add outer shadow and inner shadow via dedicated + buttons.
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="添加阴影"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="添加内阴影"]')!.click())
    await renderWorkspaceInspector()
    expect(editor.state.doc.nodes[card.id].effects.map(e => e.kind)).toEqual(['shadow', 'inner-shadow'])

    // Add Gaussian blur via Effects + and switch to Zoom blur inside the blur popover header (#8137).
    expect(document.querySelector('button[aria-label="添加模糊"]')).toBeNull()
    await chooseMenu(blurAddTrigger, 'gaussian-blur')
    await renderWorkspaceInspector()
    expect(editor.state.doc.nodes[card.id].effects.at(-1)?.kind).toBe('gaussian-blur')
    expect(document.querySelector('select[aria-label="模糊类型"]')).toBeNull()
    const blurTypeTrigger = document.querySelector<HTMLButtonElement>('.blur-settings-popover button.app-select-trigger[aria-label="模糊类型"]')!
    expect(blurTypeTrigger).not.toBeNull()
    await chooseMenu(blurTypeTrigger, 'zoom-blur')
    await renderWorkspaceInspector()
    expect(editor.state.doc.nodes[card.id].effects.at(-1)?.kind).toBe('zoom-blur')

    // Color Adjust: added on demand via Effects +, Hue edited in degrees (90° -> π/2 radians) + Reset button restores identity.
    await chooseMenu(document.querySelector<HTMLButtonElement>('button.app-select-trigger[aria-label="添加效果"]')!, 'color-controls')
    await renderWorkspaceInspector()
    const hueInput = () => document.querySelector<HTMLInputElement>('input[aria-label="色相 °"]')!
    expect(hueInput()).not.toBeNull()
    await commitInput(hueInput(), '90')
    await renderWorkspaceInspector()
    const colorFx = () => editor.state.doc.nodes[card.id].effects.find(e => e.kind === 'color-controls')!
    expect(colorFx().colorControls!.hue).toBeCloseTo(Math.PI / 2, 6)
    expect(hueInput().value).toBe('90')

    const reopened = roundtripFd(editor.state.doc)
    expect(reopened.nodes[card.id].effects.find(e => e.kind === 'color-controls')?.colorControls?.hue).toBeCloseTo(Math.PI / 2, 6)

    const resetBtn = document.querySelector<HTMLButtonElement>('button[aria-label="重置色彩调整"]')!
    expect(resetBtn.disabled).toBe(false)
    await act(async () => resetBtn.click())
    await renderWorkspaceInspector()
    expect(colorFx().colorControls).toMatchObject({ hue: 0, saturation: 1, brightness: 0, contrast: 1 })

    // 3. Plain group exposes Tints section cleanly.
    await act(async () => editor.select([grp.id]))
    await renderWorkspaceInspector()
    const tintsSection = document.querySelector<HTMLElement>('[data-property-section="tints"]')!
    expect(tintsSection).not.toBeNull()
    await act(async () => tintsSection.querySelector<HTMLButtonElement>('button[aria-label="添加色调"]')!.click())
    expect(editor.state.doc.nodes[grp.id].fills).toHaveLength(1)
  })

  test('Smart Layout direction editor, Export Presets, Prefix/Suffix, Create Slice & Include fill in exports work end-to-end', async () => {
    const doc = blank('Smart Layout & Export 1528')
    const artboard = node('frame', 0, 0, 200, 120); artboard.name = 'Screen'
    artboard.fills = [paint('#ff0000')]
    const grp = node('group', 20, 20, 120, 40); grp.name = 'Chip'
    const chipBg = node('rectangle', 0, 0, 120, 40)
    const chipLabel = node('rectangle', 12, 8, 60, 24); chipLabel.name = 'Tag'
    grp.children = [chipBg.id, chipLabel.id]
    artboard.children = [grp.id]
    for (const item of [artboard, grp, chipBg, chipLabel]) doc.nodes[item.id] = item
    doc.pages[0].children = [artboard.id]
    const editor = makeEditor(doc)

    const renderInspector = async () => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }

    // 1. Editable Smart Layout direction on Group (Left to Right -> Horizontally Centered -> Vertically Centered -> None)
    await act(async () => editor.select([grp.id]))
    await renderInspector()
    const smartSelect = () => document.querySelector<HTMLButtonElement>('button[aria-label="智能布局"]')!
    expect(smartSelect().getAttribute('aria-haspopup')).toBe('listbox')
    expect(smartSelect().dataset.value).toBe('none')
    await chooseMenu(smartSelect(), 'h-center')
    await renderInspector()
    expect(smartSelect().dataset.value).toBe('h-center')
    expect(document.querySelector('[data-testid="sketch-legacy-smart-layout"]')?.textContent).toContain('居中')
    const sketchRoundtripped = roundtripSketch(roundtripFd(editor.state.doc))
    const reimportedGroup = Object.values(sketchRoundtripped.nodes).find(n => n.name === 'Chip')!
    expect(JSON.stringify(sketchRoundtripped)).toContain('MSImmutableInferredGroupLayout')
    expect(reimportedGroup).toBeDefined()

    await act(async () => editor.undo())
    await renderInspector()
    expect(smartSelect().dataset.value).toBe('none')

    // 2. Export Presets (Android prefix + iOS suffix), Affix mode switch, Create Slice, and Include fill in exports
    await act(async () => editor.select([artboard.id]))
    await renderInspector()
    const choosePreset = async (value: string) => {
      const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="导出预设"]')!
      await act(async () => { trigger.click() })
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="导出预设"] [role="option"][data-value="${value}"]`)!.click()
      })
      await renderInspector()
    }
    await choosePreset('android')
    expect(editor.state.doc.nodes[artboard.id].exportSettings).toHaveLength(5)
    const plan = planAllAssets(editor.state.doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1 })
    expect(plan.tasks.map(t => t.path)).toEqual([
      'mdpi/Screen.png',
      'hdpi/Screen.png',
      'xhdpi/Screen.png',
      'xxhdpi/Screen.png',
      'xxxhdpi/Screen.png',
    ])

    // Switch to iOS preset and toggle row 2 affix mode to Prefix.
    await choosePreset('ios')
    expect(editor.state.doc.nodes[artboard.id].exportSettings).toHaveLength(3)
    expect(document.querySelector('select[aria-label="前后缀模式 2"]')).toBeNull()
    const modeSelect = document.querySelector<HTMLButtonElement>('button[aria-label="前后缀模式 2"]')!
    expect(modeSelect.getAttribute('role')).toBe('combobox')
    await chooseMenu(modeSelect, 'prefix')
    expect(planAllAssets(editor.state.doc, { scope: 'page', pageId: doc.pages[0].id, revision: 2 }).tasks[1].path).toBe('2x_Screen.png')

    // Uncheck 'Include background in export' -> sets sketchOmitFrameFillInExport='true' and omits red frame fill in WASM PNG export.
    const includeFillCheck = document.querySelector<HTMLInputElement>('input[aria-label="导出中包含背景色"]')!
    expect(includeFillCheck.checked).toBe(true)
    const renderCornerAlpha = (targetDoc: DesignDocument) => {
      const engine = new VectorEngine()
      try {
        engine.load_document(JSON.stringify(targetDoc))
        const png = engine.render_region_png(JSON.stringify({
          pageId: targetDoc.pages[0].id,
          bounds: { x: 0, y: 0, width: 4, height: 4 },
          scale: 1,
        }))
        return Array.from(png)
      } finally {
        engine.free()
      }
    }
    const withFillBytes = renderCornerAlpha(editor.state.doc)
    await act(async () => includeFillCheck.click())
    await renderInspector()
    expect(isSketchFrameFillIncludedInExport(editor.state.doc, editor.state.doc.nodes[artboard.id])).toBe(false)
    const withoutFillBytes = renderCornerAlpha(editor.state.doc)
    expect(withoutFillBytes).not.toEqual(withFillBytes)
    const reopenedExportDoc = roundtripFd(editor.state.doc)
    expect(isSketchFrameFillIncludedInExport(reopenedExportDoc, reopenedExportDoc.nodes[artboard.id])).toBe(false)

    // Create Slice from Layer button creates a valid schema-10 slice node and selects it.
    await act(async () => editor.select([chipBg.id]))
    await renderInspector()
    const createSliceBtn = document.querySelector<HTMLButtonElement>('button[aria-label="创建切片"]')!
    await act(async () => createSliceBtn.click())
    const createdSlice = editor.state.doc.nodes[editor.state.selection[0]]
    expect(createdSlice.kind).toBe('slice')
    expect(createdSlice.width).toBe(120)
    expect(createdSlice.height).toBe(40)
    expect(validateDocument(roundtripFd(editor.state.doc))).toBeTruthy()
  })
})

test('Sketch 2026 gradient interpolation edits survive undo and FD and Sketch saves', async () => {
  const doc = blank('Ghent gradients')
  const rect = node('rectangle', 0, 0, 48, 48)
  rect.fills = [{ ...paint('#ff0000'), kind: 'linear',
    stops: [{ color: '#ff0000', offset: 0 }, { color: '#0000ff', offset: 1 }] }]
  doc.pages[0].children = [rect.id]
  doc.nodes = { [rect.id]: rect }
  const editor = makeEditor(doc)
  editor.select([rect.id])
  const render = async (mode: 'figma' | 'sketch' = 'sketch') => act(async () => {
    interfacePreference.set({ uiMode: mode, locale: 'en' })
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor}/></PendingEditContext.Provider>)
  })
  const field = () => document.querySelector<HTMLButtonElement>('button[aria-label="Gradient interpolation"]')
  await render()
  // #3626: Sketch gradient interpolation is an in-app listbox, not a native <select>.
  expect(document.querySelector('select[aria-label="Gradient interpolation"]')).toBeNull()
  expect(field()!.getAttribute('aria-haspopup')).toBe('listbox')
  expect(field()!.textContent).toContain('Classic')
  await chooseMenu(field()!, 'oklab')
  expect(field()!.textContent).toContain('Perceptual')
  await chooseMenu(field()!, 'oklch')
  await render()
  expect(field()!.textContent).toContain('Vibrant')
  expect(roundtripSketch(roundtripFd(editor.state.doc)).nodes[rect.id].fills[0].colorInterpolation).toBe('oklch')
  await act(async () => editor.undo())
  await render()
  expect(field()!.textContent).toContain('Perceptual')
  await render('figma')
  expect(field()).toBeNull()
  await render()
  await chooseMenu(field()!, 'classic')
  expect(editor.state.doc.nodes[rect.id].fills[0].colorInterpolation).toBeUndefined()
})

test('#4742 Sketch inspector uses 画框 and 边框 instead of 画板 and 描边', async () => {
  const doc = blank('Sketch frame/border terms')
  const frame = node('frame', 0, 0, 200, 120)
  frame.strokes = [stroke('#112233', 2)]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  await act(async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor}/></PendingEditContext.Provider>)
  })
  expect(document.querySelector('.inspector .sketch-container-type')?.textContent).toContain('画框')
  const strokeSection = document.querySelector('[data-property-section="stroke"]')
  expect(strokeSection?.querySelector('h3')?.textContent).toContain('边框')
  // #8088: compact Sketch solid border row omits the redundant header line while preserving 边框1 metadata & switch label.
  expect(strokeSection?.querySelector('[data-style-label="边框1"]')).not.toBeNull()
  expect(strokeSection?.querySelector('input[aria-label="启用 边框 1"]')).not.toBeNull()
  expect(strokeSection?.textContent).not.toContain('描边1')
  expect(document.querySelector('button[aria-label="添加边框"]')).not.toBeNull()
})

test('Sketch Fade is an undoable layer effect that never adds authored mask layers', async () => {
  const doc = blank('Ghent Fade')
  const rect = node('rectangle', 0, 0, 48, 48)
  rect.fills = [paint('#ff0000')]
  doc.pages[0].children = [rect.id]
  doc.nodes = { [rect.id]: rect }
  const editor = makeEditor(doc)
  editor.select([rect.id])
  const render = async (mode: 'figma' | 'sketch' = 'sketch') => act(async () => {
    interfacePreference.set({ uiMode: mode, locale: 'zh-CN' })
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor}/></PendingEditContext.Provider>)
  })
  const click = async (label: string) => act(async () => {
    document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click()
  })
  const layer = () => editor.state.doc.nodes[rect.id]
  await render()
  const addEffectTrigger = document.querySelector<HTMLButtonElement>('button.app-select-trigger[aria-label="添加效果"]')!
  expect(addEffectTrigger).not.toBeNull()
  await chooseMenu(addEffectTrigger, 'fade')
  expect(layer().sketchFade?.enabled).toBe(true)
  await click('反转渐隐')
  expect(layer().sketchFade?.stops[0].alpha).toBe(0)
  await click('添加渐隐色标')
  await commitInput(document.querySelector<HTMLInputElement>('input[aria-label="色标不透明度"]')!, '75')
  expect(layer().sketchFade?.stops[1].alpha).toBe(.75)
  await act(async () => document.querySelector<HTMLButtonElement>('.sketch-fade-mode button:last-child')!.click())
  expect(roundtripSketch(roundtripFd(editor.state.doc)).nodes[rect.id].sketchFade).toEqual(layer().sketchFade)
  expect(Object.keys(editor.state.doc.nodes)).toEqual([rect.id])
  expect(layer().children).toHaveLength(0)
  await act(async () => editor.undo())
  expect(layer().sketchFade?.radial).toBe(false)
  await render('figma')
  // Figma mode shows the shared fade section instead of an unreachable effect.
  expect(document.querySelector('[data-property-section="fade"]')).not.toBeNull()
  await render()
  await click('移除渐隐')
  expect(layer().sketchFade).toBeUndefined()
  await act(async () => editor.undo())
  expect(layer().sketchFade?.enabled).toBe(true)
})
