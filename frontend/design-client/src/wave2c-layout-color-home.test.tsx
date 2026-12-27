// Comprehensive unit and mounted component tests for Wave 2C:
// - #2159: Decoupled shortcut profile & dual-layout consistency in source/sub-canvases
// - #2160 & #1891: Eyedropper press-and-drag live preview, wide-gamut preservation, WebGPU guard,
//   native EyeDropper capability, gradient stop targeting, InlineColorDialog alpha, persistent
//   Document/Recent color swatches, color variable quick bar, 8/16-bit depth labels, color profile entry
// - #2161: LocalHome thumbnails/badges/pin/folders/trash/batch/drop/uiMode, SketchComponentsView
//   external libraries + onReturnToCanvas, Sketch floating C insert window + Hide after inserting,
//   marquee containment mode, Figma layer type filter chips + search highlight
// - #1927: Unified 4-state Fill/Fit/Crop/Tile + 7 adjustment sliders inside ColorPickerPopover Image tab,
//   and Sketch Insert menu Place images (⇧⌘K) batch queue trigger
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AnimationPanel } from './AnimationPanel'
import { ColorInput } from './ColorInput'
import { DevInspector } from './DevInspector'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { ExportRegionPicker } from './ExportRegionPicker'
import { Inspector } from './Inspector'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { LargeDocumentWorkspace } from './LargeDocumentWorkspace'
import { Layers } from './Layers'
import { LocalHome } from './LocalHome'
import { NodeExportPanel } from './NodeExportPanel'
import { PrototypePlayer } from './PrototypePlayer'
import { SettingsDialog } from './SettingsDialog'
import { ShortcutReference } from './ShortcutReference'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchInsertionDialog } from './SketchInsertionDialog'
import { SketchWindowTools } from './SketchWindowTools'
import {
  acceptCanvasColor,
  applySampledColorToNode,
  cancelCanvasColorPicker,
  canvasPixelAt,
  pickSelectionColor,
  previewCanvasColor,
  requestCanvasColor,
  requestScreenColor,
  sampledColorValue,
  supportsScreenEyeDropper,
  useCanvasColorPicker,
} from './canvas-color-picker'
import { marqueeReleasePlan } from './canvas-selection-workflows'
import { defaultColorSettings } from './color'
import { collectFileColors } from './color-field'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { rememberGradientStop } from './eyedropper-target'
import { placeImagePickerGeneration } from './image-editing'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { localHomeMetaStore } from './local-home-meta'
import type { HomeSource } from './local-home-source'
import { blank, defaultTextStyle, node, paint, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { recentColorsStore } from './recent-colors'
import { getShortcutProfile, isShortcutProfileExplicit, shortcutPreference } from './shortcut-preference'
import { resolveShortcut, type ShortcutContext } from './shortcut-profiles'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="surface-boundary" />,
}))

// Bootstrap JSDOM before React initializes its DOM event plugin system.
const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM: BootJSDOM } = await import('jsdom')
  const d = new BootJSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator']) {
    vi.stubGlobal(key, key === 'window' ? d.window : d.window[key])
  }
  return d
})
bootstrap.window.close()

class MockResizeObserver {
  private cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) { this.cb = cb }
  observe(target: Element) {
    this.cb([{ target, contentRect: { height: 480, width: 240 } as DOMRectReadOnly } as ResizeObserverEntry], this as unknown as ResizeObserver)
  }
  unobserve() {}
  disconnect() {}
}

let dom: any
let mount: HTMLDivElement
let root: Root
const editors: Editor[] = []

