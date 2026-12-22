// Issue #1915 canvas chrome: component-set purple dash, mask crop cue, prototype arrow.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Layers } from './Layers'
import { PrototypePlayer } from './PrototypePlayer'
import { Editor } from './engine'
import { blank, node, type DesignNode } from './model'
import { COMPONENT_SET_PURPLE, MASK_OUTLINE_GREEN } from './page-frame-chrome'
import { setPrototypeTab } from './prototype-chrome'
import { interfacePreference } from './interface-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" data-view={JSON.stringify(props.view)} />
  } }
})

let dom: any, root: Root, editor: Editor
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  setPrototypeTab('design')
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  setPrototypeTab('design')
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function renderCanvas(nodes: DesignNode[], roots = nodes.map(node => node.id)) {
  const doc = blank('1915')
  doc.schemaVersion = 4
  doc.nodes = Object.fromEntries(nodes.map(node => [node.id, node]))
  doc.pages[0].children = roots
  editor.load(doc)
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 6; i++) await Promise.resolve() })
  return editor.state.doc
}

test('an unselected component set keeps a purple dashed container and a purple title', async () => {
  const set = node('section', 40, 40, 220, 140)
  set.componentSet = true
  set.fills = []
  set.name = '矩形 组件集'
  const variant = node('frame', 24, 48, 80, 40)
  variant.component = { variants: { 状态: '默认' }, properties: {} }
  set.children = [variant.id]
  await renderCanvas([set, variant], [set.id])
  const outline = document.querySelector('[data-testid="component-set-outline"]')
  expect(outline?.getAttribute('stroke')).toBe(COMPONENT_SET_PURPLE)
  expect(outline?.getAttribute('stroke-dasharray')).toBe('6 4')
  expect(document.querySelector('[data-testid="canvas-selection-outline"]')).toBeNull()
  const title = document.querySelector(`[data-frame-title="${set.id}"]`)
  expect(title?.textContent).toBe('矩形 组件集')
  expect(title?.getAttribute('fill')).toBe(COMPONENT_SET_PURPLE)
  await act(async () => editor.select([set.id]))
  expect(document.querySelector('[data-testid="component-set-outline"]')).toBeNull()
  const selected = document.querySelector('[data-testid="canvas-selection-outline"]')
  expect(selected?.getAttribute('data-selection-chrome')).toBe('component-set')
  expect(selected?.getAttribute('stroke')).toBe(COMPONENT_SET_PURPLE)
  expect(selected?.getAttribute('stroke-dasharray')).toBe('6 4')
  expect(document.querySelector('[data-testid="resize-0"]')?.getAttribute('fill')).toBe(COMPONENT_SET_PURPLE)
  expect(document.querySelector(`[data-frame-title="${set.id}"]`)?.getAttribute('fill')).toBe(COMPONENT_SET_PURPLE)
})

