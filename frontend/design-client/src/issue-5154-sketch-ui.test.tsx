// @vitest-environment jsdom
// Issue #5154: Sketch asset-view library controls/virtual rows, narrow toolbar
// overflow and docked-compact header rules, deep layer indentation/breadcrumb,
// missing Sketch context-menu commands, blank-canvas Layout checked state, and
// dark in-window prototype/assets contrast. jsdom + CSS contracts only.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { Layers } from './Layers'
import { SketchAssetBrowser } from './SketchAssetBrowser'
import { SketchWindowTools } from './SketchWindowTools'
import { canvasContextItems } from './canvas-menu-model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let mount: HTMLDivElement
let root: Root
const editors: Editor[] = []
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')

beforeEach(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: TestResizeObserver })
  Element.prototype.scrollTo = () => {}
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch', sketchAppearance: 'light' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth)
  else delete (HTMLElement.prototype as unknown as { clientWidth?: number }).clientWidth
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight)
  else delete (HTMLElement.prototype as unknown as { clientHeight?: number }).clientHeight
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function mockAssetViewport(width: number, height: number) {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) { return this.classList?.contains('sketch-asset-list') ? width : 0 },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) { return this.classList?.contains('sketch-asset-list') ? height : 0 },
  })
}

describe('#5154 Sketch asset browser virtual layout', () => {
  test('recomputes virtual columns and compact row height when viewMode toggles', async () => {
    mockAssetViewport(860, 600)
    const items = Array.from({ length: 40 }, (_, index) => ({ id: `asset-${index}`, name: `Asset ${String(index).padStart(2, '0')}` }))
    const doc = blank('Asset virtual')
    const render = async (viewMode: 'grid' | 'list') => {
      await act(async () => {
        root.render(
          <SketchAssetBrowser
            doc={doc}
            items={items}
            category="symbols"
            id="asset-browser-5154"
            title="Components"
            icon={<span />}
            needle=""
            empty="None"
            en={false}
            actions={() => null}
            insert={() => {}}
            returnToCanvas={() => {}}
            viewMode={viewMode}
          />,
        )
      })
    }
    await render('grid')
    const rows = () => mount.querySelector<HTMLElement>('.asset-virtual-rows')!
    // width 860 -> floor((860 + 40) / (265 + 40)) = 2 columns, 20 rows at 340px.
    expect(rows().style.height).toBe(`${44 + 20 * 340}px`)
    expect(mount.querySelector<HTMLElement>('.asset-virtual-rows ul')!.style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))')

    await render('list')
    // List view is a single full-width column: 40 rows at 64px each.
    expect(rows().style.height).toBe(`${44 + 40 * 64}px`)
    const list = mount.querySelector<HTMLElement>('.asset-virtual-rows ul')!
    expect(list.style.display).toBe('flex')
    expect(list.style.gridTemplateColumns).toBe('')
  })
})

describe('#5154 Sketch narrow toolbar overflow menu', () => {
  test('overflow trigger has a tool-group capsule, includes Edit, omits duplicate Preview, and enables Add Shapes', async () => {
    const doc = blank('Overflow')
    const a = node('rectangle', 0, 0, 60, 40), b = node('rectangle', 80, 0, 60, 40)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([a.id])
    const noop = () => {}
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
          onPreview={noop}
        />,
      )
    })
    const trigger = mount.querySelector<HTMLButtonElement>('button.sketch-toolbar-overflow')!
    expect(trigger).not.toBeNull()
    expect(trigger.closest('.tool-group')?.getAttribute('data-sketch-tools')).toBe('overflow')
    await act(async () => { trigger.click() })
    const menu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="更多工具"]')
    expect(menu()).not.toBeNull()
    const menuButtons = () => [...menu()!.querySelectorAll<HTMLButtonElement>('button')]
    const editButton = menuButtons().find(button => button.textContent?.trim() === '编辑')
    expect(editButton).toBeTruthy()
    expect(editButton!.disabled).toBe(false)
    expect(menuButtons().filter(button => button.textContent?.trim() === '预览')).toHaveLength(0)

    await act(async () => { editor.select([a.id, b.id]) })
    if (trigger.getAttribute('aria-expanded') !== 'true') await act(async () => { trigger.click() })
    const addShapes = menuButtons().find(button => button.textContent?.trim() === '添加形状')!
    expect(addShapes).toBeTruthy()
    expect(addShapes.disabled).toBe(false)
  })
})