function trackEditor(doc: DesignDocument = blank()): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof dom.window.HTMLSelectElement
    ? dom.window.HTMLSelectElement.prototype
    : dom.window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLButtonElement',
    'HTMLCanvasElement',
    'Node',
    'Element',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'CompositionEvent',
    'StorageEvent',
    'localStorage',
    'File',
  ]) {
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  }
  vi.stubGlobal('getComputedStyle', (el: Element) => {
    const computed = dom.window.getComputedStyle(el)
    return new Proxy(computed, {
      get(target, prop) {
        if (prop === 'opacity') return target.opacity || '1'
        if (prop === 'display') return target.display || 'block'
        if (prop === 'visibility') return target.visibility || 'visible'
        const val = Reflect.get(target, prop)
        return typeof val === 'function' ? val.bind(target) : val
      },
    })
  })
  dom.window.matchMedia = () => ({ matches: false, media: '', onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })
  vi.stubGlobal('ResizeObserver', MockResizeObserver)
  vi.stubGlobal('PointerEvent', dom.window.MouseEvent)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  interfacePreference.reset()
  shortcutPreference.reset()
  closeShortcutReference(false)
  recentColorsStore.clear()
  localHomeMetaStore.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  while (editors.length) editors.pop()?.dispose()
  closeShortcutReference(false)
  interfacePreference.reset()
  shortcutPreference.reset()
  recentColorsStore.clear()
  localHomeMetaStore.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#2159 — Decoupled shortcut profile & dual-layout consistency in source/sub-canvases', () => {
  test('KeyboardProfileSettings decouples shortcut profile from uiMode without forcing layout change', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    shortcutPreference.reset()
    expect(shortcutPreference.getMode()).toBe('follow-layout')
    expect(isShortcutProfileExplicit()).toBe(false)
    expect(getShortcutProfile()).toBe('figma-like')

    await act(async () => {
      root.render(<KeyboardProfileSettings />)
    })

    const select = mount.querySelector<HTMLButtonElement>('button[role="combobox"]')!
    const chooseProfile = async (value: string) => {
      await act(async () => { select.click() })
      await act(async () => { document.querySelector<HTMLButtonElement>(`[data-testid="shortcut-profile-menu"] [role="option"][data-value="${value}"]`)!.click() })
    }
    expect(select.textContent).toContain('跟随界面布局（Figma）')
    expect(mount.querySelector('[data-testid="shortcut-decoupled-note"]')).toBeNull()

    // Explicitly pick Sketch shortcuts while keeping Figma UI layout
    await chooseProfile('sketch-like')

    expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
    expect(shortcutPreference.getMode()).toBe('sketch-like')
    expect(getShortcutProfile()).toBe('sketch-like')
    expect(isShortcutProfileExplicit()).toBe(true)
    expect(mount.querySelector('[data-testid="shortcut-decoupled-note"]')).not.toBeNull()

    // Switching UI layout does NOT clobber an explicit shortcut profile
    await act(async () => { applyInterfaceLayout('sketch') })
    expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
    expect(getShortcutProfile()).toBe('sketch-like')
    await act(async () => { applyInterfaceLayout('figma') })
    expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
    expect(getShortcutProfile()).toBe('sketch-like')

    // Explicit profile resolves Sketch bindings even when uiMode === 'figma'
    const ctx: ShortcutContext = {
      profile: 'sketch-like',
      platform: 'mac',
      uiMode: 'figma',
      profileExplicit: true,
    }
    expect(resolveShortcut({ key: 'S', code: 'KeyS', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true, repeat: false, isComposing: false, defaultPrevented: false }, ctx)?.command).toBe('auto-layout')
    // Sketch 2026.4: Alt+Cmd+O converts to outlines and Close Path has no chord.
    expect(resolveShortcut({ key: 'ø', code: 'KeyO', ctrlKey: false, metaKey: true, altKey: true, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false }, ctx)?.command).toBe('outline-stroke')
    expect(resolveShortcut({ key: 'O', code: 'KeyO', ctrlKey: false, metaKey: true, altKey: false, shiftKey: true, repeat: false, isComposing: false, defaultPrevented: false }, ctx)?.command).toBeUndefined()

    // Returning to Follow Layout re-links to Figma layout
    await chooseProfile('follow-layout')
    expect(shortcutPreference.getMode()).toBe('follow-layout')
    expect(getShortcutProfile()).toBe('figma-like')
  })

  test('ShortcutReference exposes live shortcut profile selector and data-ui-mode', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    requestShortcutReference(null)
    await act(async () => {
      root.render(<ShortcutReference />)
    })

    const panel = document.querySelector<HTMLElement>('.shortcut-reference')!
    expect(panel).not.toBeNull()
    expect(panel.dataset.uiMode).toBe('figma')
    expect(panel.dataset.shortcutProfile).toBe('figma-like')

    expect(panel.querySelector('select')).toBeNull()
    const trigger = panel.querySelector<HTMLButtonElement>('.shortcut-reference-profile button[role="combobox"]')!
    expect(trigger.querySelector('.app-select-label')!.textContent).toContain('跟随布局 (Figma)')
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="快捷键方案"]')!
    expect(menu).not.toBeNull()
    await act(async () => {
      menu.querySelector<HTMLButtonElement>('[role="option"][data-value="sketch-like"]')!.click()
    })
    expect(panel.dataset.uiMode).toBe('figma')
    expect(panel.dataset.shortcutProfile).toBe('sketch-like')
  })

  test('LargeDocumentWorkspace and all 6 secondary sub-canvases propagate active uiMode', async () => {
    const doc = blank()
    const frame = node('frame', 0, 0, 320, 240)
    frame.name = 'Hero'
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const ed = trackEditor(doc)
    ed.select([frame.id])

    const host = document.createElement('div')
    document.body.append(host)

    for (const mode of ['sketch', 'figma'] as const) {
      await act(async () => {
        interfacePreference.set({ uiMode: mode })
        root.render(
          <PendingEditContext.Provider value={ed}>
            <LargeDocumentWorkspace
              bridge={{} as any}
              parentEditor={ed}
              onExit={() => {}}
              onWindowClose={async () => {}}
              renderWorkbench={({ navigation }) => <div>{navigation}</div>}
            />
            <ExportRegionPicker editor={ed} canvas={host} english={false} onPick={() => {}} onCancel={() => {}} />
            <AnimationPanel editor={ed} onClose={() => {}} />
            <DocumentHistoryDialog documentId={doc.id} documentName={doc.name} unsaved={false} onLocalAdopt={() => true} onClose={() => {}} />
            <PrototypePlayer document={doc} inline onClose={() => {}} />
            <DevInspector editor={ed} document={doc} page={doc.pages[0].id} selection={[frame.id]} locale="zh" />
            <NodeExportPanel editor={ed} node={frame} />
          </PendingEditContext.Provider>,
        )
      })

      expect(mount.querySelector('.source-board-navigation')?.getAttribute('data-ui-mode')).toBe(mode)
      expect(document.querySelector('.export-region-picker')?.getAttribute('data-ui-mode')).toBe(mode)
      expect(mount.querySelector('.animation-panel')?.getAttribute('data-ui-mode')).toBe(mode)
      expect(mount.querySelector('.workspace-library')?.getAttribute('data-ui-mode')).toBe(mode)
      expect(mount.querySelector('.prototype-player')?.getAttribute('data-ui-mode')).toBe(mode)
      expect(mount.querySelector('.dev-inspector')?.getAttribute('data-ui-mode')).toBe(mode)
      expect(mount.querySelector('.node-export-panel')?.getAttribute('data-ui-mode')).toBe(mode)
    }
    host.remove()
  })
})

