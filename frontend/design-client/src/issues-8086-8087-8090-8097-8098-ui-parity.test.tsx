// @vitest-environment jsdom
// Focused regression tests for #8086, #8087, #8090, #8097, and #8098
// (Figma 126 & Sketch 2026 Context Menu, Contextual Toolbar, Insert Menu,
// Zoom/View Dropdown, and Prototype Inspector/Wire parity).
// jsdom unit/component verification only — no real-GPU Electron claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import CanvasContextMenu from './CanvasContextMenu'
import { DesignTools } from './DesignTools'
import { PrototypeWire } from './PrototypeWire'
import { SketchWindowTools } from './SketchWindowTools'
import { ViewControls } from './ViewControls'
import { Editor } from './engine'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke } from './model'
import { resetAgentDockForTests } from './design-ai/design-agent-dock'
import { resolveShortcut, shortcutLabel, toolShortcutLabel, type ShortcutContext } from './shortcut-profiles'
import { shortcutPreference } from './shortcut-preference'
import { SKETCH_TOOLBAR_PREFS_KEY, defaultSketchToolbarPrefs } from './sketch-toolbar-prefs'
import { localizedToolLabel } from './tool-registry'
import { isSketchRoundedRectangleMode, isSketchTriangleMode } from './editor-commands'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function setDesktopPlatform(platform: 'darwin' | 'win32' | 'linux' | undefined) {
  const win = window as unknown as { coreDesktop?: Record<string, unknown> }
  if (!platform) {
    delete win.coreDesktop
  } else {
    win.coreDesktop = { version: 1, platform }
  }
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: class { observe() {} unobserve() {} disconnect() {} },
    })
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  localStorage.clear()
  setDesktopPlatform(undefined)
  resetAgentDockForTests()
  interfacePreference.reset()
  shortcutPreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  setDesktopPlatform(undefined)
  resetAgentDockForTests()
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('#8086 Figma 126 cross-platform & layer-tree context menu parity', () => {
  function groupFixture() {
    const doc = blank('117')
    const frame = node('frame', 0, 0, 600, 400); frame.name = 'Frame 117'
    const bg = node('rectangle', 0, 0, 100, 60); bg.name = 'Bg'
    const group = node('group', 40, 40, 180, 64); group.name = '组合 37'
    const child = node('rectangle', 0, 0, 180, 64); child.name = 'Child'
    child.strokes = [stroke('#111111', 2)]
    group.children = [child.id]
    frame.children = [bg.id, group.id]
    doc.nodes = { [frame.id]: frame, [bg.id]: bg, [group.id]: group, [child.id]: child }
    doc.pages[0].children = [frame.id]
    const editor = track(new Editor(doc))
    editor.select([group.id])
    return { editor, frame, group }
  }

  test.each([
    ['darwin', 'canvas'],
    ['darwin', 'layers'],
    ['win32', 'canvas'],
    ['win32', 'layers'],
    ['linux', 'canvas'],
    ['linux', 'layers'],
  ] as const)('%s + %s renders Figma 126 top-level hierarchy with Copy first, Rename AI beside Rename, and assistant AI in More', async (platform, origin) => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    shortcutPreference.set('figma-like')
    setDesktopPlatform(platform)
    Object.defineProperty(navigator, 'platform', {
      configurable: true,
      value: platform === 'darwin' ? 'MacIntel' : platform === 'win32' ? 'Win32' : 'Linux x86_64',
    })
    const { editor } = groupFixture()

    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={40}
          y={40}
          worldPoint={{ x: 0, y: 0 }}
          origin={origin}
          onCollapseLayers={origin === 'layers' ? () => {} : undefined}
          onClose={() => {}}
        />,
      )
    })

    const menu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')
    expect(menu).not.toBeNull()
    expect(menu?.dataset.figmaDesktopMenu).toBe('true')
    const rows = [...(menu?.children ?? [])] as HTMLElement[]
    const commands = rows.flatMap(el => el.dataset.menuCommand ? [el.dataset.menuCommand] : [])
    const groups = rows.flatMap(el => el.dataset.menuGroup ? [el.dataset.menuGroup] : [])

    // Copy is always the very first row, never displaced by AI entries.
    expect(rows[0]?.dataset.menuCommand).toBe('copy')
    expect(commands).not.toContain('ai-open-assistant')
    expect(commands).not.toContain('ai-annotation-queue')

    // Native Figma 126 top-level actions are present on macOS, Windows, Linux, canvas & layers.
    for (const expected of ['bring-to-front', 'send-to-back', 'group', 'frame-selection', 'ungroup', 'rename', 'ai-rename-layers', 'flatten', 'outline-stroke', 'mask-selection', 'auto-layout', 'create-component', 'hide-selection', 'lock-selection', 'flip-horizontal', 'flip-vertical']) {
      expect(commands, `${platform}/${origin} missing ${expected}`).toContain(expected)
    }
    expect(commands.indexOf('ai-rename-layers')).toBe(commands.indexOf('rename') + 1)
    expect(groups).toContain('copy-as')
    expect(groups).toContain('layout-options')
    expect(groups).toContain('more')

    if (origin === 'layers') {
      expect(commands).toContain('collapse-layers')
    }

    // No consecutive separators.
    expect(rows.some((row, idx) => row.getAttribute('role') === 'separator' && rows[idx + 1]?.getAttribute('role') === 'separator')).toBe(false)

    // More > holds AI assistant & annotation queue.
    const moreBtn = menu?.querySelector<HTMLButtonElement>('[data-menu-group="more"]')
    expect(moreBtn).not.toBeNull()
    await act(async () => { moreBtn?.click() })
    const moreMenu = document.querySelector<HTMLElement>('.canvas-context-submenu')
    expect(moreMenu?.querySelector('[data-menu-command="ai-open-assistant"]')).not.toBeNull()
    expect(moreMenu?.querySelector('[data-menu-command="ai-annotation-queue"]')).not.toBeNull()

    // More layout options > submenu works on macOS/Linux/layers too.
    const layoutBtn = menu?.querySelector<HTMLButtonElement>('[data-menu-group="layout-options"]')
    await act(async () => { layoutBtn?.click() })
    const layoutMenu = document.querySelector<HTMLElement>('.canvas-context-submenu')
    expect(layoutMenu?.querySelector('[data-menu-command="suggest-auto-layout"]')).not.toBeNull()
    expect(layoutMenu?.querySelector('[data-menu-command="fit-frame-content"]')).not.toBeNull()
  })

  test('negative control: Sketch layout remains strictly isolated from Figma 126 menu structure', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    setDesktopPlatform('darwin')
    const { editor } = groupFixture()
    await act(async () => {
      root?.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
    })
    const menu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')
    expect(menu?.dataset.uiMode).toBe('sketch')
    expect(menu?.dataset.figmaDesktopMenu).toBeUndefined()
    expect(menu?.querySelector('[data-menu-group="layout-options"]')).toBeNull()
    expect(menu?.querySelector('[data-menu-command="export-selected"]')).not.toBeNull()
  })
})

