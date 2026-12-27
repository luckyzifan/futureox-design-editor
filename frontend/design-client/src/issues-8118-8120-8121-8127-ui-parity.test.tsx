// Mounted DOM & CSS regressions for #8118, #8120, #8121, and #8127.
// jsdom has no layout or GPU engine; no real-GPU Electron acceptance is claimed.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AppDesignToolbar, type AppDesignToolbarProps } from './AppDesignToolbar'
import { canvasText } from './canvas-interface-messages'
import { toolGlyph } from './chrome-icons'
import { emptySystem } from './design-system'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { Layers } from './Layers'
import { blank, node, paint, stroke } from './model'
import { PendingEditContext } from './pending-edit-context'
import type { ShortcutContext } from './shortcut-profiles'
import { authorSketchHotspot } from './sketch-hotspot'
import { installDom, installTestGlobals } from './test-dom'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  const d = installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
  return d
})
bootstrap.window.close()

const css = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')

let dom: ReturnType<typeof installDom>
let root: Root | null = null
let host: HTMLDivElement | null = null
const editors: Editor[] = []

function track(ed: Editor) {
  editors.push(ed)
  return ed
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
    'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'WheelEvent', 'localStorage',
    'getComputedStyle',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    PointerEvent: dom.window.MouseEvent,
    devicePixelRatio: 1,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 256, bottom: 32, width: 256, height: 32, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  interfacePreference.reset()
  closeLayerFind()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  closeLayerFind()
  if (root) {
    await act(async () => root!.unmount())
    root = null
  }
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  host?.remove()
  host = null
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function renderNode(element: React.ReactElement) {
  await act(async () => {
    root!.render(element)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

describe('#8118 Dual-layout ColorPickerPopover parity', () => {
  test('Figma solid fill keeps contrast collapsed by default, single-row 5+2 top bar, and gradient subtypes on demand', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Figma Color Parity')
    const rect = node('rectangle', 10, 10, 120, 80)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await renderNode(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    const swatch = host!.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!
    await act(async () => swatch.click())

    const pop = document.querySelector<HTMLElement>('.property-color-popover[data-ui-mode="figma"]')!
    expect(pop).not.toBeNull()

    // Contrast is collapsed by default on solid fills.
    const contrastToggle = pop.querySelector<HTMLButtonElement>('[data-testid="color-contrast-toggle"]')!
    expect(contrastToggle).not.toBeNull()
    expect(contrastToggle.getAttribute('aria-pressed')).toBe('false')
    expect(pop.querySelector('[data-testid="color-contrast-panel"]')).toBeNull()
    expect(pop.querySelector('[data-testid="contrast-standard-wcag"]')).toBeNull()
    expect(pop.querySelector('svg.property-color-contrast-line')).toBeNull()

    // Clicking the contrast icon expands contrast details & spectrum boundary line.
    await act(async () => contrastToggle.click())
    expect(contrastToggle.getAttribute('aria-pressed')).toBe('true')
    expect(pop.querySelector('[data-testid="color-contrast-panel"]')).not.toBeNull()
    expect(pop.querySelector('[data-testid="contrast-standard-wcag"]')).not.toBeNull()
    expect(pop.querySelector('svg.property-color-contrast-line')).not.toBeNull()

    // Top row has 5 fill kinds + contrast + blend icon (no full-width blend label row).
    const topKinds = [...pop.querySelectorAll<HTMLButtonElement>('.property-color-kinds button')]
      .map(b => b.getAttribute('aria-label'))
    expect(topKinds).toEqual(['纯色', '渐变', '图片', '视频', '图案', '对比度检查', '填充混合模式'])
    expect(pop.querySelector('label.property-color-blend')).toBeNull()
    expect(pop.querySelector('.property-color-gradient-kinds')).toBeNull()

    // Switching to Gradient reveals the secondary gradient-subtype strip.
    await act(async () => pop.querySelector<HTMLButtonElement>('.property-color-kinds button[aria-label="渐变"]')!.click())
    const subKinds = [...document.querySelectorAll<HTMLButtonElement>('.property-color-popover .property-color-gradient-kinds button')]
      .map(b => b.getAttribute('aria-label'))
    expect(subKinds).toEqual(['线性渐变', '径向渐变', '角度渐变', '菱形渐变', '网格渐变'])

    // CSS enforces single-row nowrap layout in Figma.
    const figmaCss = css('figma-editor-workspace.css')
    expect(figmaCss).toMatch(/\.property-color-popover\[data-ui-mode="figma"\]\s+\.property-color-kinds\s*\{[^}]*flex-wrap:\s*nowrap/)
  })

  test('Sketch solid fill puts [eyedropper] + [Solid|Gradient|Image] above tabs and omits WCAG contrast and blend row', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Color Parity')
    const rect = node('rectangle', 10, 10, 120, 80)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await renderNode(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    const swatch = host!.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!
    await act(async () => swatch.click())

    const pop = document.querySelector<HTMLElement>('.property-color-popover[data-ui-mode="sketch"]')!
    expect(pop).not.toBeNull()
    const header = pop.querySelector<HTMLElement>('[data-testid="sketch-color-popover-header"]')!
    expect(header).not.toBeNull()
    expect(header.querySelector('button[aria-label="从画布取色"]')).not.toBeNull()
    const kinds = [...header.querySelectorAll<HTMLButtonElement>('.property-color-kinds button')]
      .map(b => b.getAttribute('aria-label'))
    expect(kinds).toEqual(['纯色', '渐变', '图片'])

    // Row 1 (.property-color-kinds) precedes Row 2 (.property-color-tabs).
    const kindsEl = pop.querySelector('.property-color-kinds')!
    const tabsEl = pop.querySelector('.property-color-tabs')!
    expect(kindsEl.compareDocumentPosition(tabsEl) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // No WCAG contrast controls, boundary curve, or blend dropdown in Sketch.
    expect(pop.querySelector('[data-testid="color-contrast-toggle"]')).toBeNull()
    expect(pop.querySelector('[data-testid="color-contrast-panel"]')).toBeNull()
    expect(pop.querySelector('svg.property-color-contrast-line')).toBeNull()
    expect(pop.querySelector('[data-color-popover-blend]')).toBeNull()
    expect(pop.querySelector('[data-testid="color-picker-blend"]')).toBeNull()

    // Clicking Gradient reveals Sketch's 3 gradient subtypes only.
    await act(async () => header.querySelector<HTMLButtonElement>('button[aria-label="渐变"]')!.click())
    const subKinds = [...document.querySelectorAll<HTMLButtonElement>('.property-color-popover .property-color-gradient-kinds button')]
      .map(b => b.getAttribute('aria-label'))
    expect(subKinds).toEqual(['线性渐变', '径向渐变', '角度渐变'])
  })
})

describe('#8120 Dual-layout LayerFindPanel & Sketch filter menu parity', () => {
  test('Figma Cmd+F uses compact single-row bar on macOS/Linux and preserves layer tree while query is empty', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      Object.defineProperty(dom.window, 'coreDesktop', { configurable: true, value: { version: 1, platform } })
      interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
      const doc = blank(`Find ${platform}`)
      const hero = node('frame', 0, 0, 200, 120); hero.name = 'HeroCard'
      const title = node('text', 10, 10, 120, 24); title.name = 'HeroTitle'; title.text = 'Hello'
      hero.children = [title.id]
      doc.nodes = { [hero.id]: hero, [title.id]: title }
      doc.pages[0].children = [hero.id]
      const editor = track(new Editor(doc))

      await renderNode(<Layers editor={editor} />)
      await act(async () => { requestLayerFind() })

      const findEl = host!.querySelector<HTMLElement>('.layer-find')!
      expect(findEl.getAttribute('data-windows-find')).toBe('compact')
      expect(findEl.querySelector('.windows-find-bar')).not.toBeNull()
      expect(host!.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
      expect(findEl.querySelector('.layer-find-toolbar')).toBeNull()
      expect(findEl.querySelector('.layer-find-select-all-nav')).toBeNull()
      // Layer tree stays mounted and visible while search query is empty.
      expect(host!.querySelector('[role="tree"]')).not.toBeNull()

      // Typing a query switches to search results; clearing restores layer tree.
      const input = findEl.querySelector<HTMLInputElement>('.windows-find-bar input')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'HeroTitle')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'e', bubbles: true }))
      })
      expect(host!.querySelector('[role="tree"]')).toBeNull()
      expect(findEl.querySelectorAll('[role="option"]')).toHaveLength(1)

      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Backspace', bubbles: true }))
      })
      expect(host!.querySelector('[role="tree"]')).not.toBeNull()
      await act(async () => { closeLayerFind() })
    }
  })

  test('Sketch filter menu uses native terms, includes graphic/instance/hotspot with leading icons, and filters accurately', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Filter Parity')
    doc.schemaVersion = 32
    doc.designSystem = emptySystem()
    const frame = node('frame', 0, 0, 200, 200); frame.name = 'Artboard'
    const graphic = node('frame', 0, 0, 80, 80); graphic.name = 'LogoGraphic'; graphic.graphic = true
    const comp = node('frame', 0, 0, 60, 40); comp.name = 'BtnMaster'; comp.component = { variants: {}, properties: {} }
    const inst = node('frame', 0, 0, 60, 40); inst.name = 'BtnInstance'; inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
    const hotspot = node('rectangle', 0, 0, 50, 50); hotspot.name = 'TapHotspot'
    doc.nodes = { [frame.id]: frame, [graphic.id]: graphic, [comp.id]: comp, [inst.id]: inst, [hotspot.id]: hotspot }
    doc.pages[0].children = [frame.id, graphic.id, comp.id, inst.id, hotspot.id]
    authorSketchHotspot(doc, hotspot)
    const editor = track(new Editor(doc))

    await renderNode(<Layers editor={editor} />)
    const details = host!.querySelector<HTMLDetailsElement>('.sketch-layer-filters')!
    await act(async () => details.querySelector('summary')!.click())

    const buttons = [...details.querySelectorAll<HTMLButtonElement>('.sketch-layer-filter-options button')]
    const labels = buttons.map(b => b.textContent?.trim())
    expect(labels.slice(0, 8)).toEqual(['字符', '形状', '图像', '切片', '热点', '画框', '图形', '实例'])
    expect(labels).not.toContain('画板')
    expect(labels).not.toContain('文字')
    expect(buttons.every(b => b.querySelector('svg') !== null)).toBe(true)

    const visibleIds = () => [...host!.querySelectorAll<HTMLElement>('[role="treeitem"]')].map(el => el.dataset.layerId)
    for (const [filterKey, expectedId] of [
      ['graphic', graphic.id],
      ['instance', inst.id],
      ['hotspot', hotspot.id],
    ] as const) {
      const btn = details.querySelector<HTMLButtonElement>(`[data-layer-filter="${filterKey}"]`)!
      await act(async () => btn.click())
      expect(visibleIds()).toEqual([expectedId])
      await act(async () => btn.click())
    }

    const styles = css('styles.css')
    const sketchCss = css('sketch-workspace.css')
    expect(styles).toMatch(/\.sketch-layer-filter-options\s*\{[^}]*min-width:\s*176px/)
    expect(sketchCss).toMatch(/\.sketch-layer-filter-options\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*10px\)/)
  })
})