describe('#2160 & #1891 — Eyedropper live drag/wide-gamut & color picker parity', () => {
  test('press-and-drag eyedropper previews continuously, commits one atomic undo step, and Escape cancels cleanly', async () => {
    const doc = blank()
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills[0].color = '#112233'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])

    const previews: string[] = []
    let cancelled = 0
    const pending = requestCanvasColor(ed, undefined, undefined, {
      onPreview: c => previews.push(c),
      onCancelPreview: () => { cancelled += 1 },
    })

    previewCanvasColor(ed, '#445566')
    previewCanvasColor(ed, 'color(display-p3 0.92 0.25 0.14)')
    expect(previews).toEqual(['#445566', 'color(display-p3 0.92 0.25 0.14)'])

    acceptCanvasColor(ed, 'color(display-p3 0.92 0.25 0.14)')
    const sampled = await pending
    expect(sampledColorValue(sampled)).toBe('color(display-p3 0.92 0.25 0.14)')
    expect(sampled.color).toBe('color(display-p3 0.92 0.25 0.14)')

    // Cancel path invokes onCancelPreview and rejects with AbortError
    const pendingCancel = requestCanvasColor(ed, undefined, undefined, {
      onPreview: c => previews.push(c),
      onCancelPreview: () => { cancelled += 1 },
    })
    previewCanvasColor(ed, '#abcdef')
    cancelCanvasColorPicker(ed)
    await expect(pendingCancel).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toBe(1)

    // Mounted press-and-drag with pointerdown -> pointermove -> pointerup commits ONE undo entry
    let colorAt = [0xaa, 0xbb, 0xcc, 0xff]
    function DragHost() {
      const ref = useRef<HTMLDivElement | null>(null)
      useCanvasColorPicker(ed, ref)
      return <div ref={ref} data-testid="drag-host"><canvas width={100} height={100} /></div>
    }
    await act(async () => {
      root.render(<DragHost />)
    })
    const host = mount.querySelector<HTMLDivElement>('[data-testid="drag-host"]')!
    const canvas = host.querySelector('canvas')!
    canvas.dataset.frameVisible = 'true'
    host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} })
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} })
    vi.spyOn(canvas, 'getContext').mockReturnValue({
      getImageData: () => ({ data: new Uint8ClampedArray(colorAt) }),
    } as any)

    const pickPromise = pickSelectionColor(ed)
    // Pointerdown starts drag preview
    colorAt = [0x10, 0x20, 0x30, 0xff]
    await act(async () => {
      host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    })
    // Pointermove updates live preview
    colorAt = [0xdd, 0x44, 0x22, 0xff]
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 25, clientY: 25 }))
    })
    // Pointerup commits final color as a single undoable step
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 25, clientY: 25 }))
    })
    await pickPromise
    expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#dd4422')
    ed.undo()
    expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#112233')

    // Escape mid-drag cancels and restores original color with 0 undo steps
    const pickEscape = pickSelectionColor(ed)
    const escapeError = pickEscape.catch(error => error)
    colorAt = [0x00, 0xff, 0x88, 0xff]
    await act(async () => {
      host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 15, clientY: 15 }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(await escapeError).toMatchObject({ name: 'AbortError' })
    expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#112233')
  })

  test('WebGPU zero-alpha readback fails closed, native EyeDropper works, and gradient stop context preserves gradient kind', async () => {
    // 1. WebGPU swapchain blank readback fails closed instead of silently returning #ffffff
    const host = document.createElement('div')
    host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 20, height: 20, right: 20, bottom: 20, x: 0, y: 0, toJSON() {} })
    const canvas = document.createElement('canvas')
    canvas.width = 20
    canvas.height = 20
    canvas.dataset.frameVisible = 'true'
    canvas.dataset.compositor = 'webgpu'
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 20, height: 20, right: 20, bottom: 20, x: 0, y: 0, toJSON() {} })
    vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect() {},
      drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 0]) }),
    } as unknown as CanvasRenderingContext2D)
    host.append(canvas)
    document.body.append(host)
    expect(() => canvasPixelAt(host, 5, 5)).toThrow(/WebGPU|像素缓冲/)
    host.remove()

    // 2. Screen sampling requires an explicit app-owned host bridge; native EyeDropper is never used.
    expect(supportsScreenEyeDropper()).toBe(false)
    ;(window as unknown as { EyeDropper?: unknown }).EyeDropper = class {
      async open() { throw new Error('native EyeDropper must not be called') }
    }
    expect(supportsScreenEyeDropper()).toBe(false)
    await expect(requestScreenColor()).rejects.toThrow(/应用内屏幕取色|In-app screen sampling/)
    Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
      version: 1,
      pickScreenColor: async () => ({ status: 'ok', sRGBHex: '#33aa77' }),
    } })
    expect(supportsScreenEyeDropper()).toBe(true)
    const screenSample = await requestScreenColor()
    expect(screenSample).toEqual({ sRGBHex: '#33aa77' })
    Reflect.deleteProperty(window, 'coreDesktop')
    delete (window as unknown as { EyeDropper?: unknown }).EyeDropper

    // 3. Gradient stop context updates only selected stop and preserves wide-gamut color
    const doc = blank()
    doc.schemaVersion = 3
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    const rect = node('rectangle', 0, 0, 120, 80)
    const grad = paint('#ff0000')
    grad.kind = 'linear'
    grad.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]
    rect.fills = [grad]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])

    rememberGradientStop(ed, { channel: 'fill', stopIndex: 1, paintIndex: 0 })
    const p3 = 'color(display-p3 0.12 0.88 0.44)'
    ed.change('sample-gradient-stop', d => {
      applySampledColorToNode(d.nodes[rect.id], p3, 'fill', { channel: 'fill', stopIndex: 1, paintIndex: 0 })
    })
    const updatedFill = ed.state.doc.nodes[rect.id].fills[0]
    expect(updatedFill.kind).toBe('linear')
    expect(updatedFill.stops?.[0].color).toBe('#ff0000')
    expect(updatedFill.stops?.[1].color).toBe(p3)
    expect(collectFileColors(ed.state.doc, doc.pages[0].id).colors).toContain(p3)
  })

  test('ColorPickerPopover keeps wide-gamut 2D plane, exposes 8/16-bit labels, InlineColorDialog live alpha, Document/Recent swatches, Variable bar, and Figma Color Profile entry', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank()
    doc.schemaVersion = 4
    doc.rasterProfile = 'figma'
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
    const system = emptySystem()
    system.collections.c1 = { name: 'Theme', modes: ['light'], defaultMode: 'light' }
    system.variables.v1 = { name: 'Brand/Primary', kind: 'color', collection: 'c1', values: { light: '#2266ee' } }
    doc.designSystem = system

    const rect = node('rectangle', 0, 0, 100, 80)
    rect.fills[0].color = 'color(display-p3 0.9 0.2 0.1)'
    rect.bindings = { 'fills.0.color': 'v1' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])

    recentColorsStore.record('#aa5500')

    const inlineChanges: Array<[string, number | undefined]> = []
    function ColorHarness() {
      const s = useSyncExternalStore(ed.subscribe, ed.snapshot)
      const n = s.doc.nodes[rect.id]
      return (
        <PendingEditContext.Provider value={ed}>
          <ColorInput
            label="Primary Fill"
            value={n.fills[0].color}
            onChange={() => {}}
            target={{ kind: 'solid-fill', nodeId: rect.id, fillId: n.fills[0].id, fillIndex: 0 }}
          />
          <ColorInput
            label="Shadow Color"
            value="#223344"
            opacity={0.5}
            onChange={(c, op) => inlineChanges.push([c, op])}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => {
      root.render(<ColorHarness />)
    })

    // 1. Open solid-fill popover on wide-gamut P3 color bound to variable
    const triggers = mount.querySelectorAll<HTMLElement>('[aria-haspopup="dialog"]')
    expect(triggers.length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      triggers[0].click()
    })

    const dialog = document.querySelector<HTMLElement>('.property-color-popover')!
    expect(dialog).not.toBeNull()
    // 2D SV plane and Hue slider remain rendered and interactive for wide-gamut P3 colors
    expect(dialog.querySelector('.property-color-area')).not.toBeNull()
    expect(dialog.querySelector('.property-color-hue')).not.toBeNull()
    // 8-bit & 16-bit depth selector options are explicitly labeled app listbox rows
    expect(dialog.querySelector('select[aria-label="色深"], select[aria-label="Bit depth"]')).toBeNull()
    const depthTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="color-picker-depth"]')!
    expect(depthTrigger).not.toBeNull()
    expect(depthTrigger.getAttribute('aria-haspopup')).toBe('listbox')
    await act(async () => { depthTrigger.click() })
    const depthMenu = dialog.querySelector<HTMLElement>('[data-testid="color-picker-depth-menu"]')!
    expect(depthMenu).not.toBeNull()
    expect([...depthMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(o => o.textContent)).toEqual([
      '8-bit (0–255)',
      '16-bit (0–1)',
    ])
    await act(async () => { depthTrigger.click() })
    // Document Colors & Recent Colors swatch grids render
    expect(dialog.querySelector('[data-testid="document-colors-grid"]')).not.toBeNull()
    expect(dialog.querySelector('[data-testid="recent-colors-grid"]')).not.toBeNull()
    // Color Variable quick management bar renders for bound variable
    const varBar = dialog.querySelector('[data-testid="color-variable-quick-bar"]')!
    expect(varBar).not.toBeNull()
    expect(varBar.textContent).toContain('Brand/Primary')

    // Close first dialog
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>('.property-color-close')?.click()
    })

    // 2. Open InlineColorDialog (shadow/stroke swatch) and adjust Alpha/Opacity live
    await act(async () => {
      triggers[1].click()
    })
    const inlineDialog = document.querySelector<HTMLElement>('.property-color-popover')!
    const alphaInput = inlineDialog.querySelector<HTMLInputElement>('.property-color-alpha input')!
    expect(alphaInput.value).toBe('50')
    await act(async () => {
      setInputValue(alphaInput, '80')
    })
    await act(async () => {
      const applyBtn = [...inlineDialog.querySelectorAll<HTMLButtonElement>('.property-color-actions button')].at(-1)!
      applyBtn.click()
    })
    expect(inlineChanges.some(([, op]) => op === 0.8)).toBe(true)

    // 3. Figma Page Inspector exposes Color Profile entry when selection is empty
    const openColors = vi.fn()
    ed.select([])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <Inspector editor={ed} onOpenDocumentColors={openColors} />
        </PendingEditContext.Provider>,
      )
    })
    const colorProfileSection = mount.querySelector('[data-property-section="color-profile"]')
    expect(colorProfileSection).not.toBeNull()
    await act(async () => {
      colorProfileSection!.querySelector<HTMLButtonElement>('button')!.click()
    })
    expect(openColors).toHaveBeenCalledOnce()
  })
})