describe('#8087 Sketch 2026 contextual toolbar deduplication and disabled guards', () => {
  const noop = () => {}

  async function mountToolbar(editor: Editor) {
    await act(async () => {
      root?.render(
        <SketchWindowTools
          editor={editor}
          disabled={false}
          onPresets={noop}
          onImages={noop}
          onSystems={noop}
          onShapeBuilder={noop}
          onSection={noop}
          onEditText={noop}
          onPreview={noop}
        />,
      )
    })
    return host?.querySelector<HTMLElement>('.sketch-window-tools') ?? null
  }

  test('renders Edit, Mask, and Component exactly once and disables them when selection is locked', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Toolbar parity')
    const rectA = node('rectangle', 0, 0, 100, 60); rectA.name = 'StandaloneRect'
    const rectB = node('rectangle', 120, 0, 100, 60); rectB.name = 'OtherRect'
    const text = node('text', 0, 100, 120, 30); text.text = 'Hello'
    const master = node('frame', 300, 0, 120, 60); master.component = { variants: {}, properties: {} }
    const inst = node('frame', 300, 100, 120, 60); inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    doc.nodes = { [rectA.id]: rectA, [rectB.id]: rectB, [text.id]: text, [master.id]: master, [inst.id]: inst }
    doc.pages[0].children = [rectA.id, rectB.id, text.id, master.id, inst.id]
    const editor = track(new Editor(doc))

    // Empty idle state: no context capsule, edit group hidden.
    const toolbar = await mountToolbar(editor)
    expect(toolbar?.querySelector('[data-sketch-tools="context"]')).toBeNull()
    expect(toolbar?.querySelector<HTMLElement>('[data-sketch-tools="edit"]')?.hidden).toBe(true)

    // Unlocked single rectangle: exactly one edit button, no duplicate context capsule.
    await act(async () => { editor.select([rectA.id]) })
    expect(toolbar?.querySelector('[data-sketch-tools="context"]')).toBeNull()
    const editButtons = [...(toolbar?.querySelectorAll<HTMLButtonElement>('[data-toolbar-item-id="edit"], [data-sketch-context-action="edit-layer"]') ?? [])]
    expect(editButtons).toHaveLength(1)
    expect(editButtons[0].disabled).toBe(false)

    // Locked single rectangle: single edit button is strictly disabled.
    await act(async () => { editor.update([rectA.id], { locked: true }, 'lock') })
    const lockedEdit = toolbar?.querySelector<HTMLButtonElement>('[data-toolbar-item-id="edit"]')
    expect(lockedEdit?.disabled).toBe(true)

    // Single text layer: single edit-text button, respects lock.
    await act(async () => { editor.select([text.id]) })
    expect(toolbar?.querySelectorAll('[data-toolbar-item-id="edit"], [data-sketch-context-action="edit-text"]')).toHaveLength(1)
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-sketch-context-action="edit-text"]')?.disabled).toBe(false)
    await act(async () => { editor.update([text.id], { locked: true }, 'lock text') })
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-sketch-context-action="edit-text"]')?.disabled).toBe(true)

    // Component instance: single component button, enabled when unlocked and disabled when locked.
    await act(async () => { editor.select([inst.id]) })
    const compBtns = [...(toolbar?.querySelectorAll<HTMLButtonElement>('[data-toolbar-item-id="create-component"], [data-sketch-context-action="component-action"]') ?? [])]
    expect(compBtns).toHaveLength(1)
    expect(compBtns[0].disabled).toBe(false)
    expect(compBtns[0].getAttribute('aria-label')).toBe('分离实例')
    await act(async () => { editor.update([inst.id], { locked: true }, 'lock inst') })
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-toolbar-item-id="create-component"]')?.disabled).toBe(true)

    // Multi-selection containing a locked rectangle: single mask button (disabled) AND both union & subtract disabled.
    await act(async () => { editor.select([rectA.id, rectB.id]) })
    const maskBtns = [...(toolbar?.querySelectorAll<HTMLButtonElement>('[data-toolbar-item-id="mask-selection"], [data-sketch-context-action="mask-selection"]') ?? [])]
    expect(maskBtns).toHaveLength(1)
    expect(maskBtns[0].disabled).toBe(true)
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-sketch-context-action="boolean-union"]')?.disabled).toBe(true)
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-sketch-context-action="boolean-subtract"]')?.disabled).toBe(true)

    // Unlocking rectA re-enables union, subtract, and mask.
    await act(async () => {
      editor.change('unlock', draft => {
        draft.nodes[rectA.id].locked = false
      })
    })
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-sketch-context-action="boolean-union"]')?.disabled).toBe(false)
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-sketch-context-action="boolean-subtract"]')?.disabled).toBe(false)
    expect(toolbar?.querySelector<HTMLButtonElement>('[data-toolbar-item-id="mask-selection"]')?.disabled).toBe(false)
  })

  test('respects toolbarPrefs.hidden in custom order without leaking hidden contextual duplicates', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const prefs = defaultSketchToolbarPrefs()
    prefs.order = [...prefs.order.slice(1), prefs.order[0]]
    prefs.hidden = ['edit', 'mask-selection', 'create-component', 'combine']
    localStorage.setItem(SKETCH_TOOLBAR_PREFS_KEY, JSON.stringify(prefs))

    const doc = blank('Custom hidden')
    const a = node('rectangle', 0, 0, 80, 60)
    const b = node('rectangle', 100, 0, 80, 60)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = track(new Editor(doc))
    editor.select([a.id])
    const toolbar = await mountToolbar(editor)

    expect(toolbar?.querySelector('[data-toolbar-item-id="edit"]')).toBeNull()
    expect(toolbar?.querySelector('[data-sketch-context-action="edit-layer"]')).toBeNull()
    expect(toolbar?.querySelector('[data-toolbar-item-id="mask-selection"]')).toBeNull()
    expect(toolbar?.querySelector('[data-toolbar-item-id="create-component"]')).toBeNull()

    await act(async () => { editor.select([a.id, b.id]) })
    expect(toolbar?.querySelector('[data-sketch-context-action="boolean-union"]')).toBeNull()
    expect(toolbar?.querySelector('[data-sketch-context-action="boolean-subtract"]')).toBeNull()
    expect(toolbar?.querySelector('[data-sketch-context-action="mask-selection"]')).toBeNull()
  })
})

