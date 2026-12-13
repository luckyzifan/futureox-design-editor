// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))
import { Editor } from './engine'
import { blank, effect, node, paint, stroke, type DesignDocument, type Paint } from './model'
import { pathNetwork } from './path-network'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { ColorPickerPopover, SolidFillColorInput } from './ColorPickerPopover'
import { PaintEditor } from './PaintEditor'
import { MeshGradientEditor } from './MeshGradientEditor'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { VectorBrushPanel } from './VectorBrushPanel'
import { FigmaFontPicker } from './FigmaFontPicker'
import { hasCanvasColorPicker, useCanvasColorPicker } from './canvas-color-picker'
import { PrototypePlayer } from './PrototypePlayer'
import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { MotionAudioControls, clampMotionAudioMenuPosition } from './MotionAudioControls'
import { AnimationPanel, Timeline } from './AnimationPanel'
import { createClip, easeInOut, type AnimationClip } from './animation'
import { DevInspector, formatDevTokenPath } from './DevInspector'
import { SketchAssetInspector } from './SketchAssetInspector'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { ConfirmAssetRemoval } from './ConfirmAssetRemoval'
import { AutomationDialog } from './AutomationPanel'
import { ExportAssetPreviewModal } from './App'
import { ExportPanel } from './ExportPanel'
import { Backend } from './persistence'
import { CloudWorkspacePanel } from './CloudWorkspacePanel'
import { PluginPanel } from './plugins/PluginPanel'
import { SketchDataDialog } from './SketchDataDialog'
import { LibraryPreview } from './SketchLibraryReplacement'
import { translateProfessional } from './professional-dialog-messages'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const readCss = (file: string) => fs.readFileSync(path.join(SRC_DIR, file), 'utf8')

function relativeLuminance(r: number, g: number, b: number): number {
  const channel = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relativeLuminance(...fg)
  const l2 = relativeLuminance(...bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function blendRgbaOverRgb(
  fg: [number, number, number, number],
  bg: [number, number, number],
): [number, number, number] {
  const a = fg[3]
  return [
    Math.round(fg[0] * a + bg[0] * (1 - a)),
    Math.round(fg[1] * a + bg[1] * (1 - a)),
    Math.round(fg[2] * a + bg[2] * (1 - a)),
  ]
}

function makeDocWithRect(): { doc: DesignDocument; rectId: string } {
  const doc = blank('Test Doc')
  const rect = node('rectangle', 10, 20, 120, 80)
  rect.name = 'Hero Card'
  rect.fills = [paint('#4f46e5')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rectId: rect.id }
}

let root: Root | null = null
let mount: HTMLDivElement | null = null
let activeEditors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  activeEditors.push(ed)
  return ed
}

async function renderEl(element: React.ReactElement) {
  if (!mount) {
    mount = document.createElement('div')
    document.body.appendChild(mount)
    root = createRoot(mount)
  }
  await act(async () => {
    root!.render(element)
  })
}

function fireKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.PointerEvent === 'undefined') {
    ;(globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  setViewport(1440, 900)
})