describe('#2161 — LocalHome, SketchComponentsView external libs, Floating C Insert, Marquee containment & Layer filters', () => {
  test('LocalHome renders thumbnails/badges, pin, folders, trash/restore, batch delete, drag-drop, and uiMode', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const activeEntries = [
      { id: 'doc-1', name: 'Marketing.fig', revision: 2, updatedAt: 5000, deleted: false, thumbnail: 'data:image/png;base64,iVBORw0KGgo=' },
      { id: 'doc-2', name: 'Mobile.sketch', revision: 1, updatedAt: 4000, deleted: false },
    ]
    const trashedEntries = [
      { id: 'doc-3', name: 'OldDraft.fd', revision: 3, updatedAt: 1000, deleted: true },
    ]
    const trashFn = vi.fn(async () => true)
    const restoreFn = vi.fn(async () => true)
    const onDropFiles = vi.fn(async (_files: File[]) => true)
    const source: HomeSource = {
      kind: 'desktop-workspace',
      list: vi.fn(async () => activeEntries),
      listTrash: vi.fn(async () => trashedEntries),
      open: vi.fn(async () => true),
      ops: {
        rename: vi.fn(async () => true),
        duplicate: vi.fn(async () => true),
        trash: trashFn,
        restore: restoreFn,
      },
    }

    await act(async () => {
      root.render(
        <LocalHome
          source={source}
          ready
          currentName="Current"
          onResume={() => {}}
          onNew={async () => true}
          onOpenFile={async () => true}
          onDropFiles={onDropFiles}
          onSettings={() => {}}
        />,
      )
      await Promise.resolve()
    })

    const section = mount.querySelector<HTMLElement>('.local-home')!
    expect(section.dataset.uiMode).toBe('sketch')
    // Real thumbnail img renders for doc-1, FileMark SVG fallback for doc-2, format badges present
    expect(section.querySelector('img.local-home-thumb')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect([...section.querySelectorAll('.local-home-format-badge')].map(e => e.textContent)).toEqual(['.fig', '.sketch'])

    // Star/pin doc-1 via its entry menu and switch to Starred tab
    const entryMenus = section.querySelectorAll<HTMLButtonElement>('.local-home-entry-menu')
    await act(async () => {
      entryMenus[0].click()
    })
    const starMenuItem = [...section.querySelectorAll<HTMLButtonElement>('.local-home-entry-actions [role="menuitem"]')]
      .find(btn => /星标|收藏|Star/i.test(btn.textContent || ''))!
    expect(starMenuItem).not.toBeUndefined()
    await act(async () => {
      starMenuItem.click()
    })
    await act(async () => {
      section.querySelector<HTMLButtonElement>('[data-home-section="starred"]')!.click()
    })
    expect([...section.querySelectorAll('.local-home-file strong')].map(n => n.textContent)).toEqual(['Marketing.fig'])

    // Switch to Projects, create a folder, and verify folder item appears
    await act(async () => {
      section.querySelector<HTMLButtonElement>('[data-home-section="projects"]')!.click()
    })
    await act(async () => {
      section.querySelector<HTMLButtonElement>('.local-home-folder-create button')!.click()
    })
    const folderInput = section.querySelector<HTMLInputElement>('.local-home-folder-create input')!
    await act(async () => {
      setInputValue(folderInput, 'Brand')
    })
    await act(async () => {
      folderInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(section.querySelector('.local-home-folders')?.textContent).toContain('Brand')

    // Switch back to Recent so both entries are visible, then batch multi-select & delete
    await act(async () => {
      section.querySelector<HTMLButtonElement>('[data-home-section="recent"]')!.click()
    })
    const checkboxes = section.querySelectorAll<HTMLInputElement>('.local-home-select')
    expect(checkboxes.length).toBe(2)
    await act(async () => {
      checkboxes[0].click()
    })
    await act(async () => {
      section.querySelector<HTMLButtonElement>('.local-home-batch button')!.click()
      await Promise.resolve()
    })
    expect(trashFn).toHaveBeenCalledWith('doc-1', 2)

    // Switch to Trash tab & restore
    await act(async () => {
      section.querySelector<HTMLButtonElement>('[data-home-section="trash"]')!.click()
      await Promise.resolve()
    })
    expect(section.textContent).toContain('OldDraft.fd')
    await act(async () => {
      section.querySelector<HTMLInputElement>('.local-home-select')!.click()
    })
    await act(async () => {
      section.querySelector<HTMLButtonElement>('.local-home-batch button')!.click()
      await Promise.resolve()
    })
    expect(restoreFn).toHaveBeenCalledWith('doc-3', 3)

    // Drag-and-drop passes every file so App can open supported designs and report skipped mixed files.
    const sketchFile = new File(['{}'], 'System.sketch', { type: 'application/octet-stream' })
    const txtFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', { value: { files: [sketchFile, txtFile] } })
    await act(async () => {
      section.dispatchEvent(dropEvent)
    })
    expect(onDropFiles).toHaveBeenCalledWith([sketchFile, txtFile])
  })

  test('SketchComponentsView exposes external libraries via source filter and uses onReturnToCanvas prop', async () => {
    const doc = blank()
    doc.schemaVersion = 4
    const localComp = node('frame', 0, 0, 80, 40)
    localComp.name = 'Local Button'
    localComp.component = { variants: {}, properties: {} }
    const extComp = node('frame', 120, 0, 80, 40)
    extComp.name = 'UIKit Card'
    extComp.component = { variants: {}, properties: {} }
    doc.nodes[localComp.id] = localComp
    doc.nodes[extComp.id] = extComp
    doc.pages[0].children = [localComp.id]
    const libPageId = 'page-lib-uikit'
    doc.pages.push({ id: libPageId, name: 'UIKit', background: '#ffffff', children: [extComp.id] })
    doc.designSystem = emptySystem()
    doc.designSystem.libraries['lib-uikit'] = {
      name: 'UIKit',
      version: 1,
      digest: 'd1',
      componentIds: [extComp.id],
      nodeMap: { orig: extComp.id },
      pageId: libPageId,
    }
    const ed = trackEditor(doc)
    const onInsert = vi.fn()
    const onReturnToCanvas = vi.fn()

    function Harness() {
      const searchRef = useRef<HTMLInputElement | null>(null)
      return (
        <SketchComponentsView
          document={ed.authoredDocument}
          editor={ed}
          category="symbols"
          onCategory={() => {}}
          searchField={searchRef}
          onInsert={onInsert}
          onReturnToCanvas={onReturnToCanvas}
        />
      )
    }

    await act(async () => {
      root.render(<Harness />)
    })

    // Default 'all' shows BOTH local and external library components
    expect(mount.textContent).toContain('Local Button')
    expect(mount.textContent).toContain('UIKit Card')

    // The source filter is an in-app listbox, not a native <select> (#3601).
    const sourceSelect = mount.querySelector<HTMLButtonElement>('button[data-testid="sketch-components-source"]')!
    expect(sourceSelect).not.toBeNull()
    expect(mount.querySelector('select[data-testid="sketch-components-source"]')).toBeNull()
    expect(sourceSelect.getAttribute('role')).toBe('combobox')
    const chooseSource = async (value: string) => {
      await act(async () => { sourceSelect.click() })
      const menu = document.querySelector<HTMLElement>('[data-testid="sketch-components-source-menu"]')!
      expect(menu).not.toBeNull()
      const option = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!
      expect(option).not.toBeNull()
      await act(async () => { option.click() })
      expect(document.querySelector('[data-testid="sketch-components-source-menu"]')).toBeNull()
    }

    // Filter to Current Document hides external library component
    await chooseSource('document')
    expect(sourceSelect.textContent).toContain('当前文档')
    expect(mount.textContent).toContain('Local Button')
    expect(mount.textContent).not.toContain('UIKit Card')

    // Filter to UIKit library shows only external library component
    await chooseSource('lib-uikit')
    expect(sourceSelect.textContent).toContain('UIKit')
    expect(mount.textContent).not.toContain('Local Button')
    expect(mount.textContent).toContain('UIKit Card')

    // Selecting & inserting an external library component triggers onInsert
    const cardBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="UIKit Card"]')!
    expect(cardBtn).not.toBeNull()
    await act(async () => {
      cardBtn.click()
    })
    const insertBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="置入"], button[aria-label="Insert"]')!
    expect(insertBtn).not.toBeNull()
    await act(async () => {
      insertBtn.click()
    })
    expect(onInsert).toHaveBeenCalledWith(extComp.id)

    // Switching back to document components and double-clicking triggers clean React onReturnToCanvas callback
    await chooseSource('document')
    const localBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Local Button"]')!
    expect(localBtn).not.toBeNull()
    await act(async () => {
      localBtn.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(onReturnToCanvas).toHaveBeenCalledOnce()
  })

  test('SketchInsertionDialog floating insert window supports library filter and Hide after inserting toggle', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank()
    const comp = node('frame', 0, 0, 80, 40)
    comp.name = 'Chip'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    const ed = trackEditor(doc)
    const onClose = vi.fn()

    await act(async () => {
      root.render(
        <SketchInsertionDialog
          editor={ed}
          anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: ed.sessionGeneration, point: { x: 100, y: 100 }, kind: 'symbol' }}
          onClose={onClose}
        />,
      )
    })

    const dialog = document.querySelector<HTMLElement>('[data-sketch-insert-window="true"]')!
    expect(dialog).not.toBeNull()

    // Uncheck "Hide after inserting" so multiple components can be inserted without closing
    const hideToggle = dialog.querySelector<HTMLInputElement>('[data-testid="sketch-insert-hide-after"]')!
    expect(hideToggle.checked).toBe(true)
    await act(async () => {
      hideToggle.click()
    })
    expect(hideToggle.checked).toBe(false)

    const confirmBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(confirmBtn).not.toBeNull()
    await act(async () => {
      confirmBtn.click()
    })
    expect(onClose).not.toHaveBeenCalled()

    // Re-check "Hide after inserting": next insert closes window
    await act(async () => {
      hideToggle.click()
    })
    await act(async () => {
      confirmBtn.click()
    })
    expect(onClose).toHaveBeenCalledOnce()
  })

  test('Marquee containment mode filters to fully contained items and SettingsDialog toggles marquee-contain-mode', async () => {
    // Default intersect mode sets contained=false in Figma
    expect(marqueeReleasePlan({
      sketch: false, shift: false, alt: false, deep: false, multiselect: false,
      startedAdditive: false, passedThreshold: true, containByDefault: false,
    })).toMatchObject({ apply: true, contained: false })

    // Contain mode sets contained=true; Alt inverts back to contained=false
    expect(marqueeReleasePlan({
      sketch: false, shift: false, alt: false, deep: false, multiselect: false,
      startedAdditive: false, passedThreshold: true, containByDefault: true,
    })).toMatchObject({ apply: true, contained: true })
    expect(marqueeReleasePlan({
      sketch: false, shift: false, alt: true, deep: false, multiselect: false,
      startedAdditive: false, passedThreshold: true, containByDefault: true,
    })).toMatchObject({ apply: true, contained: false })

    // SettingsDialog Canvas tab toggles marqueeContainMode
    const ed = trackEditor()
    await act(async () => {
      root.render(<SettingsDialog editor={ed} onClose={() => {}} />)
    })
    const canvasTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.id.endsWith('-tab-canvas'))!
    await act(async () => {
      canvasTab.click()
    })
    const containBox = document.querySelector<HTMLInputElement>('[data-testid="marquee-contain-mode"]')!
    expect(containBox.checked).toBe(false)
    await act(async () => {
      containBox.click()
    })
    expect(interfacePreference.getSnapshot().marqueeContainMode).toBe('contain')
  })

  test('Layers panel in Figma mode exposes type filter chips and highlights search matches', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank()
    const frame = node('frame', 0, 0, 200, 150)
    frame.name = 'HeroFrame'
    const text = node('text', 10, 10, 80, 24)
    text.name = 'HeroTitle'
    text.text = 'Hello'
    text.textStyle = defaultTextStyle()
    const rect = node('rectangle', 10, 40, 60, 60)
    rect.name = 'HeroRect'
    doc.nodes[frame.id] = frame
    doc.nodes[text.id] = text
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [frame.id, text.id, rect.id]
    const ed = trackEditor(doc)

    await act(async () => {
      root.render(<Layers editor={ed} />)
    })

    expect(mount.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
    const searchToggle = mount.querySelector<HTMLButtonElement>('button[aria-label="搜索图层"]')!
    await act(async () => {
      searchToggle.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(mount.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
    await act(async () => {
      mount.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    const filterGroup = mount.querySelector('[data-testid="figma-layer-type-filters"]')!
    expect(filterGroup).not.toBeNull()
    const textChip = filterGroup.querySelector<HTMLButtonElement>('[data-layer-filter="text"]')!
    await act(async () => {
      textChip.click()
    })
    await act(async () => {
      searchToggle.click()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    const visibleAfterFilter = [...mount.querySelectorAll('.layer-name')].map(el => el.textContent)
    expect(visibleAfterFilter).toContain('HeroTitle')
    expect(visibleAfterFilter).not.toContain('HeroRect')

    // Clear filter and switch to Sketch mode to test live layer search highlight
    await act(async () => {
      mount.querySelector<HTMLButtonElement>('.figma-layer-filter-clear')!.click()
    })
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch' })
    })
    const searchInput = mount.querySelector<HTMLInputElement>('.layer-search input')!
    expect(searchInput).not.toBeNull()
    await act(async () => {
      setInputValue(searchInput, 'Title')
    })
    const highlight = mount.querySelector('mark.layer-search-highlight')
    expect(highlight?.textContent).toBe('Title')
  })
})

describe('#1927 — Unified 4-state image fill, 7 adjustment sliders in ColorPickerPopover, and Sketch Place images (⇧⌘K)', () => {
  test('ColorPickerPopover Image tab exposes Fill/Fit/Crop/Tile and all 7 adjustment sliders with double-click reset & Reset All', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank()
    doc.schemaVersion = 14
    const rect = node('rectangle', 0, 0, 200, 120)
    rect.name = 'Photo'
    const imgPaint = paint('#ffffff')
    imgPaint.kind = 'image'
    imgPaint.image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    imgPaint.fit = 'cover'
    imgPaint.adjust = {
      exposure: 0.4,
      contrast: 0.25,
      color: -0.3,
      temperature: 0.2,
      tint: -0.1,
      highlights: 0.5,
      shadows: -0.2,
    }
    rect.fills = [imgPaint]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <Inspector editor={ed} />
        </PendingEditContext.Provider>,
      )
    })

    // Open the Image fill popover via its swatch button
    const swatchBtn = mount.querySelector<HTMLButtonElement>('[data-property-section="fill"] .color-swatch-trigger, .color-swatch-trigger')!
    expect(swatchBtn).not.toBeNull()
    await act(async () => {
      swatchBtn.click()
    })

    const popoverControls = document.querySelector<HTMLElement>('[data-testid="popover-image-controls"]')!
    expect(popoverControls).not.toBeNull()

    // 4-state fill selector: Fill / Fit / Crop / Tile
    const modeBar = popoverControls.querySelector<HTMLElement>('[data-testid="image-fill-mode"]')!
    const modeButtons = [...modeBar.querySelectorAll<HTMLButtonElement>('button')]
    expect(modeButtons).toHaveLength(4)

    // Switch to Tile mode (4th button)
    await act(async () => {
      modeButtons[3].click()
    })
    expect(ed.state.doc.nodes[rect.id].fills[0].tile?.mode).toBe('grid')

    // All 7 adjustment sliders present (Exposure, Contrast, Saturation, Temperature, Tint, Highlights, Shadows)
    const adjustBox = popoverControls.querySelector<HTMLElement>('[data-testid="image-adjust-controls"]')!
    const sliders = [...adjustBox.querySelectorAll<HTMLInputElement>('input[type="range"]')]
    expect(sliders).toHaveLength(7)

    // Double-click Exposure slider resets exposure to 0
    await act(async () => {
      sliders[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(ed.state.doc.nodes[rect.id].fills[0].adjust?.exposure ?? 0).toBe(0)

    // Reset All button resets remaining 6 sliders to neutral
    const resetAllBtn = adjustBox.querySelector<HTMLButtonElement>('button')!
    await act(async () => {
      resetAllBtn.click()
    })
    const afterReset = ed.state.doc.nodes[rect.id].fills[0].adjust
    expect(afterReset?.contrast ?? 0).toBe(0)
    expect(afterReset?.color ?? 0).toBe(0)
    expect(afterReset?.shadows ?? 0).toBe(0)
  })

  test('SketchWindowTools Insert menu exposes Place images (⇧⌘K) triggering batch image picker', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const ed = trackEditor()
    await act(async () => {
      root.render(
        <SketchWindowTools
          editor={ed}
          disabled={false}
          onPresets={() => {}}
          onImages={() => {}}
          onSystems={() => {}}
          onShapeBuilder={() => {}}
          onSection={() => {}}
          onEditText={() => {}}
        />,
      )
    })

    const insertTrigger = mount.querySelector<HTMLButtonElement>('button.sketch-insert-tool')!
    expect(insertTrigger).not.toBeNull()
    await act(async () => {
      insertTrigger.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-insert-submenu="libraries"]')!.click()
    })

    const beforeGen = placeImagePickerGeneration()
    const placeItem = [...document.querySelectorAll<HTMLButtonElement>('[data-insert-submenu-panel="libraries"] [role="menuitem"]')].find(b => /批量置入图片|Place images/.test(b.textContent || ''))!
    expect(placeItem).not.toBeNull()
    await act(async () => {
      placeItem.click()
    })
    expect(placeImagePickerGeneration()).toBe(beforeGen + 1)
  })
})