describe('#5154 Sketch context menu commands', () => {
  const imageUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg=='

  test('all eight built commands render in branches/direct rows and Rotate Copies appears once', async () => {
    const doc = blank('Context commands')
    const image = node('rectangle', 20, 20, 80, 60)
    image.fills = [{ ...paint('#ffffff', 'image'), image: imageUri }]
    doc.nodes[image.id] = image
    doc.pages[0].children = [image.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([image.id])
    const items = canvasContextItems(editor, { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }, 'sketch', 'canvas')
    for (const command of ['copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose', 'set-tool-cut', 'swap-fills-and-strokes', 'resize-to-original-size', 'edit-bitmap', 'convert-vector'] as const)
      expect(items.some(item => item.command === command), command).toBe(true)

    await act(async () => {
      root.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="canvas" onClose={() => {}} />)
    })
    const main = () => document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')!
    const submenu = () => document.querySelector<HTMLElement>('.canvas-context-submenu')!
    const openBranch = async (name: string) => {
      await act(async () => { main().querySelector<HTMLButtonElement>(`[data-menu-group="${name}"]`)!.click() })
      return submenu()
    }
    expect(main().querySelector('[data-menu-command="swap-fills-and-strokes"]')).not.toBeNull()
    for (const command of ['copy-as-tailwind', 'copy-as-swiftui', 'copy-as-compose']) {
      const copy = await openBranch('copy')
      expect(copy.querySelector(`[data-menu-command="${command}"]`), command).not.toBeNull()
    }
    const transform = await openBranch('transform')
    expect(transform.querySelector('[data-menu-command="resize-to-original-size"]')).not.toBeNull()
    expect(transform.querySelector('[data-menu-command="rotate-copies"]')).toBeNull()
    const path = await openBranch('path')
    for (const command of ['set-tool-cut', 'edit-bitmap', 'convert-vector', 'rotate-copies'])
      expect(path.querySelector(`[data-menu-command="${command}"]`), command).not.toBeNull()
    expect(path.querySelectorAll('[data-menu-command="rotate-copies"]')).toHaveLength(1)
  })

  test('blank Sketch canvas View > Layout checked state follows sketchLayoutShown', async () => {
    const editor = new Editor(blank('Blank layout'))
    editors.push(editor)
    const context = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
    const layoutItem = () => canvasContextItems(editor, context, 'sketch', 'empty-canvas')
      .find(item => item.command === 'toggle-layout-guides')!
    expect(editor.state.showAuthoredLayout).toBeUndefined()
    expect(layoutItem().checked).toBe(false)

    await act(async () => {
      root.render(<CanvasContextMenu editor={editor} x={40} y={40} worldPoint={{ x: 0, y: 0 }} origin="empty-canvas" onClose={() => {}} />)
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-menu-group="view"]')!.click()
    })
    expect(document.querySelector('.canvas-context-submenu [data-menu-command="toggle-layout-guides"]')?.getAttribute('aria-checked')).toBe('false')

    await act(async () => { editor.set({ showAuthoredLayout: true }) })
    expect(layoutItem().checked).toBe(true)
  })
})

describe('#5154 Sketch deep layer tree', () => {
  test('caps indentation, allows horizontal scrolling and exposes a layer breadcrumb', async () => {
    const doc = blank('Deep layers')
    let parentId: string | undefined
    const roots: string[] = []
    let leafId = ''
    for (let depth = 0; depth < 9; depth++) {
      const layer = node(depth === 8 ? 'rectangle' : 'frame', depth * 4, depth * 4, 100, 80)
      layer.name = `Depth ${depth}`
      layer.clip = false
      doc.nodes[layer.id] = layer
      if (parentId) doc.nodes[parentId].children.push(layer.id)
      else roots.push(layer.id)
      parentId = layer.id
      leafId = layer.id
    }
    doc.pages[0].children = roots
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([leafId])
    await act(async () => { root.render(<Layers editor={editor} showPages={false} />) })
    await act(async () => { await Promise.resolve() })
    const breadcrumb = mount.querySelector<HTMLElement>('[data-testid="sketch-layer-breadcrumb"]')!
    expect(breadcrumb).not.toBeNull()
    expect(breadcrumb.textContent).toContain('Depth 0')
    expect(breadcrumb.textContent).toContain('Depth 8')
    const leafRow = mount.querySelector<HTMLElement>(`[data-testid="layer-${leafId}"]`)!
    expect(leafRow).not.toBeNull()
    expect(parseFloat(leafRow.style.paddingLeft)).toBeLessThanOrEqual(50)
    const inner = mount.querySelector<HTMLElement>('.layer-list > div')!
    expect(parseFloat(inner.style.minWidth)).toBeGreaterThan(230)
  })
})