describe('#8097 Sketch 2026 compact 5-group Insert menu, submenus, terminology, and shortcuts', () => {
  test('renders 5 groups (4 separators, 12 items), Shapes/Libraries submenus, and native terminology & shortcuts', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    shortcutPreference.set('sketch-like')
    const doc = blank('Insert parity')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    const onInsertSymbol = vi.fn()
    const onInsertTextStyle = vi.fn()
    const onPresets = vi.fn()
    const noop = () => {}

    await act(async () => {
      root?.render(
        <SketchWindowTools
          editor={editor}
          disabled={false}
          onPresets={onPresets}
          onInsertSymbol={onInsertSymbol}
          onInsertTextStyle={onInsertTextStyle}
          onImages={noop}
          onSystems={noop}
          onShapeBuilder={noop}
          onSection={noop}
          onEditText={noop}
        />,
      )
    })

    const insertBtn = host?.querySelector<HTMLButtonElement>('button.sketch-insert-tool')
    expect(insertBtn).not.toBeNull()
    await act(async () => { insertBtn?.click() })
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="置入"]')
    expect(menu).not.toBeNull()

    const items = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]') ?? [])]
    const labelOf = (el: HTMLElement) => el.querySelector('span')?.textContent ?? el.textContent ?? ''
    const kbdOf = (label: string) => items.find(el => labelOf(el) === label)?.querySelector('kbd')?.textContent ?? ''

    expect(items.map(labelOf)).toEqual([
      '画框', '图形', '分区',
      '字符', '图像…', '组件…', '素材库',
      '形状', '矢量', '铅笔',
      '交互', '切片',
    ])
    expect(menu?.querySelectorAll('[role="separator"]')).toHaveLength(4)
    expect(items.map(labelOf)).not.toContain('热点')
    expect(items.map(labelOf)).not.toContain('钢笔')
    expect(items.map(labelOf)).not.toContain('文本')
    expect(items.map(labelOf)).not.toContain('矩形')

    expect(kbdOf('画框')).toBe('F')
    expect(kbdOf('图形')).toBe('G')
    expect(kbdOf('分区')).toBe('S')
    expect(kbdOf('字符')).toBe('T')
    expect(kbdOf('组件…')).toBe('C')
    expect(kbdOf('矢量')).toBe('V')
    expect(kbdOf('铅笔')).toBe('P')
    expect(kbdOf('交互')).toBe('I')
    expect(kbdOf('切片')).toBe('E')

    // Shapes submenu contains all 8 basic shapes and arms rounded rectangle / triangle.
    await act(async () => { menu?.querySelector<HTMLButtonElement>('[data-insert-submenu="shapes"]')?.click() })
    const shapesPanel = document.querySelector<HTMLElement>('[data-insert-submenu-panel="shapes"]')
    expect(shapesPanel).not.toBeNull()
    const shapeItems = [...(shapesPanel?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    expect(shapeItems.map(labelOf)).toEqual(['矩形', '圆角矩形', '椭圆', '三角形', '直线', '箭头', '多边形', '星形'])

    const roundedBtn = shapeItems.find(el => labelOf(el) === '圆角矩形')
    await act(async () => { roundedBtn?.click() })
    expect(isSketchRoundedRectangleMode(editor)).toBe(true)

    await act(async () => { insertBtn?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-insert-submenu="shapes"]')?.click() })
    const triBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-insert-submenu-panel="shapes"] button')]
      .find(el => labelOf(el) === '三角形')
    await act(async () => { triBtn?.click() })
    expect(isSketchTriangleMode(editor)).toBe(true)

    // Libraries submenu houses styles, Place images, datasets, and device presets.
    await act(async () => { insertBtn?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-insert-submenu="libraries"]')?.click() })
    const libPanel = document.querySelector<HTMLElement>('[data-insert-submenu-panel="libraries"]')
    expect(libPanel?.textContent).toContain('文字样式…')
    expect(libPanel?.textContent).toContain('批量置入图片…')
    expect(libPanel?.textContent).toContain('设备与尺寸预设…')

    // Interaction (I) activates hotspot when nothing is selected, and arms sketchWire when a layer is selected.
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-command="sketch-create-interaction"]')?.click() })
    await vi.waitFor(() => expect(editor.state.tool).toBe('hotspot'))
    await act(async () => { editor.set({ tool: 'select' }); editor.select([rect.id]) })
    await act(async () => { insertBtn?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-command="sketch-create-interaction"]')?.click() })
    await vi.waitFor(() => expect(editor.state.sketchWire).toBe(true))

    // Negative controls: Figma tool labels & F / A shortcut label remain untouched.
    const sketchCtx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
    const figmaCtx: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    expect(toolShortcutLabel('frame', sketchCtx)).toBe('F')
    expect(toolShortcutLabel('frame', figmaCtx)).toBe('F / A')
    expect(resolveShortcut({ key: 'a', code: 'KeyA', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false }, sketchCtx)?.command).toBe('set-tool-frame')
    expect(localizedToolLabel('text', 'zh-CN')).toBe('文本')
    expect(localizedToolLabel('pen', 'zh-CN')).toBe('钢笔')
    expect(localizedToolLabel('text', 'zh-CN', undefined, 'sketch')).toBe('字符')
    expect(localizedToolLabel('pen', 'zh-CN', undefined, 'sketch')).toBe('矢量')
  })
})

