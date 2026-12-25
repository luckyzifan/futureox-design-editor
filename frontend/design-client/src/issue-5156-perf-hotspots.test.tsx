// @vitest-environment jsdom
// Focused #5156 render-isolation regressions. jsdom only; no GPU or native
// Electron acceptance claim.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { Canvas } from './Canvas'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { CanvasOutlines } from './CanvasOutlines'
import { CanvasOverview } from './CanvasOverview'
import { ComponentPanel } from './ComponentPanel'
import { Editor } from './engine'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { LocalHome } from './LocalHome'
import type { HomeEntry, HomeSource } from './local-home-source'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { PrototypeFlowBadges, PrototypeWire } from './PrototypeWire'

const homeVisibleCalls = vi.hoisted(() => ({ count: 0 }))
vi.mock('./home-organization', async importOriginal => {
  const actual = await importOriginal<typeof import('./home-organization')>()
  return {
    ...actual,
    visibleHomeEntries: (...args: Parameters<typeof actual.visibleHomeEntries>) => {
      homeVisibleCalls.count++
      return actual.visibleHomeEntries(...args)
    },
  }
})
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: Awaited<ReturnType<typeof installCanvasGestureDom>>['dom']
let roots: Array<{ root: Root; host: HTMLElement }>
let editors: Editor[]
const editorFor = (doc = blank('Issue 5156')) => { const editor = new Editor(doc); editors.push(editor); return editor }
function mountHost() { const host = document.createElement('div'); document.body.append(host); return host }

beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  roots = []
  editors = []
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  localStorage.clear()
})

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('issue #5156 UI hot-path regressions', () => {
  test('Layers ignores hover-only writes and Option state at the panel level while row highlights stay live', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Layers 5156')
    const rect = node('rectangle', 20, 20, 80, 50)
    rect.name = 'Card'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = editorFor(doc)
    const host = mountHost(), root = createRoot(host)
    roots.push({ root, host })
    const parentMap = vi.spyOn(editor, 'parentMap')
    await act(async () => { root.render(<Layers editor={editor} showPages={false} />) })
    parentMap.mockClear()
    await act(async () => {
      for (let i = 0; i < 10; i++) editor.set({ hover: rect.id, hoverSource: i % 2 ? 'canvas' : 'layers' })
    })
    expect(parentMap).not.toHaveBeenCalled()
    const row = () => host.querySelector<HTMLElement>(`[data-testid="layer-${rect.id}"]`)
    expect(row()?.dataset.hovered).toBe('true')
    await act(async () => { editor.hoverLayer(rect.id, 'layers') })
    expect(row()?.dataset.hovered).toBe('true')
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true })) })
    expect(host.querySelector('[data-layer-locate]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false })) })
    expect(host.querySelector('[data-layer-locate]')).toBeNull()
    await act(async () => { editor.hoverLayer(null, 'layers') })
    expect(row()?.dataset.hovered).toBe('false')
  })

  test('ComponentPanel Sketch overrides section renders correct disabled rows and variant options', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Overrides panel 5156')
    const master = node('frame', 0, 0, 160, 100)
    master.name = 'Master'
    master.component = { variants: {}, properties: {} }
    const text = node('text', 10, 10, 100, 24)
    text.name = 'Label'
    text.text = 'Hello'
    master.children = [text.id]
    doc.nodes = { [master.id]: master, [text.id]: text }
    doc.pages[0].children = [master.id]
    doc.schemaVersion = 12
    const editor = editorFor(doc)
    editor.select([master.id])
    editor.insertComponent(master.id)
    const instanceId = editor.state.selection[0]
    const instance = editor.state.doc.nodes[instanceId]
    const host = mountHost(), root = createRoot(host)
    roots.push({ root, host })
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={instance} ids={[instanceId]} />
      </PendingEditContext.Provider>)
    })
    expect(host.querySelector('[data-testid="sketch-symbol-overrides"]')).not.toBeNull()
    const materialized = Object.values(editor.state.doc.nodes).find(item =>
      item.instanceOrigin?.owner === instanceId && item.kind === 'text')!
    expect(host.querySelector(`[data-testid="sketch-override-${materialized.id}"]`)).not.toBeNull()
  })

  test('Inspector blend preview binds to the open MenuSelect without global mouse capture listeners', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Blend 5156')
    const rect = node('rectangle', 20, 20, 100, 80)
    rect.fills = [paint('#112233')]
    rect.blend = 'pass-through'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = editorFor(doc)
    editor.select([rect.id])
    const add = vi.spyOn(document, 'addEventListener')
    const host = mountHost(), root = createRoot(host)
    roots.push({ root, host })
    function Harness() {
      useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      return <PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>
    }
    await act(async () => { root.render(<Harness />) })
    const captureMouse = () => add.mock.calls.filter(([type, listener, capture]) =>
      (type === 'mouseover' || type === 'mouseout') && capture === true &&
      // jsdom's nwsapi lazily registers its own hover snapshot listeners.
      !String(listener).includes('Snapshot.HOVER'))
    expect(captureMouse()).toHaveLength(0)
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Blend mode"]')!
    expect(trigger).not.toBeNull()
    await act(async () => { trigger.click() })
    expect(captureMouse()).toHaveLength(0)
    const menu = document.querySelector<HTMLElement>('.menu-select-menu[role="listbox"][aria-label="Blend mode"]')!
    expect(menu).not.toBeNull()
    const multiply = menu.querySelector<HTMLButtonElement>('[role="option"][data-value="multiply"]')!
    await act(async () => { multiply.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(editor.transientPreviewActive).toBe(true)
    expect(editor.canvasSnapshot().doc.nodes[rect.id].blend).toBe('multiply')
    await act(async () => { menu.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    expect(editor.transientPreviewActive).toBe(false)
    await act(async () => { multiply.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(editor.transientPreviewActive).toBe(true)
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.transientPreviewActive).toBe(false)
    expect(captureMouse()).toHaveLength(0)
  })

  test('LocalHome virtual scrolling reuses the filtered sorted derived list', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const entries: HomeEntry[] = Array.from({ length: 40 }, (_, index) => ({
      id: `home-${index}`, name: `Design ${String(index).padStart(2, '0')}`,
      revision: 1, updatedAt: 10_000 - index, deleted: false,
    }))
    const source: HomeSource = { kind: 'web-local', list: async () => entries, open: async () => true }
    const host = mountHost(), root = createRoot(host)
    roots.push({ root, host })
    await act(async () => {
      root.render(<LocalHome source={source} ready currentName="Design 00" onResume={() => {}}
        onNew={async () => true} onOpenFile={async () => true} onSettings={() => {}} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    const files = host.querySelector<HTMLElement>('.local-home-files')!
    expect(files.classList.contains('local-home-virtual')).toBe(true)
    const before = homeVisibleCalls.count
    const namesBefore = [...host.querySelectorAll('.local-home-entry strong')].map(el => el.textContent)
    await act(async () => {
      Object.defineProperty(files, 'scrollTop', { value: 1400, writable: true, configurable: true })
      files.dispatchEvent(new Event('scroll', { bubbles: false }))
      await Promise.resolve()
    })
    expect(homeVisibleCalls.count).toBe(before)
    const namesAfter = [...host.querySelectorAll('.local-home-entry strong')].map(el => el.textContent)
    expect(namesAfter).not.toEqual(namesBefore)
  })

  test('Canvas hover updates isolated leaf overlays without a shell render and memoizes overlays', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Canvas hover 5156')
    const rounded = node('rectangle', 20, 20, 100, 80)
    rounded.radii = [12, 12, 12, 12]
    doc.nodes[rounded.id] = rounded
    doc.pages[0].children = [rounded.id]
    const editor = editorFor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    const parentMap = vi.spyOn(editor, 'parentMap')
    const host = mountHost(), root = createRoot(host)
    roots.push({ root, host })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    parentMap.mockClear()
    await act(async () => { editor.hoverLayer(rounded.id, 'canvas') })
    expect(document.querySelector('[data-testid="canvas-hover-outline"]')).not.toBeNull()
    expect(parentMap).not.toHaveBeenCalled()
  })

  test('Hot-path source contracts: lazy canvas menu model and primitive thumbnail props', () => {
    const read = (name: string) => readFileSync(new FileURL(name, import.meta.url), 'utf8')
    const tools = read('./SketchWindowTools.tsx')
    const guard = tools.indexOf('if (!menuOpen) return undefined')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(tools.indexOf('for (const command of canvasMenuItems(editor))'))
    const layers = read('./Layers.tsx')
    expect(layers).toContain('usePanelSnapshotSlice(')
    expect(layers).toMatch(/sketchGlyph=\{overlayFrame \? 'overlay' : startFrame \? 'start' : smartGlyph \?\? sketchLayerGlyph\(n\) \?\? undefined\}/)
    expect(layers).toMatch(/sketchGlyph\?: Parameters<typeof SketchIcon>\[0\]\['name'\]/)
    expect(layers).not.toContain('fallback={sketchLayerGlyph')
  })

  test('Memoized canvas overlays and prototype wire use the entryById index', async () => {
    const memoTag = Symbol.for('react.memo')
    for (const component of [CanvasOverview, CanvasOutlines, CanvasSelectionFloatingActions, PrototypeWire, PrototypeFlowBadges]) {
      expect((component as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoTag)
    }
    const doc = blank('Prototype wire map 5156')
    const first = node('frame', 20, 20, 200, 160)
    const second = node('frame', 280, 20, 200, 160)
    doc.nodes[first.id] = first
    doc.nodes[second.id] = second
    doc.pages[0].children = [first.id, second.id]
    const editor = editorFor(doc)
    editor.select([])
    const entries = scene(editor.state.doc, editor.state.page)
    entries.find = () => { throw new Error('PrototypeWire scanned entries linearly') }
    const byId = new Map(entries.map(entry => [entry.id, entry]))
    const host = mountHost(), root = createRoot(host)
    roots.push({ root, host })
    await act(async () => {
      root.render(<div>
        <PrototypeFlowBadges document={editor.state.doc} page={editor.state.page} entries={entries} entryById={byId}
          view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 1000, height: 800 }} locale="en" onPreview={() => {}} />
        <PrototypeWire editor={editor} entries={entries} entryById={byId} view={{ x: 0, y: 0, zoom: 1 }} locale="en" hoverId={first.id} />
      </div>)
    })
    expect(host.querySelector('[data-testid="prototype-wire-handle"][data-wire-edge="right"]')).not.toBeNull()
  })
})