describe('#8121 Figma 126 Dev Mode inspector & toolbar parity', () => {
  test('localizes stroke cap/join in zh-CN & en, prevents dt wrapping, puts live CSS code first, and styles Dev toggle green', async () => {
    const doc = blank('Dev Parity')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.name = 'PrimaryBox'
    rect.fills = [paint('#3b82f6')]
    rect.strokes = [
      { ...stroke('#2b74ff', 2), align: 'center', cap: 'round', join: 'round' },
      { ...stroke('#111111', 1), align: 'inside', cap: 'butt', join: 'miter' },
      { ...stroke('#222222', 1), align: 'outside', cap: 'square', join: 'bevel' },
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await renderNode(<DevInspector editor={editor} document={editor.state.doc} page={editor.state.page} selection={[rect.id]} locale="zh-CN" />)
    const strokeValues = [...host!.querySelectorAll<HTMLElement>('[data-property="描边"] dd')].map(el => el.textContent ?? '')
    expect(strokeValues[0]).toContain('端点 圆头 · 连接 圆角')
    expect(strokeValues[1]).toContain('端点 平头 · 连接 尖角')
    expect(strokeValues[2]).toContain('端点 方头 · 连接 斜切')
    expect(strokeValues.join(' ')).not.toMatch(/\b(round|butt|square|miter|bevel)\b/)

    // Live <pre data-testid="dev-generated-code"> appears right after the compact header row.
    const codeSection = host!.querySelector<HTMLElement>('section[aria-label="代码"]')!
    const pre = codeSection.querySelector<HTMLElement>('[data-testid="dev-generated-code"]')!
    expect(pre).not.toBeNull()
    const beforePreControls = [...codeSection.querySelectorAll<HTMLElement>('button, input, select')]
      .filter(el => (el.compareDocumentPosition(pre) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
    expect(beforePreControls.length).toBeLessThanOrEqual(4)
    const beforePreMuted = [...codeSection.querySelectorAll<HTMLElement>('p.muted')]
      .filter(el => (el.compareDocumentPosition(pre) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
    expect(beforePreMuted).toHaveLength(0)

    // Secondary HTML handoff actions live below <pre> inside the handoff disclosure.
    const handoff = codeSection.querySelector<HTMLDetailsElement>('[data-testid="dev-code-handoff"]')!
    expect(handoff).not.toBeNull()
    expect(pre.compareDocumentPosition(handoff) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(handoff.open).toBe(false)

    // English stroke cap/join localization check.
    await renderNode(<DevInspector editor={editor} document={editor.state.doc} page={editor.state.page} selection={[rect.id]} locale="en" />)
    const enStroke = host!.querySelector<HTMLElement>('[data-property="Stroke"] dd')?.textContent ?? ''
    expect(enStroke).toContain('Cap Round · Join Round')

    // CSS contracts for dt nowrap and light/dark green Dev Mode toggle.
    const polish = css('chrome-polish.css')
    expect(polish).toMatch(/\.dev-inspector\s+dt\s*\{[^}]*flex:\s*0 0 auto;[^}]*white-space:\s*nowrap;/)
    const figmaCss = css('figma-editor-workspace.css')
    expect(figmaCss).toMatch(/\[data-dev-mode="on"\][^{]*\.figma-toolbelt-mode\s*>\s*\[data-testid="dev-mode-toggle"\]\[aria-checked="true"\]\s*\{[^}]*#14ae5c/)
    expect(figmaCss).toMatch(/:root\[data-figma-appearance="dark"\][^{]*\[data-dev-mode="on"\][^{]*\.figma-toolbelt-mode\s*>\s*\[data-testid="dev-mode-toggle"\]\[aria-checked="true"\]\s*\{[^}]*#14ae5c/)
  })
})

describe('#8127 Figma 126 bottom toolbar dropdowns & tool icons parity', () => {
  test('uses dark #1e1e1e Figma popover styles, native # Frame & blade Slice icons, 3-item Frame menu, and 7-item Shape menu', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Toolbar Parity')
    const editor = track(new Editor(doc))
    const shortcutContext: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    const moveTool = { id: 'select' as const, label: '移动', key: 'V', icon: toolGlyph.select }
    const regionTool = { id: 'frame' as const, label: '画板', key: 'F / A', icon: toolGlyph.frame }
    const sectionTool = { id: 'section' as const, label: '分区', key: '⇧S', icon: toolGlyph.section }
    const sliceTool = { id: 'slice' as const, label: '切片', key: '⌃⇧S', icon: toolGlyph.slice }
    const shapeTools = [
      { id: 'rectangle' as const, label: '矩形', key: 'R', icon: toolGlyph.rectangle },
      { id: 'line' as const, label: '直线', key: 'L', icon: toolGlyph.line },
      { id: 'arrow' as const, label: '箭头', key: '⇧L', icon: toolGlyph.arrow },
      { id: 'ellipse' as const, label: '椭圆', key: 'O', icon: toolGlyph.ellipse },
      { id: 'polygon' as const, label: '多边形', key: '', icon: toolGlyph.polygon },
      { id: 'star' as const, label: '星形', key: '', icon: toolGlyph.star },
    ]
    const drawingTool = { id: 'pen' as const, label: '钢笔', key: 'P', icon: toolGlyph.pen }
    const utilityTool = { id: 'eyedropper' as const, label: '吸管', key: 'I', icon: toolGlyph.eyedropper }

    const props: AppDesignToolbarProps = {
      editor,
      state: editor.state,
      locale: 'zh-CN',
      english: false,
      toolbarText: canvasText['zh-CN'],
      shortcutContext,
      ready: true,
      showHome: false,
      source: undefined,
      largeDocument: null,
      toolbarDisabled: false,
      figmaDev: false,
      figmaDraw: false,
      figmaDesignTools: false,
      figmaVectorEdit: false,
      figmaViewsFloat: false,
      dockedVector: null,
      tools: [moveTool, regionTool, sectionTool, sliceTool, ...shapeTools, drawingTool],
      shapeTools,
      drawingTools: [drawingTool],
      utilityTools: [utilityTool],
      moveTool,
      regionTool,
      shapeTool: shapeTools[0],
      drawingTool,
      utilityTool,
      showMove: false,
      showRegions: true,
      showShapes: true,
      showDrawing: false,
      showUtility: false,
      showCommands: false,
      showAnimation: false,
      commandSearchOpen: false,
      commandSearchLabel: '快速操作',
      alignment: { align: false, distribute: false },
      resourcesLabel: '资源',
      handToolLabel: '抓手',
      codeToolLabel: '代码',
      codeToolKey: '',
      placeVideoInput: { current: null },
      chooseTool: () => {},
      exitVectorEdit: () => {},
      openToolbarMenu: () => {},
      setShowMove: () => {},
      setShowRegions: () => {},
      setShowShapes: () => {},
      setShowDrawing: () => {},
      setShowUtility: () => {},
      setShowCommands: () => {},
      setShowFramePresets: () => {},
      setShowShapeBuilder: () => {},
      setShowTools: () => {},
      setShowAnimation: () => {},
      insertSpecification: () => {},
      insertResource: () => {},
      commandDisabled: () => false,
      action: (label, _Icon, fn, disabled, menuItem) => (
        <button key={label} type="button" role={menuItem ? 'menuitem' : undefined} disabled={disabled} onClick={fn}>{label}</button>
      ),
    }

    await renderNode(<AppDesignToolbar {...props} />)

    // Region dropdown: strictly 3 items with native F / ⇧S / ⌃⇧S shortcuts and no devicePresets.
    const regionMenu = document.querySelector<HTMLElement>('.tool-popover-content[data-ui-mode="figma"][aria-label="区域工具"]')!
    expect(regionMenu).not.toBeNull()
    const regionItems = [...regionMenu.querySelectorAll<HTMLButtonElement>('button')]
    expect(regionItems).toHaveLength(3)
    expect(regionItems.map(b => [b.querySelector('span')?.textContent, b.querySelector('kbd')?.textContent])).toEqual([
      ['画板', 'F'],
      ['分区', '⇧S'],
      ['切片', '⌃⇧S'],
    ])
    expect(regionMenu.textContent).not.toContain('设备与尺寸预设')

    // Frame glyph is the 4-line # grid; Slice glyph is the angled knife blade (not #).
    const framePaths = [...regionItems[0].querySelectorAll('svg path')].map(p => p.getAttribute('d'))
    expect(framePaths).toEqual(['M8 4v16', 'M16 4v16', 'M4 8h16', 'M4 16h16'])
    const slicePaths = [...regionItems[2].querySelectorAll('svg path')].map(p => p.getAttribute('d'))
    expect(slicePaths).toHaveLength(2)
    expect(slicePaths.join(' ')).not.toContain('M8.5 8.5h7v7h-7z')

    // Shape dropdown: strictly 7 items with unified Image/video entry and icon.
    const shapeMenu = document.querySelector<HTMLElement>('.tool-popover-content[data-ui-mode="figma"][aria-label="形状工具"]')!
    expect(shapeMenu).not.toBeNull()
    const shapeItems = [...shapeMenu.querySelectorAll<HTMLButtonElement>('button')]
    expect(shapeItems).toHaveLength(7)
    expect(shapeItems.map(b => b.querySelector('span')?.textContent)).toEqual([
      '矩形', '直线', '箭头', '椭圆', '多边形', '星形', '置入图片 / 视频…',
    ])
    expect(shapeItems.every(b => b.querySelector('svg') !== null)).toBe(true)

    // CSS contract: .tool-popover-content[data-ui-mode="figma"] uses #1e1e1e surface & #0d99ff highlight.
    const figmaCss = css('figma-editor-workspace.css')
    expect(figmaCss).toMatch(/\.tool-popover-content\[data-ui-mode="figma"\]\s*\{[^}]*background:\s*#1e1e1e;[^}]*color:\s*#ffffff;/)
    expect(figmaCss).toMatch(/\.tool-popover-content\[data-ui-mode="figma"\][^{]*hover:not\(:disabled\)[^{]*\{[^}]*background:\s*#0d99ff;/)
    const sketchCss = css('sketch-workspace.css')
    expect(sketchCss).toContain('.tool-popover-content[data-ui-mode="sketch"]')
  })
})