describe('#8098 Dual-layout compact Zoom/View dropdown parity & macOS ⌘+/⌘-/⌘0 labels', () => {
  test('macOS shortcutLabel displays ⌘+, ⌘-, ⌘0 in both Figma and Sketch while preserving bare +/- and Shift+0 triggers', () => {
    const figmaMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: false, uiMode: 'figma' }
    const figmaMacDesktop: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

    for (const ctx of [figmaMac, figmaMacDesktop, sketchMac]) {
      expect(shortcutLabel('zoom-in', ctx)).toBe('⌘+')
      expect(shortcutLabel('zoom-out', ctx)).toBe('⌘-')
      expect(shortcutLabel('zoom-100', ctx)).toBe('⌘0')
      expect(resolveShortcut({ key: '+', code: 'Equal', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true, repeat: false, isComposing: false, defaultPrevented: false }, ctx)?.command).toBe('zoom-in')
      expect(resolveShortcut({ key: '-', code: 'Minus', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false }, ctx)?.command).toBe('zoom-out')
      expect(resolveShortcut({ key: '0', code: 'Digit0', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true, repeat: false, isComposing: false, defaultPrevented: false }, ctx)?.command).toBe('zoom-100')
    }
  })

  test('Figma compact zoom menu trims non-native clutter, splits Zoom in/out onto own rows, and shows ⌘+/⌘-/⌘0', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    shortcutPreference.set('figma-like')
    const editor = track(new Editor(blank('Figma zoom')))
    await act(async () => {
      root?.render(<ViewControls editor={editor} size={{ width: 1440, height: 900 }} fit={() => {}} compact />)
    })
    const details = host?.querySelector<HTMLDetailsElement>('details.view-menu')
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })
    const body = host?.querySelector<HTMLElement>('[data-testid="view-menu-body"]')
    expect(body?.dataset.figmaZoomMenu).toBe('true')

    // Independent Zoom in / Zoom out rows with macOS ⌘+ / ⌘-.
    expect(body?.querySelector('.zoom-steps')).toBeNull()
    expect(body?.querySelector('[data-testid="figma-zoom-in"] kbd')?.textContent).toBe('⌘+')
    expect(body?.querySelector('[data-testid="figma-zoom-out"] kbd')?.textContent).toBe('⌘-')

    // 100% preset shows ⌘0.
    const preset100 = [...(body?.querySelectorAll<HTMLButtonElement>('.zoom-presets button') ?? [])]
      .find(btn => btn.textContent?.includes('100%'))
    expect(preset100?.querySelector('kbd')?.textContent).toBe('⌘0')

    // Native view items remain accessible while non-native clutter is removed.
    expect(body?.textContent).toContain('布局参考线')
    expect(body?.textContent).toContain('标尺')
    expect(body?.querySelector('[data-testid="view-outline-trigger"]')).not.toBeNull()
    expect(body?.querySelector('[data-testid="view-toggle-minimap"]')).toBeNull()
    expect(body?.querySelector('[data-testid="view-menu-appearance"]')).toBeNull()
    expect(body?.querySelector('[data-testid="view-toggle-mask-outlines"]')).toBeNull()
    expect(body?.querySelector('[data-testid="view-toggle-frame-outlines"]')).toBeNull()
    expect(body?.querySelector('[data-testid="view-toggle-slices"]')).toBeNull()
    expect(body?.querySelectorAll('button, label').length).toBeLessThanOrEqual(18)
  })

  test('Sketch compact zoom menu shows native 5 items when unselected with ⌘+/⌘-/⌘0 and reveals selection zoom on demand', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    shortcutPreference.set('sketch-like')
    const doc = blank('Sketch zoom')
    const rect = node('rectangle', 0, 0, 100, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    await act(async () => {
      root?.render(<ViewControls editor={editor} size={{ width: 1440, height: 900 }} fit={() => {}} compact />)
    })
    const details = host?.querySelector<HTMLDetailsElement>('details.view-menu')
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })
    const body = document.body.querySelector<HTMLElement>('[data-testid="view-menu-body"]')
    expect(body?.querySelector('.zoom-presets')).toBeNull()
    expect(body?.querySelector('input[role="spinbutton"]')).toBeNull()
    expect([...(body?.querySelectorAll<HTMLButtonElement>(':scope > button') ?? [])].map(b => b.dataset.testid)).toEqual([
      'sketch-zoom-tool',
      'sketch-zoom-in',
      'sketch-zoom-out',
      'sketch-zoom-actual',
      'sketch-zoom-canvas',
    ])
    expect(body?.querySelector('[data-testid="sketch-zoom-in"] kbd')?.textContent).toBe('⌘+')
    expect(body?.querySelector('[data-testid="sketch-zoom-out"] kbd')?.textContent).toBe('⌘-')
    expect(body?.querySelector('[data-testid="sketch-zoom-actual"] kbd')?.textContent).toBe('⌘0')

    // Selecting a layer exposes Selection / Frame / Center Selection on demand.
    await act(async () => { editor.select([rect.id]) })
    expect(body?.querySelector('[data-testid="sketch-zoom-selection"]')).not.toBeNull()
    expect(body?.querySelector('[data-testid="sketch-zoom-frame"]')).not.toBeNull()
    expect(body?.querySelector('[data-testid="sketch-zoom-center"]')).not.toBeNull()
  })
})