test('masked siblings indent with an upward crop arrow and the canvas shows a green mask outline', async () => {
  const mask = node('ellipse', 30, 40, 90, 70)
  const clipped = node('rectangle', 40, 50, 80, 50)
  mask.name = '蒙版'
  clipped.name = '被裁切'
  mask.mask = true
  mask.maskType = 'alpha'
  mask.maskChain = 'start'
  const doc = await renderCanvas([mask, clipped])
  // Figma hides mask outlines by default; enabling View > Mask outlines reveals green dashed outlines (#3117).
  expect(document.querySelector('[data-testid="mask-outline"]')).toBeNull()
  await act(async () => {
    interfacePreference.set({ figmaMaskOutlines: true })
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const outline = document.querySelector('[data-testid="mask-outline"]')
  expect(outline?.getAttribute('data-node-id')).toBe(mask.id)
  expect(outline?.getAttribute('stroke')).toBe(MASK_OUTLINE_GREEN)
  expect(outline?.getAttribute('stroke-dasharray')).toBe('4 3')
  interfacePreference.set({ figmaMaskOutlines: false })
  await act(async () => { root.render(<Layers editor={editor} showPages={false} />); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const maskRow = document.querySelector<HTMLElement>(`[data-testid="layer-${mask.id}"]`)!
  const clippedRow = document.querySelector<HTMLElement>(`[data-testid="layer-${clipped.id}"]`)!
  expect(maskRow.getAttribute('data-mask-role')).toBe('mask')
  expect(clippedRow.getAttribute('data-mask-crop')).toBe('up')
  expect(clippedRow.getAttribute('data-mask-id')).toBe(mask.id)
  expect(clippedRow.querySelector('[data-testid="mask-crop-arrow"]')?.textContent).toBe('↑')
  expect(Number.parseFloat(clippedRow.style.paddingLeft)).toBeGreaterThan(Number.parseFloat(maskRow.style.paddingLeft))
  expect(doc.nodes[mask.id].mask).toBe(true)
})

test('prototype connectors end in a direction arrow', async () => {
  const home = node('frame', 40, 40, 160, 120)
  const away = node('frame', 360, 40, 140, 100)
  await renderCanvas([home, away])
  await act(async () => {
    editor.change('原型连线', draft => {
      draft.prototype = { interactions: { [home.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: away.id }] }] } }
    })
    setPrototypeTab('prototype')
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const link = document.querySelector('[data-testid="prototype-link"]')
  const arrow = link?.querySelector('[data-testid="prototype-link-arrow"]')
  expect(arrow).not.toBeNull()
  expect(arrow?.tagName.toLowerCase()).toBe('polygon')
  expect(link?.querySelector('circle')).toBeNull()
  const points = arrow!.getAttribute('points')!.split(' ').map(pair => pair.split(',').map(Number))
  expect(points[0][0]).toBeGreaterThan(points[1][0])
})

test('play prototype opens a device frame, flow list, zoom controls, and the variant frame', async () => {
  const doc = blank('播放')
  doc.schemaVersion = 4
  const set = node('section', 0, 0, 280, 180)
  const variant = node('frame', 24, 48, 120, 80)
  const shape = node('rectangle', 8, 8, 100, 60)
  set.componentSet = true
  set.fills = []
  set.name = '矩形 组件集'
  set.children = [variant.id]
  variant.name = '默认'
  variant.component = { variants: { 状态: '默认' }, properties: {} }
  variant.children = [shape.id]
  doc.nodes = { [set.id]: set, [variant.id]: variant, [shape.id]: shape }
  doc.pages[0].children = [set.id]
  await act(async () => { root.render(<PrototypePlayer document={doc} presentation pageId={doc.pages[0].id} onClose={() => {}} />) })
  const player = document.querySelector<HTMLElement>('.prototype-player')!
  expect(player.getAttribute('data-presentation')).toBe('true')
  expect(player.getAttribute('data-presented-frame')).toBe(variant.id)
  // Hotspot hints stay off while idle and flash when clicking non-hotspot stage area (#5057).
  expect(player.getAttribute('data-hotspot-hints')).toBeNull()
  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="prototype-viewport"]')?.click()
  })
  expect(player.getAttribute('data-hotspot-hints')).toBe('true')
  expect(document.querySelector('[data-testid="prototype-device-select"]')).not.toBeNull()
  const sidebarToggle = document.querySelector<HTMLButtonElement>('[data-testid="prototype-sidebar-toggle"]')
  expect(sidebarToggle).not.toBeNull()
  await act(async () => { sidebarToggle!.click() })
  expect(document.querySelector('[data-testid="prototype-flows-sidebar"]')).not.toBeNull()
  // Fit and 100% live only in the options menu; the duplicated buttons are gone.
  expect(document.querySelector('[data-testid="prototype-zoom-fit"]')).toBeNull()
  expect(document.querySelector('[data-testid="prototype-zoom-actual"]')).toBeNull()
  expect(document.querySelector('[data-testid="prototype-scale-trigger"]')).not.toBeNull()
  expect(document.querySelector('.prototype-inline')).toBeNull()
  const view = JSON.parse(document.querySelector('[data-testid="surface-boundary"]')?.getAttribute('data-view') || '{}')
  expect(view.zoom).toBeGreaterThan(0)
  expect(view.zoom).toBeLessThanOrEqual(4)
})