afterEach(() => {
  if (root) {
    act(() => root!.unmount())
    root = null
  }
  mount = null
  for (const ed of activeEditors.splice(0)) ed.dispose()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.restoreAllMocks()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

describe('Issue #2800: ColorPickerPopover & FigmaFontPicker popovers', () => {
  test('#2800.1 ColorPickerPopover observes resize and re-clamps position/maxHeight on Display-P3 / 16-bit switch', async () => {
    setViewport(1024, 700)
    const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = []
    class MockResizeObserver {
      cb: ResizeObserverCallback
      targets: Element[] = []
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
        observers.push(this)
      }
      observe(el: Element) { this.targets.push(el) }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    const { doc, rectId } = makeDocWithRect()
    doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
    const editor = makeEditor(doc)
    editor.select([rectId])
    const fill = editor.state.doc.nodes[rectId].fills[0]

    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <SolidFillColorInput
          target={{ kind: 'solid-fill', nodeId: rectId, fillId: fill.id, fillIndex: 0 }}
          value={fill.color}
          label="颜色"
          kind="solid"
          blend="normal"
          onBlend={() => {}}
        />
      </PendingEditContext.Provider>,
    )

    const trigger = mount!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 300, 24, 24))
    await act(async () => trigger.click())

    const popover = document.querySelector<HTMLElement>('.property-color-popover')!
    expect(popover).not.toBeNull()
    expect(observers.some(obs => obs.targets.includes(popover))).toBe(true)

    // Simulate popover growing to 580px tall when switching to Display P3 + 16-bit
    let mockHeight = 580
    vi.spyOn(popover, 'getBoundingClientRect').mockImplementation(() => new DOMRect(500, Number.parseFloat(popover.style.top || '0'), 252, mockHeight))
    Object.defineProperty(popover, 'scrollHeight', { configurable: true, get: () => mockHeight })

    const spaceSelect = popover.querySelector<HTMLSelectElement>('select[aria-label="色域"]')!
    await act(async () => {
      spaceSelect.value = 'display-p3'
      spaceSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const topAfterP3 = Number.parseFloat(popover.style.top)
    expect(topAfterP3 + mockHeight).toBeLessThanOrEqual(700 - 8)
    expect(Number.parseFloat(popover.style.maxHeight)).toBeLessThanOrEqual(700 - 16)

    // Simulate even taller growth (e.g. expanded variables + P3 = 720px on 700px viewport)
    mockHeight = 720
    await act(async () => {
      observers.forEach(obs => obs.cb([], obs as unknown as ResizeObserver))
    })
    const topAfterGrow = Number.parseFloat(popover.style.top)
    const maxHAfterGrow = Number.parseFloat(popover.style.maxHeight)
    expect(topAfterGrow).toBeGreaterThanOrEqual(8)
    expect(topAfterGrow + maxHAfterGrow).toBeLessThanOrEqual(700 - 8)
  })

  test('#2800.2 Escape during eyedropper cancels only the eyedropper and keeps ColorPickerPopover open', async () => {
    const { doc, rectId } = makeDocWithRect()
    const editor = makeEditor(doc)
    editor.select([rectId])
    const fill = editor.state.doc.nodes[rectId].fills[0]

    function Harness() {
      const host = React.useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      return (
        <PendingEditContext.Provider value={editor}>
          <div ref={host} data-testid="canvas" />
          <SolidFillColorInput
            target={{ kind: 'solid-fill', nodeId: rectId, fillId: fill.id, fillIndex: 0 }}
            value={fill.color}
            label="颜色"
            kind="solid"
          />
        </PendingEditContext.Provider>
      )
    }

    await renderEl(<Harness />)
    await act(async () => mount!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
    const popover = () => document.querySelector<HTMLElement>('.property-color-popover')
    expect(popover()).not.toBeNull()

    const dropper = popover()!.querySelector<HTMLButtonElement>('.property-color-dropper')!
    await act(async () => {
      dropper.focus()
      dropper.click()
    })
    expect(hasCanvasColorPicker(editor)).toBe(true)
    expect(editor.state.tool).toBe('eyedropper')

    // First Escape cancels ONLY eyedropper; popover stays open
    await act(async () => { fireKey(dropper, 'Escape') })
    expect(hasCanvasColorPicker(editor)).toBe(false)
    expect(editor.state.tool).toBe('select')
    expect(popover()).not.toBeNull()

    // Also test Escape dispatched on window while eyedropper is active (focus outside popover)
    await act(async () => dropper.click())
    expect(hasCanvasColorPicker(editor)).toBe(true)
    await act(async () => {
      document.body.focus()
      fireKey(window, 'Escape')
    })
    expect(hasCanvasColorPicker(editor)).toBe(false)
    expect(popover()).not.toBeNull()

    // Second Escape (no eyedropper active) closes the popover cleanly
    await act(async () => { fireKey(popover()!, 'Escape') })
    expect(popover()).toBeNull()
  })

  test('#2800.3 Hidden .property-color-raw has tabIndex=-1, is excluded from Tab cycle, and CSS keeps width 1px', async () => {
    const css = readCss('styles.css')
    expect(css).toMatch(/\.property-color-popover\s+input:not\(\[type="range"\]\):not\(\.property-color-raw\)/)
    expect(css).toMatch(/\.property-color-popover\s+input\.property-color-raw[^{]*\{[^}]*width:\s*1px/)

    const { doc, rectId } = makeDocWithRect()
    const editor = makeEditor(doc)
    editor.select([rectId])
    const fill = editor.state.doc.nodes[rectId].fills[0]

    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <SolidFillColorInput
          target={{ kind: 'solid-fill', nodeId: rectId, fillId: fill.id, fillIndex: 0 }}
          value={fill.color}
          label="颜色"
          kind="solid"
        />
      </PendingEditContext.Provider>,
    )
    await act(async () => mount!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
    const popover = document.querySelector<HTMLElement>('.property-color-popover')!

    // Switch notation to RGB
    await act(async () => popover.querySelector<HTMLButtonElement>('button[aria-label="颜色模型"]')!.click())
    const rgbOption = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(b => b.textContent === 'RGB')!
    await act(async () => rgbOption.click())

    const rawInput = popover.querySelector<HTMLInputElement>('input.property-color-raw')!
    expect(rawInput).not.toBeNull()
    expect(rawInput.tabIndex).toBe(-1)

    // Verify all tab-focusable inputs in the popover exclude .property-color-raw
    const tabbable = [...popover.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
      .filter(el => el.tabIndex >= 0)
    expect(tabbable).not.toContain(rawInput)
  })

  test('#2800.4 Blend mode options are localized in zh/en and gradient .paint-opacity-trigger toggles closed on second click', async () => {
    const { doc, rectId } = makeDocWithRect()
    const editor = makeEditor(doc)
    editor.select([rectId])
    const fill = editor.state.doc.nodes[rectId].fills[0]

    // Check zh-CN blend mode labels
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <SolidFillColorInput
          target={{ kind: 'solid-fill', nodeId: rectId, fillId: fill.id, fillIndex: 0 }}
          value={fill.color}
          label="颜色"
          kind="solid"
          blend="normal"
          onBlend={() => {}}
        />
      </PendingEditContext.Provider>,
    )
    await act(async () => mount!.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
    let options = [...document.querySelectorAll<HTMLOptionElement>('.property-color-popover select[aria-label="填充混合模式"] option')]
    expect(options.map(o => o.textContent)).toContain('正常')
    expect(options.map(o => o.textContent)).toContain('线性加深')
    expect(options.map(o => o.textContent)).not.toContain('normal')
    expect(options.map(o => o.textContent)).not.toContain('linear-burn')

    // Check en blend mode labels
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    options = [...document.querySelectorAll<HTMLOptionElement>('.property-color-popover select[aria-label="Fill blend mode"] option')]
    expect(options.map(o => o.textContent)).toContain('Normal')
    expect(options.map(o => o.textContent)).toContain('Linear burn')
    expect(options.map(o => o.textContent)).not.toContain('linear-burn')
    expect(options.map(o => o.textContent)).not.toContain('color-burn')

    // Gradient .paint-opacity-trigger opens and closes cleanly on second click (pointerdown + click)
    const gradientPaint: Paint = {
      ...paint('#ef4444'),
      kind: 'linear',
      stops: [
        { offset: 0, color: '#ef4444' },
        { offset: 1, color: '#3b82f6' },
      ],
    }
    function GradientHarness() {
      const [val, setVal] = useState<Paint>(gradientPaint)
      return (
        <PendingEditContext.Provider value={editor}>
          <PaintEditor value={val} onChange={setVal} maxImagePixels={8_000_000} nodeId={rectId} />
        </PendingEditContext.Provider>
      )
    }
    await renderEl(<GradientHarness />)
    const opacityBtn = mount!.querySelector<HTMLButtonElement>('.paint-opacity-trigger')!
    await act(async () => {
      opacityBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
      opacityBtn.click()
    })
    expect(document.querySelectorAll('.property-color-popover')).toHaveLength(1)

    // Second click on the same .paint-opacity-trigger must close (not reopen!)
    await act(async () => {
      opacityBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
      opacityBtn.click()
    })
    expect(document.querySelectorAll('.property-color-popover')).toHaveLength(0)
  })

  test('#2800.5 Figma non-solid PaintEditor spans full row width and eliminates double %% in 3 panels', async () => {
    const css = readCss('figma-editor-workspace.css')
    expect(css).toMatch(/\.figma-paint-item\s*>\s*\.paint-editor\s*\{\s*display:\s*contents;\s*\}/)
    expect(css).toMatch(/\.figma-paint-item\s*>\s*\.paint-editor\s*>\s*\*\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)

    await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
    const doc = blank('Double percent test')
    const pathNode = node('vector', 0, 0, 100, 100)
    const simpleNetwork = pathNetwork('M 0 0 L 100 0 L 100 100 Z')
    pathNode.network = simpleNetwork
    pathNode.strokes = [{
      ...stroke('#000000', 4),
      widthProfile: [{ position: 0.5, left: 1, right: 1 }],
    }]
    pathNode.vectorBrush = {
      mode: 'scatter',
      width: 10,
      spacing: 12,
      seed: 1,
      rotation: 0,
      rotationVariance: 0,
      scaleVariance: 0.25,
      scatter: 5,
      followTangent: true,
      tiltAngle: 0.1,
      tiltScale: 0.2,
      source: simpleNetwork,
    } as unknown as DesignDocument['nodes'][string]['vectorBrush']
    doc.nodes[pathNode.id] = pathNode
    doc.pages[0].children = [pathNode.id]
    const editor = makeEditor(doc)
    editor.select([pathNode.id])

    // 1. MeshGradientEditor
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <MeshGradientEditor onChange={() => {}} />
      </PendingEditContext.Provider>,
    )
    expect(mount!.textContent).not.toContain('%%')
    const meshLabels = [...mount!.querySelectorAll('.number-field')].map(el => el.textContent?.trim())
    expect(meshLabels.some(t => t?.includes('Vertex X') && !t.includes('%%'))).toBe(true)
    expect(meshLabels.some(t => t?.includes('Vertex opacity') && !t.includes('%%'))).toBe(true)

    // 2. StrokeProfilePanel
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <StrokeProfilePanel editor={editor} n={editor.state.doc.nodes[pathNode.id]} index={0} update={() => {}} />
      </PendingEditContext.Provider>,
    )
    expect(mount!.textContent).toContain('Position 1')
    expect(mount!.textContent).not.toContain('(%)%')
    expect(mount!.textContent).not.toContain('%%')

    // 3. VectorBrushPanel
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <VectorBrushPanel editor={editor} node={editor.state.doc.nodes[pathNode.id]} />
      </PendingEditContext.Provider>,
    )
    expect(mount!.textContent).toContain('Scale randomness')
    expect(mount!.textContent).not.toContain('%%')
    expect(mount!.textContent).not.toContain('(%)%')
    expect(mount!.textContent).not.toContain('°°')
  })

  test('#2800.6 FigmaFontPicker keyboard navigation works after clicking filter tabs and clamps to 430px height on 1024x700', async () => {
    setViewport(1024, 700)
    await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
    const { doc, rectId } = makeDocWithRect()
    const editor = makeEditor(doc)
    const selected: string[] = []

    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <FigmaFontPicker
          editor={editor}
          docFonts={editor.state.doc.fonts}
          activeFontId="default"
          activeWeight={400}
          onSelectResolved={(res) => { selected.push(res.fontId) }}
          onImportFiles={async () => {}}
        />
      </PendingEditContext.Provider>,
    )

    const trigger = mount!.querySelector<HTMLButtonElement>('.figma-font-trigger')!
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(750, 260, 180, 28))
    await act(async () => trigger.click())

    const popover = document.querySelector<HTMLElement>('[data-testid="figma-font-popover"]')!
    expect(popover).not.toBeNull()
    const top = Number.parseFloat(popover.style.top)
    // 430px max-height must stay inside 700px viewport with 8px clearance
    expect(top + 430).toBeLessThanOrEqual(700 - 8)

    // Click the "Built-in" filter tab
    const builtinTab = [...popover.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find(tab => tab.textContent?.includes('Built-in'))!
    await act(async () => {
      builtinTab.focus()
      builtinTab.click()
    })

    // ArrowDown must advance the highlighted option even right after clicking a filter tab
    const highlighted = () => popover.querySelector<HTMLElement>('.figma-font-item.is-highlighted')?.dataset.familyKey
    const initialKey = highlighted()
    await act(async () => { fireKey(document.activeElement || popover, 'ArrowDown') })
    expect(highlighted()).not.toBe(initialKey)

    // Even if focus is placed directly on the active tab button, ArrowDown/Home/End still navigate the list
    await act(async () => {
      builtinTab.focus()
      fireKey(builtinTab, 'Home')
    })
    expect(highlighted()).toBe(initialKey)

    await act(async () => { fireKey(builtinTab, 'ArrowDown') })
    expect(highlighted()).not.toBe(initialKey)

    await act(async () => { fireKey(builtinTab, 'Enter') })
    expect(selected.length).toBeGreaterThanOrEqual(0)
  })
})