describe('#8090 Figma 126 Prototype Inspector hierarchy, run tip, and PrototypeWire resting handles', () => {
  function prototypeFixture() {
    const doc = blank('117')
    const frame = node('frame', 0, 0, 600, 400); frame.name = 'Frame 117'
    const other = node('frame', 700, 0, 600, 400); other.name = 'Frame 118'
    const group = node('group', 40, 40, 180, 64); group.name = '组合 37'
    const child = node('rectangle', 0, 0, 180, 64); child.fills = [paint('#3b82f6')]
    group.children = [child.id]
    frame.children = [group.id]
    doc.nodes = { [frame.id]: frame, [other.id]: other, [group.id]: group, [child.id]: child }
    doc.pages[0].children = [frame.id, other.id]
    const editor = track(new Editor(doc))
    editor.select([group.id])
    return { editor, frame, other, group }
  }

  test('renders selection type h2, Interactions (+ inline) before Scroll behavior, and dismissible run tip instead of disabled Flows for non-top-level group', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { editor, frame, group } = prototypeFixture()
    await act(async () => {
      root?.render(<DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />)
    })

    // 1. Selection kind h2 at top.
    const kindHeading = host?.querySelector<HTMLElement>('h2[data-testid="prototype-selection-heading"]')
    expect(kindHeading?.textContent).toBe('编组')

    // 2. Interactions heading + inline '+' button precede Scroll behavior in DOM order.
    const interactionsHeader = host?.querySelector<HTMLElement>('[data-testid="prototype-interactions-header"]')
    const interactionsHeading = host?.querySelector<HTMLElement>('.prototype-interactions-heading')
    const addInteractionBtn = interactionsHeader?.querySelector<HTMLButtonElement>('[data-testid="prototype-add-interaction"]')
    const scrollBehavior = host?.querySelector<HTMLElement>('[data-testid="prototype-scroll-behavior"]')
    expect(interactionsHeading).not.toBeNull()
    expect(addInteractionBtn).not.toBeNull()
    expect(scrollBehavior).not.toBeNull()
    expect(
      interactionsHeading && scrollBehavior
        ? Boolean(interactionsHeading.compareDocumentPosition(scrollBehavior) & Node.DOCUMENT_POSITION_FOLLOWING)
        : false,
    ).toBe(true)

    // 3. Non-top-level group with 0 flows hides disabled PrototypeFlowsPanel & redundant Play button, showing dismissible tip.
    expect(host?.querySelector('.prototype-flows')).toBeNull()
    expect([...(host?.querySelectorAll('button') ?? [])].some(b => b.textContent?.includes('添加流程起点'))).toBe(false)
    expect([...(host?.querySelectorAll('button') ?? [])].some(b => b.textContent?.includes('播放原型'))).toBe(false)
    const tip = host?.querySelector<HTMLElement>('[data-testid="prototype-run-tip"]')
    expect(tip).not.toBeNull()
    expect(tip?.textContent).toContain('运行原型')

    // Dismissing the tip removes it cleanly.
    await act(async () => { tip?.querySelector<HTMLButtonElement>('[data-testid="prototype-run-tip-dismiss"]')?.click() })
    expect(host?.querySelector('[data-testid="prototype-run-tip"]')).toBeNull()

    // Negative control: top-level Frame 117 exposes enabled Add starting point.
    await act(async () => { editor.select([frame.id]) })
    expect(host?.querySelector<HTMLElement>('h2[data-testid="prototype-selection-heading"]')?.textContent).toBe('画板')
    const addFlowBtn = [...(host?.querySelectorAll<HTMLButtonElement>('.prototype-flows button') ?? [])]
      .find(b => b.textContent?.includes('添加流程起点'))
    expect(addFlowBtn).toBeDefined()
    expect(addFlowBtn?.disabled).toBe(false)

    // English labels check.
    await act(async () => { editor.select([group.id]); interfacePreference.set({ locale: 'en' }) })
    expect(host?.querySelector<HTMLElement>('h2[data-testid="prototype-selection-heading"]')?.textContent).toBe('Group')

    // Inline '+' button still adds an interaction cleanly.
    await act(async () => { host?.querySelector<HTMLButtonElement>('[data-testid="prototype-add-interaction"]')?.click() })
    expect(editor.state.doc.prototype?.interactions[group.id]?.length).toBe(1)
  })

  test('PrototypeWire avoids permanent 4-edge handles when resting without hover and reveals all 4 edges on hover', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { editor, group } = prototypeFixture()
    const entries = scene(editor.state.doc, editor.state.page)

    // Resting without hover: only 1 primary right-edge handle (no bottom handle crowding dimension pill).
    await act(async () => {
      root?.render(<PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="zh-CN" hoverId={null} />)
    })
    const restingHandles = [...(host?.querySelectorAll<HTMLButtonElement>('.prototype-wire-handle') ?? [])]
    expect(restingHandles).toHaveLength(1)
    expect(restingHandles[0].dataset.wireEdge).toBe('right')
    expect(restingHandles[0].dataset.wireIdle).toBe('true')
    expect(host?.querySelector('[data-wire-edge="bottom"]')).toBeNull()
    expect(host?.querySelector('[data-wire-edge="top"]')).toBeNull()
    expect(host?.querySelector('[data-wire-edge="left"]')).toBeNull()

    // Hovering the group reveals all 4 edge handles cleanly.
    await act(async () => {
      root?.render(<PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="zh-CN" hoverId={group.id} />)
    })
    const hoveredHandles = [...(host?.querySelectorAll<HTMLButtonElement>('.prototype-wire-handle') ?? [])]
    expect(hoveredHandles.map(h => h.dataset.wireEdge)).toEqual(['right', 'bottom', 'left', 'top'])
    expect(hoveredHandles.every(h => h.dataset.wireIdle === undefined)).toBe(true)
  })
})