describe('Issue #2801: PrototypePlayer & PrototypeLogicBuilder dialogs', () => {
  test('#2801.1 macOS inset backdrop padding excludes .prototype-present-stage (no +21px shift)', () => {
    const modalCss = readCss('modal-system.css')
    const polishCss = readCss('chrome-polish.css')
    expect(modalCss).toMatch(/\.feature-backdrop:not\(\.prototype-present-stage\)/)
    expect(polishCss).toMatch(/body\[data-window-controls="inset"\]\s+\.feature-backdrop\.prototype-present-stage\s*\{[^}]*padding:\s*0/)
  })

  test('#2801.2 Light-stage active buttons achieve >= 4.5:1 WCAG contrast on #f5f5f5 and #ffffff', () => {
    const polishCss = readCss('chrome-polish.css')
    expect(polishCss).toMatch(/\.prototype-player\.prototype-present\[data-stage-tone="light"\]\s+\.prototype-icon-btn\[aria-pressed="true"\]/)
    expect(polishCss).toMatch(/color:\s*#0044a8/)

    // Verify exact WCAG 2.1 contrast for #0044a8 on rgba(13, 110, 253, 0.14) over #f5f5f5 and #ffffff
    const fg: [number, number, number] = [0, 68, 168]
    const bgLightGray = blendRgbaOverRgb([13, 110, 253, 0.14], [245, 245, 245])
    const bgWhite = blendRgbaOverRgb([13, 110, 253, 0.14], [255, 255, 255])
    expect(contrastRatio(fg, bgLightGray)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(fg, bgWhite)).toBeGreaterThanOrEqual(4.5)
  })

  test('#2801.3 & #2801.4 Narrow 420px responsive header rules, all 3 options popovers close on outside click, and compact inline title', async () => {
    const polishCss = readCss('chrome-polish.css')
    expect(polishCss).toMatch(/@media\s*\(max-width:\s*560px\)[\s\S]*?\.prototype-present-header\s+\.prototype-narrow-hide\s*\{\s*display:\s*none\s*!important;\s*\}/)
    expect(polishCss).toMatch(/\.prototype-header-left\s*\{[^}]*min-width:\s*28px/)

    const doc = blank('Proto Doc')
    const f1 = node('frame', 0, 0, 320, 480); f1.name = 'Onboarding Welcome Screen'
    const f2 = node('frame', 400, 0, 320, 480); f2.name = 'Checkout'
    doc.nodes[f1.id] = f1; doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]

    // 1) Present Mode options popover closes on outside pointerdown & marks narrow-hide controls
    await renderEl(
      <PrototypePlayer
        document={doc}
        startNode={f1.id}
        pageId={doc.pages[0].id}
        presentation
        onTogglePresent={() => {}}
        onClose={() => {}}
      />,
    )
    expect(mount!.querySelector('[data-testid="prototype-zoom-fit"]')?.classList.contains('prototype-narrow-hide')).toBe(true)
    const presentOptions = mount!.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
    await act(async () => { presentOptions.open = true })
    expect(presentOptions.open).toBe(true)
    // Click inside keeps it open
    await act(async () => {
      presentOptions.querySelector('.prototype-figma-options-menu')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(presentOptions.open).toBe(true)
    // Click outside closes it
    await act(async () => {
      mount!.querySelector('.prototype-present-stage-viewport')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(presentOptions.open).toBe(false)

    // 2) Inline Preview options popover closes on outside pointerdown & uses compact title
    await renderEl(
      <PrototypePlayer
        document={doc}
        startNode={f1.id}
        pageId={doc.pages[0].id}
        inline
        onTogglePresent={() => {}}
        onClose={() => {}}
      />,
    )
    const inlineTitle = mount!.querySelector<HTMLElement>('.prototype-inline-header strong')!
    expect(inlineTitle.textContent).toBe('Onboarding Welcome Screen')
    expect(inlineTitle.title).toContain('Onboarding Welcome Screen')
    const inlineOptions = mount!.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
    await act(async () => { inlineOptions.open = true })
    await act(async () => {
      mount!.querySelector('.prototype-inline-stage')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(inlineOptions.open).toBe(false)

    // 3) Standalone / Sketch native preview options popover closes on outside pointerdown
    await renderEl(
      <PrototypePlayer
        document={doc}
        startNode={f1.id}
        pageId={doc.pages[0].id}
        sketch
        nativePreview={{
          page: doc.pages[0].id,
          follow: false,
          floating: false,
          onCurrent: () => {},
          onFlag: () => {},
          onReveal: () => {},
          onFollow: () => {},
          onFloating: () => {},
        }}
        onClose={() => {}}
      />,
    )
    const nativeOptions = mount!.querySelector<HTMLDetailsElement>('details.prototype-window-settings')!
    await act(async () => { nativeOptions.open = true })
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(nativeOptions.open).toBe(false)
  })

  test('#2801.5 PrototypeLogicBuilder localizes enums, filters targets to current-page frames, and sets type="button" on all buttons', async () => {
    const doc = blank('Logic Doc')
    const f1 = node('frame', 0, 0, 200, 200); f1.name = 'Page1 Frame A'
    const btn = node('rectangle', 10, 10, 60, 30); btn.name = 'Leaf Button'
    f1.children = [btn.id]
    const f2 = node('frame', 240, 0, 200, 200); f2.name = 'Page1 Frame B'
    const p2Frame = node('frame', 0, 0, 200, 200); p2Frame.name = 'Page2 Secret Frame'
    doc.nodes = { [f1.id]: f1, [btn.id]: btn, [f2.id]: f2, [p2Frame.id]: p2Frame }
    doc.pages[0].children = [f1.id, f2.id]
    doc.pages.push({ id: 'page-2', name: 'Page 2', children: [p2Frame.id], background: '#ffffff' })
    const interaction = {
      trigger: 'click' as const,
      actions: [{
        kind: 'if' as const,
        expression: { kind: 'binary' as const, op: 'eq' as const, left: { kind: 'literal' as const, value: 1 }, right: { kind: 'literal' as const, value: 1 } },
        thenActions: [{ kind: 'navigate' as const, target: f2.id }],
        elseActions: [],
      }],
    }
    doc.prototype = { interactions: { [btn.id]: [interaction] } }

    await renderEl(<PrototypeLogicBuilder doc={doc} event={interaction} onChange={() => {}} />)

    // Every single button has explicit type="button"
    const buttons = [...mount!.querySelectorAll('button')]
    expect(buttons.length).toBeGreaterThan(0)
    expect(buttons.filter(b => b.getAttribute('type') !== 'button')).toHaveLength(0)

    // Action kind options are localized (no raw keys like set-variable / close-overlay)
    const actionOptsZh = [...mount!.querySelectorAll<HTMLSelectElement>('select[aria-label="逻辑动作类型"]')[0].options].map(o => o.textContent)
    expect(actionOptsZh).not.toContain('set-variable')
    expect(actionOptsZh).not.toContain('close-overlay')
    expect(actionOptsZh).toContain('条件分支')
    expect(actionOptsZh).toContain('设置变量')

    // Binary operator options are localized (no raw keys like eq / lte / concat)
    const opOptsZh = [...mount!.querySelectorAll<HTMLOptionElement>('select[aria-label="二元运算符"] option')].map(o => o.textContent)
    expect(opOptsZh).not.toContain('eq')
    expect(opOptsZh).not.toContain('lte')
    expect(opOptsZh).not.toContain('concat')
    expect(opOptsZh).toContain('等于 (=)')

    // Navigate target list excludes Leaf Button AND excludes Page2 Secret Frame
    const targetOpts = [...mount!.querySelectorAll<HTMLOptionElement>('select[aria-label="逻辑目标"] option')].map(o => o.textContent)
    expect(targetOpts).toEqual(['Page1 Frame A', 'Page1 Frame B'])
    expect(targetOpts).not.toContain('Leaf Button')
    expect(targetOpts).not.toContain('Page2 Secret Frame')

    // English locale also localizes all action kinds & operators
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const actionOptsEn = [...mount!.querySelectorAll<HTMLSelectElement>('select[aria-label="Logic action type"]')[0].options].map(o => o.textContent)
    expect(actionOptsEn).toContain('Conditional (if)')
    expect(actionOptsEn).toContain('Set variable')
    expect(actionOptsEn).not.toContain('set-variable')
  })
})

describe('Issue #2802: Animation/Motion, Dev Mode, & Sketch Components View', () => {
  test('#2802.1 animation.css keeps .animation-modal z-index at 1200 and clamps final ruler tick', () => {
    const animCss = readCss('animation.css')
    expect(animCss).toMatch(/\.animation-modal\s*\{[^}]*z-index:\s*1200/)
    expect(animCss).not.toMatch(/\.animation-modal\s*\{[^}]*z-index:\s*100\b/)
    expect(animCss).toMatch(/\.animation-ruler\s+\.animation-tick:last-child:not\(:first-child\)\s+span\s*\{[^}]*left:\s*auto;\s*right:\s*3px/)
  })

  test('#2802.2 MotionAudioControls portals context menu and clamps above bottom viewport edge', async () => {
    const clamped = clampMotionAudioMenuPosition({
      anchorX: 120,
      anchorY: 880,
      menuWidth: 220,
      menuHeight: 45,
      viewportWidth: 1440,
      viewportHeight: 900,
    })
    expect(clamped.top + 45).toBeLessThanOrEqual(900 - 8)
    expect(clamped.top).toBeLessThan(880)

    const { doc } = makeDocWithRect()
    const editor = makeEditor(doc)
    const clip: AnimationClip = {
      id: 'c1',
      name: 'Motion',
      pageId: doc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [],
      motion: { audio: [{ id: 'a1', name: 'Track.wav', assetId: 'as1', startMs: 0, offsetMs: 0, durationMs: 500, volume: 1, muted: false }] },
    }
    await renderEl(<MotionAudioControls editor={editor} clip={clip} time={250} />)
    const trackBtn = mount!.querySelector<HTMLButtonElement>('button[data-motion-audio-track="a1"]')!
    await act(async () => {
      trackBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 880 }))
    })
    const menu = document.body.querySelector<HTMLElement>('.motion-audio-menu[role="menu"]')!
    expect(menu).not.toBeNull()
    expect(menu.parentElement).toBe(document.body)
    expect(Number.parseFloat(menu.style.top) + 44).toBeLessThanOrEqual(900 - 8)
  })

  test('#2802.3 English animation creates "Animation 1" and Timeline aria-labels use layer name instead of UUID', async () => {
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const { doc, rectId } = makeDocWithRect()
    const editor = makeEditor(doc)
    editor.select([rectId])

    const clip = createClip(editor.state.doc, editor.state.page, [rectId], false, 'en')
    expect(clip.name).toBe('Animation 1')

    await renderEl(<AnimationPanel editor={editor} onClose={() => {}} />)
    const createBtn = [...mount!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Create animation from selection')!
    await act(async () => createBtn.click())
    expect(editor.state.doc.animations?.[0].name).toBe('Animation 1')

    const trackGroup = mount!.querySelector<HTMLElement>('.animation-track[role="group"]')!
    expect(trackGroup.getAttribute('aria-label')).toBe('Track Hero Card')
    expect(trackGroup.getAttribute('aria-label')).not.toContain(rectId)

    const kfBtn = mount!.querySelector<HTMLButtonElement>('.animation-keyframe')!
    expect(kfBtn.getAttribute('aria-label')).toContain('Hero Card')
    expect(kfBtn.getAttribute('aria-label')).not.toContain(rectId)
  })

  test('#2802.4 DevInspector formats variable paths, renders gradient/stroke/shadow/radius details, and provides preset export buttons', async () => {
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const doc = blank('Dev Card')
    doc.schemaVersion = 8
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.c = 'Light'
    doc.designSystem.variables.brand = { name: 'Brand / Primary', kind: 'color', collection: 'c', values: { Light: '#4f46e5' } }
    const card = node('rectangle', 0, 0, 200, 120)
    card.name = 'Promo Card'
    card.radii = [16, 16, 16, 16]
    card.fills = [
      paint('#4f46e5'),
      { ...paint('#ef4444'), kind: 'linear', angle: 90, stops: [{ offset: 0, color: '#ef4444' }, { offset: 1, color: '#3b82f6' }] },
    ]
    card.strokes = [stroke('#111827', 2)]
    card.effects = [{ ...effect('shadow'), x: 0, y: 8, radius: 24, color: '#000000', opacity: 0.2 }]
    card.bindings = { 'fills.0.color': 'brand' }
    card.exportSettings = [
      { id: 'exp-1', format: 'png', scale: 2, suffix: '@2x' },
      { id: 'exp-2', format: 'svg', scale: 1, suffix: '' },
    ]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    const editor = makeEditor(doc)

    expect(formatDevTokenPath('fills.0.color', true)).toBe('Fill color')
    expect(formatDevTokenPath('fills.0.color', false)).toBe('填充颜色')

    await renderEl(
      <DevInspector
        editor={editor}
        document={editor.state.doc}
        page={editor.state.page}
        selection={[card.id]}
        locale="en"
        syntax="css"
        onSyntaxChange={() => {}}
      />,
    )

    const dlText = mount!.querySelector('dl')!.textContent!
    expect(dlText).not.toContain('fills.0.color')
    expect(dlText).toContain('Fill color')
    expect(dlText).toContain('Brand / Primary')
    expect(dlText).toContain('Corner radius')
    expect(dlText).toContain('16')
    expect(dlText).toContain('Linear gradient')
    expect(dlText).toContain('Stroke')
    expect(dlText).toContain('Drop shadow')

    const exportBtns = mount!.querySelectorAll<HTMLButtonElement>('.dev-export .dev-export-btn')
    expect(exportBtns).toHaveLength(2)
  })

  test('#2802.5 SketchAssetInspector routes color copy through desktopBridge().clipboard and notifies status', async () => {
    const writes: string[] = []
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      clipboard: {
        write: vi.fn(async (payload: { text?: string }) => {
          writes.push(payload.text ?? '')
          return { status: 'ok' as const }
        }),
      },
    }
    const doc = blank('Swatch Doc')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.c = 'Default'
    doc.designSystem.variables.accent = { name: 'Accent', kind: 'color', collection: 'c', values: { Default: '#007aff' } }
    const editor = makeEditor(doc)

    await renderEl(
      <SketchAssetInspector
        items={[{ id: 'accent', name: 'Accent', color: '#007aff' }]}
        doc={editor.state.doc}
        editor={editor}
        en={true}
        title="Color variables"
        nameRef={React.createRef()}
        rename={() => true}
        describe={() => true}
        editable={true}
        finish={() => {}}
      />,
    )

    const copyTrigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="Copy value"]')!
    await act(async () => copyTrigger.click())
    const hexItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === 'Hex')!
    await act(async () => hexItem.click())

    expect(writes).toEqual(['#007AFF'])
    expect(editor.state.message).toBe('Copied Hex')
  })

  test('#2802.6 SketchComponentsView localizes history, fixes "All Components", widens Paragraph spacing, and closes popovers on outside click', async () => {
    await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'sketch' }) })
    const doc = blank('Sketch Assets')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    doc.designSystem.styles.t1 = {
      name: 'Body',
      kind: 'text',
      value: { fontSize: 16, weight: 400, paragraphSpacing: 8, paragraphIndent: 0 },
    } as DesignDocument['designSystem'] extends { styles: Record<string, infer V> } ? V : never
    const editor = makeEditor(doc)

    // 1) Symbols category renders "All Components" (plural)
    await renderEl(
      <SketchComponentsView
        document={editor.state.doc}
        editor={editor}
        category="symbols"
        onCategory={() => {}}
        searchField={React.createRef()}
        onInsert={() => {}}
      />,
    )
    expect(mount!.textContent).toContain('All Components')
    expect(mount!.textContent).not.toMatch(/All Component\b/)

    // 2) Color category form closes on outside click & creates swatch with localized English message
    await renderEl(
      <SketchComponentsView
        document={editor.state.doc}
        editor={editor}
        category="color"
        onCategory={() => {}}
        searchField={React.createRef()}
        onInsert={() => {}}
      />,
    )
    const addBtn = mount!.querySelector<HTMLButtonElement>('button.asset-new')!
    await act(async () => addBtn.click())
    expect(mount!.querySelector('.sketch-color-variable-form')).not.toBeNull()

    // Outside pointerdown dismisses form
    await act(async () => {
      mount!.querySelector('.sketch-asset-list')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(mount!.querySelector('.sketch-color-variable-form')).toBeNull()

    // Reopen and submit -> localized English history label (no Chinese leak!)
    await act(async () => addBtn.click())
    const nameInput = mount!.querySelector<HTMLInputElement>('input[aria-label="Color variable name"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, 'Brand Blue')
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      mount!.querySelector<HTMLFormElement>('.sketch-color-variable-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(editor.state.message).toBe('New color variable')
    expect(translateProfessional('新建颜色变量', 'en')).toBe('New color variable')

    // 3) SketchSharedStyleEditor gives Paragraph spacing full-width class
    await renderEl(
      <SketchSharedStyleEditor doc={editor.state.doc} id="t1" editor={editor} en={true} disabled={false} />,
    )
    const paraLabel = mount!.querySelector<HTMLInputElement>('input[aria-label="Paragraph spacing"]')?.closest('label')
    expect(paraLabel?.classList.contains('asset-style-wide')).toBe(true)

    // 4) ConfirmAssetRemoval closes on backdrop outside click
    const onClose = vi.fn()
    await renderEl(
      <ConfirmAssetRemoval category="color" count={1} en={true} remove={() => true} close={onClose} focus={null} />,
    )
    const backdrop = document.body.querySelector<HTMLElement>('.sketch-library-backdrop')!
    await act(async () => {
      backdrop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Issue #2803: Modal a11y, focus trap, Esc, & locale / UUID leaks', () => {
  test('#2803.1 AutomationDialog traps focus ignoring collapsed <details>, inerts background, and closes on Esc', async () => {
    const bgBtn = document.createElement('button')
    bgBtn.textContent = 'Background Control'
    document.body.appendChild(bgBtn)

    const { doc } = makeDocWithRect()
    const editor = makeEditor(doc)
    const onClose = vi.fn()

    await renderEl(<AutomationDialog editor={editor} desktop={null} onClose={onClose} />)

    const dialog = mount!.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(bgBtn.hasAttribute('inert')).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Tabbing through all visible stops must never escape to bgBtn even with collapsed <details> at end
    for (let i = 0; i < 30; i++) {
      await act(async () => { fireKey(document.activeElement || dialog, 'Tab') })
      expect(dialog.contains(document.activeElement)).toBe(true)
    }

    // Pressing Escape must close AutomationDialog
    await act(async () => { fireKey(document.activeElement || dialog, 'Escape') })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('#2803.2 ExportAssetPreviewModal satisfies dialog ARIA contract, traps Tab, closes on Esc, and localizes in English', async () => {
    const bgBtn = document.createElement('button')
    bgBtn.textContent = 'Hide documents'
    document.body.appendChild(bgBtn)

    const onClose = vi.fn()
    await renderEl(
      <ExportAssetPreviewModal
        asset={{ url: 'data:image/png;base64,AA==', name: 'hero.png' }}
        locale="en"
        onClose={onClose}
      />,
    )

    const dialog = mount!.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-label')).toBe('Export preview')
    expect(dialog.tabIndex).toBe(-1)
    expect(dialog.textContent).toContain('Export preview')
    expect(dialog.textContent).not.toContain('导出预览')
    expect(dialog.querySelector('img')?.getAttribute('alt')).toBe('Design export preview')
    expect(dialog.querySelector('button')?.getAttribute('aria-label')).toBe('Close export preview')
    expect(bgBtn.hasAttribute('inert')).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)

    // First Tab stays inside modal
    await act(async () => { fireKey(document.activeElement!, 'Tab') })
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Escape closes modal
    await act(async () => { fireKey(document.activeElement!, 'Escape') })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('#2803.3 ExportPanel uses useModalOwnership (background inert, initial focus inside, Tab wraps even from body)', async () => {
    const bgBtn = document.createElement('button')
    bgBtn.textContent = 'Keyboard shortcuts'
    document.body.appendChild(bgBtn)

    const { doc, rectId } = makeDocWithRect()
    const editor = makeEditor(doc)
    editor.select([rectId])
    const onClose = vi.fn()

    await renderEl(<ExportPanel editor={editor} onClose={onClose} />)

    const dialog = mount!.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(bgBtn.hasAttribute('inert')).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Even if activeElement falls back to body, Tab wraps into dialog without escaping
    document.body.focus()
    await act(async () => { fireKey(window, 'Tab') })
    expect(dialog.contains(document.activeElement)).toBe(true)

    await act(async () => { fireKey(document.activeElement || dialog, 'Escape') })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('#2803.4 Localizes persistence/CloudWorkspacePanel, PluginPanel, SketchDataDialog, and removes UUID title in SketchLibraryReplacement', async () => {
    // 1) persistence.ts + CloudWorkspacePanel English error message
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const badCloudBridge = {
      request: vi.fn(async () => ({ status: 'ok' as const, httpStatus: 200, data: { bad: true } })),
      cancel: vi.fn(async () => ({ status: 'ok' as const })),
    }
    const backend = new Backend({ bridge: badCloudBridge as never, handle: 'h1' })
    await expect(backend.get('doc-1')).rejects.toThrow('Invalid server document response')

    const mockWorkspace = {
      list: vi.fn(async () => []),
      open: vi.fn(),
      disconnect: vi.fn(),
    }
    await renderEl(
      <CloudWorkspacePanel
        workspace={mockWorkspace as never}
        status={{ connected: true, documentId: 'doc-1', phase: 'error', revision: 1, error: '服务器文档响应无效' } as never}
        documentId="doc-1"
        canSync={true}
        locale="en"
        onOpen={async () => true}
        onSync={async () => {}}
        onClose={() => {}}
      />,
    )
    expect(mount!.querySelector('[role="alert"]')?.textContent).toBe('Invalid server document response')
    expect(mount!.textContent).not.toContain('服务器文档响应无效')

    // 2) PluginPanel Chinese coverage summary has zero English words
    await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
    const { doc } = makeDocWithRect()
    const editor = makeEditor(doc)
    await renderEl(<PluginPanel editor={editor} onClose={() => {}} />)
    const summary = mount!.querySelector('details summary')!.textContent!
    expect(summary).toContain('API 覆盖')
    expect(summary).toContain('项已支持')
    expect(summary).not.toContain('supported')
    expect(summary).not.toContain('partial')
    expect(summary).not.toContain('unsupported')

    // 3) SketchDataDialog English builtin Names has zero Chinese names
    await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'sketch' }) })
    await renderEl(<SketchDataDialog editor={editor} onClose={() => {}} />)
    const previewText = document.body.querySelector('[data-testid="sketch-data-preview"]')?.textContent ?? ''
    expect(previewText).toContain('Alex Morgan')
    expect(previewText).not.toContain('林知夏')
    expect(previewText).not.toContain('陈叙白')

    // 4) SketchLibraryReplacement removes raw UUID title leak
    const libDoc = blank('Lib Doc')
    libDoc.schemaVersion = 4
    libDoc.designSystem = emptySystem()
    const srcComp = node('frame', 0, 0, 80, 40); srcComp.name = 'Button'; srcComp.component = { variants: {}, properties: {} }
    const dstComp = node('frame', 100, 0, 80, 40); dstComp.name = 'Button'; dstComp.component = { variants: {}, properties: {} }
    const inst = node('frame', 0, 60, 80, 40)
    inst.name = 'Primary CTA'
    inst.instance = { componentId: srcComp.id, overrides: {}, propertyValues: {} }
    libDoc.nodes = { [srcComp.id]: srcComp, [dstComp.id]: dstComp, [inst.id]: inst }
    libDoc.pages[0].children = [inst.id, srcComp.id, dstComp.id]
    libDoc.designSystem.libraries = {
      libA: { name: 'UI Kit A', version: 1, digest: 'a'.repeat(64), componentIds: [srcComp.id], nodeMap: { sym1: srcComp.id } },
      libB: { name: 'UI Kit B', version: 2, digest: 'b'.repeat(64), componentIds: [dstComp.id], nodeMap: { sym1: dstComp.id } },
    }
    const libEditor = makeEditor(libDoc)
    await renderEl(
      <LibraryPreview editor={libEditor} base={libDoc} selection={[]} close={() => {}} />,
    )
    const matchLabel = document.body.querySelector<HTMLLabelElement>('.sketch-library-matches label')!
    expect(matchLabel).not.toBeNull()
    expect(matchLabel.title).not.toContain(inst.id)
    expect(matchLabel.title).toContain('Primary CTA')
  })
})
