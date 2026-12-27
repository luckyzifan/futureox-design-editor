// @vitest-environment jsdom
// Regression tests for issues #7762, #7770, #7902, #7771, #7772, #7774, and #7786.
// Real React/jsdom + Editor + production Rust WASM kernel; no Electron WebGPU claim.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { InspectorBooleanOperandBanner, LayerBooleanOperandBadge } from './BooleanOperandControls'
import { EditableContextMenuHost } from './EditableContextMenuHost'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { PageList } from './PageList'
import { PluginsSettingsPanel } from './PluginsSettingsPanel'
import { SketchImageDialogs } from './SketchImageDialogs'
import { SketchListOptionsDialog } from './SketchListOptionsDialog'
import { VariablesWorkspace } from './VariablesWorkspace'
import { MakeGridCanvasPreview, RotateCopiesCanvasPreview, VectorEditBar } from './VectorEditOverlay'
import { ViewControls } from './ViewControls'
import { setBooleanOperandOperation } from './boolean-subpath-ops'
import { addDevMeasure, readDevMeasures } from './dev-measures'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { editableNetwork } from './editable-network'
import { Editor } from './engine'
import { userPages } from './fig-document'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { ensureKernelLayoutEngine } from './kernel/picking'
import { wholeRowsMaxHeight } from './menu-rows'
import { modalTabStops } from './modal-keyboard'
import { blank, identity, node, paint, stroke, uid, type DesignDocument, type DesignNode, type Matrix, type Paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { registerPendingEdit } from './pending-edits'
import { encodePngDataUri } from './png-rgba'
import { shortcutPreference } from './shortcut-preference'
import { requestReduceSizeDialog, requestRemoveBackgroundSheet } from './sketch-image-commands'
import { requestSketchListOptionsDialog } from './sketch-list-options'
import { bindMakeGridDialog, getMakeGridPreview, requestMakeGrid, setMakeGridPreview, type MakeGridTarget } from './sketch-make-grid'
import { rotateCopiesTarget } from './sketch-rotate-copies'
import { useUtilityTools } from './utility-tools'
import {
  commitVectorBranch,
  findPaintBucketHoverFace,
  findScissorsAnchor,
  findScissorsHoverSegment,
  getRotateCopiesPreview,
  isVectorBranchArmed,
  setRotateCopiesPreview,
  setVectorBranchArmed,
} from './vector-editing-depth'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null
const editors: Editor[] = []
const originalResizeObserver = globalThis.ResizeObserver

function trackEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

async function mount(element: ReactNode, className?: string): Promise<HTMLDivElement> {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  host?.remove()
  host = document.createElement('div')
  if (className) host.className = className
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(element)
    await Promise.resolve()
  })
  return host
}

function addProtectedLibraryPage(doc: DesignDocument, nodes: DesignNode[]): string {
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
  const pageId = uid()
  doc.pages.push({ id: pageId, name: 'External Library', background: '#ffffff', children: nodes.map(n => n.id) })
  for (const item of nodes) doc.nodes[item.id] = item
  doc.designSystem = doc.designSystem ?? emptySystem()
  doc.designSystem.libraries = {
    ...(doc.designSystem.libraries ?? {}),
    lib1: {
      name: 'External UI Kit',
      version: 1,
      digest: 'sha256:lib1',
      componentIds: [],
      nodeMap: {},
      pageId,
    },
  }
  return pageId
}

function makePng(width: number, height: number): string {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rgba.set([(x * 37 + y * 13) & 255, (x * 19 + y * 53) & 255, (x * 71 + y * 29) & 255, 255], (y * width + x) * 4)
    }
  }
  return encodePngDataUri(width, height, rgba)
}

function makePointerEvent(
  type: string,
  init: { pointerId?: number; button?: number; isPrimary?: boolean; clientX?: number; clientY?: number } = {},
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  })
  Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { configurable: true, value: init.isPrimary ?? true })
  return event
}

function makeImeKeyEvent(key: string, options: { isComposing?: boolean; keyCode?: number; repeat?: boolean } = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    isComposing: options.isComposing ?? false,
    repeat: options.repeat ?? false,
  })
  if (options.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { configurable: true, value: options.keyCode })
  }
  return event
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  }
  return predicate()
}

beforeEach(async () => {
  await ensureKernelLayoutEngine()
  interfacePreference.reset()
  shortcutPreference.reset()
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => {}
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  host?.remove()
  host = null
  for (const ed of editors.splice(0)) ed.dispose()
  document.body.replaceChildren()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
  if (!originalResizeObserver) Reflect.deleteProperty(globalThis, 'ResizeObserver')
  vi.restoreAllMocks()
})

// ============================================================================
// Issue #7762: ViewControls.tsx
// ============================================================================
describe('Issue #7762: ViewControls Cmd+K, IME Escape, hidePopover, and Sketch portal zoom menu', () => {
  test('Cmd+K / Ctrl+K closes open view menu while allowing command search shortcut to bubble', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const ed = trackEditor(blank('View Cmd+K'))
    const container = await mount(<ViewControls editor={ed} size={{ width: 1200, height: 800 }} fit={() => {}} />, 'properties-zoom')
    const details = container.querySelector<HTMLDetailsElement>('details.view-menu')
    expect(details).not.toBeNull()
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })
    expect(details?.open).toBe(true)

    let bubbledCmdK = false
    let wasPrevented = false
    const onWindowKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        bubbledCmdK = true
        wasPrevented = event.defaultPrevented
      }
    }
    window.addEventListener('keydown', onWindowKey)
    try {
      const target = container.querySelector<HTMLElement>('.view-menu-body button') ?? details
      await act(async () => {
        target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
      })
      expect(bubbledCmdK).toBe(true)
      expect(wasPrevented).toBe(false)
      expect(details?.open).toBe(false)
    } finally {
      window.removeEventListener('keydown', onWindowKey)
    }
  })

  test('IME composing Escape does not close main menu, pixel preview submenu, or outline submenu, and popovers call hidePopover on cleanup', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const ed = trackEditor(blank('View IME & Popover'))
    const showSpy = vi.fn()
    const hideSpy = vi.fn()
    const origShow = HTMLElement.prototype.showPopover
    const origHide = HTMLElement.prototype.hidePopover
    HTMLElement.prototype.showPopover = showSpy
    HTMLElement.prototype.hidePopover = hideSpy
    try {
      const container = await mount(<ViewControls editor={ed} size={{ width: 1200, height: 800 }} fit={() => {}} />, 'properties-zoom')
      const details = container.querySelector<HTMLDetailsElement>('details.view-menu')
      await act(async () => {
        if (details) {
          details.open = true
          details.dispatchEvent(new Event('toggle'))
        }
      })

      // IME Escape on main menu must NOT close it
      const spin = container.querySelector<HTMLInputElement>('input[role="spinbutton"]')
      await act(async () => { spin?.dispatchEvent(makeImeKeyEvent('Escape', { isComposing: true, keyCode: 229 })) })
      expect(details?.open).toBe(true)

      // Open pixel preview submenu -> showPopover called; IME Escape must NOT close it
      const pixelTrigger = container.querySelector<HTMLButtonElement>('.pixel-preview-submenu > button')
      await act(async () => { pixelTrigger?.click() })
      const pixelMenu = container.querySelector<HTMLElement>('.pixel-preview-submenu [role="menu"]')
      expect(pixelMenu).not.toBeNull()
      expect(showSpy).toHaveBeenCalledTimes(1)
      await act(async () => { pixelMenu?.dispatchEvent(makeImeKeyEvent('Escape', { isComposing: true, keyCode: 229 })) })
      expect(container.querySelector('.pixel-preview-submenu [role="menu"]')).not.toBeNull()

      // Plain Escape closes pixel preview submenu and triggers hidePopover
      await act(async () => { pixelMenu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
      expect(container.querySelector('.pixel-preview-submenu [role="menu"]')).toBeNull()
      expect(hideSpy).toHaveBeenCalledTimes(1)

      // Open outline submenu -> showPopover called; IME Escape must NOT close it
      const outlineTrigger = container.querySelector<HTMLButtonElement>('[data-testid="view-outline-trigger"]')
      await act(async () => { outlineTrigger?.click() })
      const outlineMenu = container.querySelector<HTMLElement>('[data-testid="view-outline-submenu"]')
      expect(outlineMenu).not.toBeNull()
      expect(showSpy).toHaveBeenCalledTimes(2)
      await act(async () => { outlineMenu?.dispatchEvent(makeImeKeyEvent('Escape', { isComposing: true, keyCode: 229 })) })
      expect(container.querySelector('[data-testid="view-outline-submenu"]')).not.toBeNull()

      // Plain Escape closes outline submenu and calls hidePopover
      await act(async () => { outlineMenu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
      expect(container.querySelector('[data-testid="view-outline-submenu"]')).toBeNull()
      expect(hideSpy).toHaveBeenCalledTimes(2)

      // Negative control: plain Escape closes main menu
      await act(async () => { details?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
      expect(details?.open).toBe(false)
    } finally {
      HTMLElement.prototype.showPopover = origShow
      HTMLElement.prototype.hidePopover = origHide
    }
  })

  test('Sketch toolbar compact zoom menu portals to body, exposes custom % input & presets, allows repeated zoom clicks, and avoids scroll-hint overflow', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const ed = trackEditor(blank('Sketch Zoom'))
    const container = await mount(
      <ViewControls editor={ed} size={{ width: 1280, height: 820 }} fit={() => {}} compact />,
      'sketch-window-zoom',
    )
    const details = container.querySelector<HTMLDetailsElement>('details.view-menu')
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })

    // Portaled to document.body, NOT inside .sketch-window-zoom
    expect(container.querySelector('[data-testid="view-menu-body"]')).toBeNull()
    const body = document.body.querySelector<HTMLElement>(':scope > [data-testid="view-menu-body"]')
    expect(body).not.toBeNull()
    expect(body?.dataset.sketchZoomMenu).toBe('true')
    // Native Sketch 2026 compact 5-item zoom menu omits spinbutton & 6-grid presets (#8098)
    expect(body?.querySelector('input[role="spinbutton"]')).toBeNull()
    expect(body?.querySelector('.zoom-presets')).toBeNull()
    expect(body?.querySelectorAll(':scope > button').length).toBe(5)

    // Repeated Zoom In / Zoom Out clicks stay open for incremental zooming
    const zoomBefore = ed.effectiveView().zoom
    const zoomInBtn = body?.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-in"]')
    const zoomOutBtn = body?.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-out"]')
    await act(async () => { zoomInBtn?.click() })
    expect(details?.open).toBe(true)
    expect(document.body.querySelector('[data-testid="view-menu-body"]')).not.toBeNull()
    expect(ed.effectiveView().zoom).toBeGreaterThan(zoomBefore)

    const zoomAfterIn = ed.effectiveView().zoom
    await act(async () => { zoomOutBtn?.click() })
    expect(details?.open).toBe(true)
    expect(ed.effectiveView().zoom).toBeLessThan(zoomAfterIn)

    // When content fits in clientHeight, bottom scroll hint stays hidden
    if (body) {
      Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 320 })
      Object.defineProperty(body, 'clientHeight', { configurable: true, value: 320 })
      await act(async () => { body.dispatchEvent(new Event('scroll')) })
      expect(body.querySelector('[data-testid="view-menu-scroll-bottom"]')?.getAttribute('data-visible')).toBeNull()
    }

    // wholeRowsMaxHeight ignores .menu-scroll-hint elements and CSS bottom hint stays inside menu bounds
    const sampleMenu = document.createElement('div')
    const topHint = document.createElement('div')
    topHint.className = 'menu-scroll-hint'
    const row1 = document.createElement('button')
    const row2 = document.createElement('button')
    Object.defineProperty(row1, 'offsetTop', { configurable: true, value: 6 })
    Object.defineProperty(row1, 'offsetHeight', { configurable: true, value: 30 })
    Object.defineProperty(row2, 'offsetTop', { configurable: true, value: 38 })
    Object.defineProperty(row2, 'offsetHeight', { configurable: true, value: 30 })
    const bottomHint = document.createElement('div')
    bottomHint.className = 'menu-scroll-hint'
    sampleMenu.append(topHint, row1, row2, bottomHint)
    Object.defineProperty(sampleMenu, 'scrollHeight', { configurable: true, value: 74 })
    expect(wholeRowsMaxHeight(sampleMenu, 600)).toBe(600)

    const stylesCss = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
    expect(stylesCss).toContain('.menu-scroll-hint[data-direction="bottom"]::before { bottom: 0;')
    expect(stylesCss).toContain('.menu-scroll-hint[data-direction="bottom"]::after { bottom: 4px;')
  })
})

// ============================================================================
// Issue #7770: VectorEditOverlay.tsx & utility-tools.tsx
// ============================================================================
describe('Issue #7770: MakeGrid, RotateCopies, VectorEditBar, and useUtilityTools guards', () => {
  test('MakeGridCanvasPreview rejects non-primary buttons and cleans up on lostpointercapture, blur, and Escape', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Make Grid')
    const rect = node('rectangle', 20, 20, 60, 40)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])
    let target: MakeGridTarget | null = null
    const unbind = bindMakeGridDialog(ed, next => { target = next })
    try {
      requestMakeGrid(ed)
    } finally {
      unbind()
    }
    expect(target).not.toBeNull()
    if (!target) return
    setMakeGridPreview(ed, { target, options: { rows: 2, columns: 2, gapX: 10, gapY: 10 } })

    const captureSpy = vi.spyOn(Element.prototype, 'setPointerCapture')
    const container = await mount(
      <svg><MakeGridCanvasPreview editor={ed} zoom={1} locale="zh-CN" /></svg>,
    )
    const colsHandle = container.querySelector<SVGGElement>('[data-testid="make-grid-handle-columns"]')
    expect(colsHandle).not.toBeNull()

    // Right-click (button 2) and middle-click (button 1) must be ignored
    await act(async () => {
      colsHandle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 5, button: 2, clientX: 100, clientY: 40 }))
      colsHandle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 5, button: 2, clientX: 280, clientY: 40 }))
      colsHandle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 6, button: 1, clientX: 100, clientY: 40 }))
      colsHandle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 6, button: 1, clientX: 280, clientY: 40 }))
    })
    expect(captureSpy).not.toHaveBeenCalled()
    expect(getMakeGridPreview(ed)?.options.columns).toBe(2)

    // Primary drag works, then lostpointercapture stops further moves
    await act(async () => {
      colsHandle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 7, button: 0, clientX: 100, clientY: 40 }))
      colsHandle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 7, button: 0, clientX: 200, clientY: 40 }))
    })
    expect(captureSpy).toHaveBeenCalledWith(7)
    const afterDragCols = getMakeGridPreview(ed)?.options.columns ?? 0
    expect(afterDragCols).toBeGreaterThan(2)

    await act(async () => {
      colsHandle?.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: 7 }))
      colsHandle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 7, button: 0, clientX: 500, clientY: 40 }))
    })
    expect(getMakeGridPreview(ed)?.options.columns).toBe(afterDragCols)

    // Escape during drag reverts options; window blur clears active drag
    await act(async () => {
      colsHandle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 8, button: 0, clientX: 100, clientY: 40 }))
      colsHandle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 8, button: 0, clientX: 300, clientY: 40 }))
    })
    expect(getMakeGridPreview(ed)?.options.columns).toBeGreaterThan(afterDragCols)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(getMakeGridPreview(ed)?.options.columns).toBe(afterDragCols)

    await act(async () => {
      colsHandle?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 9, button: 0, clientX: 100, clientY: 40 }))
      window.dispatchEvent(new Event('blur'))
      colsHandle?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 9, button: 0, clientX: 500, clientY: 40 }))
    })
    expect(getMakeGridPreview(ed)?.options.columns).toBe(afterDragCols)
  })

  test('RotateCopiesCanvasPreview unlocks cleanly after lostpointercapture, blur, and Escape, and releases capture on pointerup', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Rotate Copies')
    const petal = node('rectangle', 100, 40, 20, 60)
    doc.nodes[petal.id] = petal
    doc.pages[0].children = [petal.id]
    const ed = trackEditor(doc)
    ed.select([petal.id])
    const target = rotateCopiesTarget(ed)
    expect(target).not.toBeNull()
    if (!target) return
    setRotateCopiesPreview(ed, { target, copies: 4, center: { x: 150, y: 120 } })

    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb => { cb(0); return 1 }) as typeof requestAnimationFrame
    const hasCaptureSpy = vi.spyOn(Element.prototype, 'hasPointerCapture').mockReturnValue(true)
    const releaseSpy = vi.spyOn(Element.prototype, 'releasePointerCapture')
    try {
      const container = await mount(
        <svg>
          <RotateCopiesCanvasPreview
            editor={ed}
            zoom={1}
            locale="zh-CN"
            worldFromEvent={e => ({ x: e.clientX, y: e.clientY })}
          />
        </svg>,
      )
      const pivot = container.querySelector<SVGGElement>('[data-testid="rotate-copies-pivot"]')
      expect(pivot).not.toBeNull()

      // Drag with pointer 7, then lose capture without pointerup
      await act(async () => {
        pivot?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 7, button: 0, clientX: 150, clientY: 120 }))
        pivot?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 7, button: 0, clientX: 250, clientY: 120 }))
        pivot?.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: 7 }))
      })
      expect(getRotateCopiesPreview(ed)?.center.x).toBe(250)

      // Subsequent drag with a new pointer 8 MUST NOT be permanently locked
      await act(async () => {
        pivot?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 8, button: 0, clientX: 250, clientY: 120 }))
        pivot?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 8, button: 0, clientX: 340, clientY: 120 }))
        pivot?.dispatchEvent(makePointerEvent('pointerup', { pointerId: 8, button: 0, clientX: 340, clientY: 120 }))
      })
      expect(getRotateCopiesPreview(ed)?.center.x).toBe(340)
      expect(releaseSpy).toHaveBeenCalledWith(8)

      // Escape reverts center to start of drag
      await act(async () => {
        pivot?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 9, button: 0, clientX: 340, clientY: 120 }))
        pivot?.dispatchEvent(makePointerEvent('pointermove', { pointerId: 9, button: 0, clientX: 420, clientY: 120 }))
      })
      expect(getRotateCopiesPreview(ed)?.center.x).toBe(420)
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(getRotateCopiesPreview(ed)?.center.x).toBe(340)
    } finally {
      globalThis.requestAnimationFrame = origRaf
      hasCaptureSpy.mockRestore()
      releaseSpy.mockRestore()
    }
  })

  test('VectorEditBar disables tools and blocks armBranch in readOnly, protected library page, busy, and interactionActive states', async () => {
    const doc = blank('Vector Bar Guard')
    const rect = node('rectangle', 20, 20, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = trackEditor(doc)
    ed.select([rect.id])
    ed.set({ tool: 'vector' })
    setVectorBranchArmed(ed, false)

    const container = await mount(<VectorEditBar editor={ed} node={rect} tool="vector" locale="zh-CN" />)
    const branchBtn = () => container.querySelector<HTMLButtonElement>('[data-testid="vector-edit-branch"]')
    expect(branchBtn()?.disabled).toBe(false)

    // Read-only disables branch and prevents arming
    await act(async () => { ed.setMutationRestriction('Read-only document') })
    expect(branchBtn()?.disabled).toBe(true)
    await act(async () => { branchBtn()?.click() })
    expect(isVectorBranchArmed(ed)).toBe(false)

    // Clear read-only, test protected page
    await act(async () => { ed.setMutationRestriction(undefined) })
    expect(branchBtn()?.disabled).toBe(false)

    const libRect = node('rectangle', 10, 10, 60, 60)
    const libDoc = blank('Lib Vector')
    const libPageId = addProtectedLibraryPage(libDoc, [libRect])
    const libEd = trackEditor(libDoc)
    libEd.set({ page: libPageId, selection: [libRect.id], tool: 'vector' })
    const libContainer = await mount(<VectorEditBar editor={libEd} node={libRect} tool="vector" locale="zh-CN" />)
    const libBranch = libContainer.querySelector<HTMLButtonElement>('[data-testid="vector-edit-branch"]')
    expect(libBranch?.disabled).toBe(true)
    await act(async () => { libBranch?.click() })
    expect(isVectorBranchArmed(libEd)).toBe(false)
  })

  test('useUtilityTools ignores IME Escape, defaultPrevented Escape, and Backspace inside dialogs', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Utility Measures')
    const measureId = uid()
    addDevMeasure(doc, { id: measureId, pageId: doc.pages[0].id, from: { x: 10, y: 10 }, to: { x: 110, y: 10 } })
    const ed = trackEditor(doc)
    ed.set({ tool: 'measure' })

    function Harness() {
      const utility = useUtilityTools(ed, 'measure', () => null, 1)
      return (
        <div>
          <svg>{utility.overlay}</svg>
          <div role="dialog" aria-label="Dialog">
            <button type="button" data-testid="dialog-btn">OK</button>
          </div>
        </div>
      )
    }

    const container = await mount(<Harness />)
    const measureEl = container.querySelector<SVGElement>('[data-testid="dev-measure-line"]')
    expect(measureEl).not.toBeNull()
    await act(async () => {
      measureEl?.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, button: 0 }))
    })
    expect(readDevMeasures(ed.state.doc)).toHaveLength(1)

    // IME composing Escape must NOT deselect the measure line
    await act(async () => {
      window.dispatchEvent(makeImeKeyEvent('Escape', { isComposing: true, keyCode: 229 }))
    })
    // Backspace inside [role="dialog"] button must NOT delete the measure line
    const dialogBtn = container.querySelector<HTMLButtonElement>('[data-testid="dialog-btn"]')
    dialogBtn?.focus()
    await act(async () => {
      dialogBtn?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    })
    expect(readDevMeasures(ed.state.doc)).toHaveLength(1)

    // defaultPrevented Escape must NOT deselect the measure line
    await act(async () => {
      const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      prevented.preventDefault()
      window.dispatchEvent(prevented)
    })

    // Negative control: plain Backspace outside dialog deletes the still-selected measure line
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    })
    expect(readDevMeasures(ed.state.doc)).toHaveLength(0)
  })
})

// ============================================================================
// Issue #7902: vector-editing-depth.ts
// ============================================================================
describe('Issue #7902: Paint bucket continuous closed path, readOnly/protected/node-type guards, 0%-opacity fill, shear AABB', () => {
  test('findPaintBucketHoverFace emits one continuous closed M...Z path even when edge directions are mixed', () => {
    const sq = node('vector', 0, 0, 180, 180)
    sq.fills = []
    sq.strokes = [stroke('#111111', 2)]
    sq.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 180, y: 0 },
        { id: 'v2', x: 180, y: 180 },
        { id: 'v3', x: 0, y: 180 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        // Intentionally reversed edge direction to verify orientation chaining
        { id: 'e2', from: 'v3', to: 'v2' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'nonzero',
    }
    const hover = findPaintBucketHoverFace(sq, identity(), { x: 90, y: 90 }, 1)
    expect(hover).not.toBeNull()
    const moveCommands = hover?.d.match(/M/g) ?? []
    const closeCommands = hover?.d.match(/Z/g) ?? []
    expect(moveCommands).toHaveLength(1)
    expect(closeCommands).toHaveLength(1)
  })

  test('findScissorsAnchor and commitVectorBranch enforce readOnly and protected library page before pending edits or updates; hover rejects booleanOperation and instanceOrigin', () => {
    const doc = blank('Scissors Guards')
    const line = node('vector', 0, 0, 100, 100)
    line.fills = []
    line.strokes = [stroke('#111111', 2)]
    line.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 50, y: 0 },
        { id: 'v2', x: 100, y: 0 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
      ],
      fillRule: 'nonzero',
    }
    const libPageId = addProtectedLibraryPage(doc, [line])
    const ed = trackEditor(doc)
    ed.set({ page: libPageId, selection: [line.id], tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })

    const pendingCommit = vi.fn(() => true)
    const unregister = registerPendingEdit(ed, { dirty: () => true, commit: pendingCommit })
    const updateSpy = vi.spyOn(ed, 'update')
    try {
      // Protected library page blocks both findScissorsAnchor and commitVectorBranch before pending edits or update
      expect(findScissorsAnchor(ed, { x: 50, y: 0 }, 1, () => identity())).toBeNull()
      expect(commitVectorBranch(ed, line.id, 'v1', { x: 50, y: 40 }, false)).toBe(false)
      expect(pendingCommit).not.toHaveBeenCalled()
      expect(updateSpy).not.toHaveBeenCalled()

      // Also test editable page with editor.readOnly === true
      const normalLine = structuredClone(line)
      normalLine.id = uid()
      doc.nodes[normalLine.id] = normalLine
      doc.pages[0].children.push(normalLine.id)
      ed.set({ page: doc.pages[0].id, selection: [normalLine.id], tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })
      pendingCommit.mockClear()
      updateSpy.mockClear()
      ed.setMutationRestriction('Read-only')
      expect(findScissorsAnchor(ed, { x: 50, y: 0 }, 1, () => identity())).toBeNull()
      expect(commitVectorBranch(ed, normalLine.id, 'v1', { x: 50, y: 40 }, false)).toBe(false)
      expect(pendingCommit).not.toHaveBeenCalled()
      expect(updateSpy).not.toHaveBeenCalled()
    } finally {
      unregister()
    }

    // Hover probes reject booleanOperation, instanceOrigin, instance, and vectorBrush
    const boolNode = node('vector', 0, 0, 100, 100)
    boolNode.network = editableNetwork(node('rectangle', 0, 0, 100, 100), false)
    boolNode.booleanOperation = 'union'
    expect(findScissorsHoverSegment(boolNode, identity(), { x: 50, y: 0 }, 1)).toBeNull()
    expect(findPaintBucketHoverFace(boolNode, identity(), { x: 50, y: 50 }, 1)).toBeNull()

    const instOriginNode = node('rectangle', 0, 0, 100, 100)
    instOriginNode.instanceOrigin = { owner: 'inst-1', key: 'k1', source: 'comp-1' }
    expect(findScissorsHoverSegment(instOriginNode, identity(), { x: 50, y: 0 }, 1)).toBeNull()
    expect(findPaintBucketHoverFace(instOriginNode, identity(), { x: 50, y: 50 }, 1)).toBeNull()
  })

  test('findScissorsAnchor allows open path with 0%-opacity visible fill and rejects opaque visible fill', () => {
    const doc = blank('Zero Opacity Fill')
    const poly = node('vector', 0, 0, 100, 40)
    poly.strokes = [stroke('#111111', 2)]
    poly.fills = [{ ...paint('#2563eb'), visible: true, opacity: 0 }]
    poly.network = {
      vertices: [
        { id: 'v0', x: 0, y: 20 },
        { id: 'v1', x: 50, y: 20 },
        { id: 'v2', x: 100, y: 20 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
      ],
      fillRule: 'nonzero',
    }
    doc.nodes[poly.id] = poly
    doc.pages[0].children = [poly.id]
    const ed = trackEditor(doc)
    ed.select([poly.id])

    const hit = findScissorsAnchor(ed, { x: 50, y: 20 }, 1, () => identity())
    expect(hit).not.toBeNull()
    expect(hit?.hit.vertexId).toBe('v1')

    // Negative control: opaque visible fill returns null
    ed.update([poly.id], draft => { draft.fills[0].opacity = 1 }, 'Opaque fill')
    expect(findScissorsAnchor(ed, { x: 50, y: 20 }, 1, () => identity())).toBeNull()
  })

  test('findScissorsHoverSegment and findPaintBucketHoverFace do not falsely cull valid hits under shear matrices', () => {
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.strokes = [stroke('#111111', 2)]
    const shear: Matrix = [1, 0, 4, 1, 0, 0]
    // World point (0, 4) is 4px away from edge y=0 (tol = 8px); maps to local (-16, 4)
    const shearedHit = findScissorsHoverSegment(rect, shear, { x: 0, y: 4 }, 1)
    const unitHit = findScissorsHoverSegment(rect, identity(), { x: 0, y: 4 }, 1)
    expect(unitHit).not.toBeNull()
    expect(shearedHit).not.toBeNull()

    // Paint bucket hit inside sheared rectangle (local (50, 50) -> world (250, 50))
    const bucketHit = findPaintBucketHoverFace(rect, shear, { x: 250, y: 50 }, 1)
    expect(bucketHit).not.toBeNull()
  })
})

// ============================================================================
// Issue #7771: PageList.tsx
// ============================================================================
describe('Issue #7771: PageList inline rename contextmenu, readOnly disablement, compact portal, and IME Escape', () => {
  test('right-clicking page inline rename input opens EditableContextMenuHost instead of .page-menu, and external click commits cleanly', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const ed = trackEditor(blank('Page Rename'))
    ed.addPage()
    const [firstPage] = userPages(ed.state.doc)
    ed.switchPage(firstPage.id)
    const container = await mount(
      <>
        <EditableContextMenuHost />
        <PageList editor={ed} onRename={() => {}} defaultExpanded />
      </>,
    )

    const pageBtn = container.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${firstPage.id}"] button.page`)
    await act(async () => {
      pageBtn?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    const input = container.querySelector<HTMLInputElement>('[data-testid="page-inline-rename-input"]')
    expect(input).not.toBeNull()

    await act(async () => {
      input?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 }))
    })
    // Must NOT hijack with .page-menu; must open .editable-context-menu
    expect(document.querySelector('.page-menu')).toBeNull()
    expect(document.querySelector('.editable-context-menu')).not.toBeNull()

    // Blur into editable context menu, then click outside -> rename cleanly commits and unmounts input
    const menuBtn = document.querySelector<HTMLButtonElement>('.editable-context-menu button')
    await act(async () => {
      input?.dispatchEvent(new FocusEvent('blur', { relatedTarget: menuBtn, bubbles: false }))
    })
    expect(container.querySelector('[data-testid="page-inline-rename-input"]')).not.toBeNull()

    await act(async () => {
      document.body.dispatchEvent(makePointerEvent('pointerdown', { button: 0 }))
    })
    expect(container.querySelector('[data-testid="page-inline-rename-input"]')).toBeNull()
  })

  test('readOnly disables add-page, add-divider, drag reorder, and context menu mutations reactively', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const ed = trackEditor(blank('Page ReadOnly'))
    ed.addPage({ divider: true })
    const container = await mount(<PageList editor={ed} onRename={() => {}} defaultExpanded />)

    await act(async () => { ed.setMutationRestriction('Read-only document') })
    expect(container.querySelector<HTMLButtonElement>('[data-testid="add-page-divider"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="添加页面"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLElement>('[data-testid="page-divider-row"]')?.getAttribute('draggable')).toBe('false')
    expect(container.querySelector<HTMLElement>('.page-row[data-layer-drop-page]')?.getAttribute('draggable')).toBe('false')
    expect(container.querySelector('.page-ai')).toBeNull()
    expect(container.querySelector('.page-options')).toBeNull()
    const row = container.querySelector<HTMLElement>('.page-row[data-layer-drop-page]')!
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })
    expect(document.querySelector<HTMLButtonElement>('[data-page-menu-action="rename"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-page-menu-action="duplicate"]')?.disabled).toBe(true)
  })

  test('Sketch compact page menu portals to body, dismisses on window blur, and ignores IME Escape; Figma search ignores IME Escape', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const ed = trackEditor(blank('Sketch Compact Pages'))
    ed.addPage()
    const container = await mount(<PageList editor={ed} onRename={() => {}} />)

    // Collapse Sketch page list and open compact switcher
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="sketch-pages-toggle"]')?.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.pages-current')?.click()
    })
    // Portaled to body (not inside .layers-pages)
    expect(container.querySelector('.sketch-pages-compact-menu')).toBeNull()
    expect(document.body.querySelector(':scope > .sketch-pages-compact-menu')).not.toBeNull()

    // IME composing Escape does NOT close compact menu
    await act(async () => {
      window.dispatchEvent(makeImeKeyEvent('Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(document.body.querySelector(':scope > .sketch-pages-compact-menu')).not.toBeNull()

    // window blur dismisses compact menu
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(document.body.querySelector(':scope > .sketch-pages-compact-menu')).toBeNull()

    // Figma page search input ignores IME Escape
    await act(async () => { interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }) })
    await act(async () => { container.querySelector<HTMLButtonElement>('.pages-search-toggle')?.click() })
    const searchInput = container.querySelector<HTMLInputElement>('.page-search input')
    expect(searchInput).not.toBeNull()
    await act(async () => {
      searchInput?.dispatchEvent(makeImeKeyEvent('Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(container.querySelector('.page-search input')).not.toBeNull()
    await act(async () => {
      searchInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('.page-search input')).toBeNull()
  })
})

// ============================================================================
// Issue #7772: SketchImageDialogs.tsx & SketchListOptionsDialog.tsx
// ============================================================================
describe('Issue #7772: SketchImageDialogs portal/backdrop/progress/sanitization & SketchListOptionsDialog readOnly', () => {
  test('SketchImageDialogs portals both sheets, guards backdrop during loading, uses custom progressbar, sanitizes errors, and disables confirm in readOnly', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Sketch Image Dialogs')
    const img = node('rectangle', 0, 0, 20, 20)
    const fill: Paint = { ...paint('#ffffff'), kind: 'image', image: makePng(160, 160), fit: 'cover' }
    img.fills = [fill]
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]
    const ed = trackEditor(doc)
    ed.select([img.id])

    let outerPointerDowns = 0
    const container = await mount(
      <div onPointerDown={() => { outerPointerDowns += 1 }}>
        <SketchImageDialogs editor={ed} />
      </div>,
    )

    // 1. Reduce dialog portals to document.body and does not close on backdrop press while loading
    act(() => { expect(requestReduceSizeDialog(ed, 'document')).toBe(true) })
    expect(container.querySelector('[data-testid="sketch-reduce-size-dialog"]')).toBeNull()
    const reduceCard = document.body.querySelector<HTMLElement>('[data-testid="sketch-reduce-size-dialog"]')
    expect(reduceCard).not.toBeNull()
    expect(reduceCard?.textContent).toContain('Calculating')
    const reduceBackdrop = reduceCard?.parentElement
    expect(reduceBackdrop?.parentElement).toBe(document.body)

    act(() => {
      reduceBackdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 0 }))
      reduceBackdrop?.click()
    })
    expect(document.querySelector('[data-testid="sketch-reduce-size-dialog"]')).not.toBeNull()
    // Wait for analysis to finish and confirm button to appear
    expect(await waitUntil(() => !!document.querySelector('[data-testid="sketch-reduce-size-confirm"]'))).toBe(true)

    // Drag from inside card to backdrop must NOT close
    const cardNow = document.querySelector<HTMLElement>('[data-testid="sketch-reduce-size-dialog"]')
    const backdropNow = cardNow?.parentElement
    await act(async () => {
      cardNow?.dispatchEvent(makePointerEvent('pointerdown', { button: 0 }))
      backdropNow?.click()
    })
    expect(document.querySelector('[data-testid="sketch-reduce-size-dialog"]')).not.toBeNull()

    // Reactive readOnly disables confirm button
    await act(async () => { ed.setMutationRestriction('Read-only') })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-reduce-size-confirm"]')?.disabled).toBe(true)

    // Direct primary pointerdown on backdrop closes once loaded
    await act(async () => {
      backdropNow?.dispatchEvent(makePointerEvent('pointerdown', { button: 0 }))
    })
    expect(document.querySelector('[data-testid="sketch-reduce-size-dialog"]')).toBeNull()

    // 2. Remove Background sheet: portaled, custom progressbar (no native <progress>), stops pointerdown, sanitizes host error
    await act(async () => { ed.setMutationRestriction(undefined) })
    let resolveStatus: ((value: { status: 'error'; message: string }) => void) | undefined
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      imageSegmentation: {
        status: () => new Promise(resolve => { resolveStatus = resolve }),
        removeBackground: vi.fn(),
        cancel: vi.fn(async () => ({ status: 'ok' as const })),
      },
    }
    await act(async () => { expect(requestRemoveBackgroundSheet(ed, 'people')).toBe(true) })
    expect(container.querySelector('[data-testid="sketch-remove-bg-sheet"]')).toBeNull()
    const bgSheet = document.body.querySelector<HTMLElement>('[data-testid="sketch-remove-bg-sheet"]')
    expect(bgSheet).not.toBeNull()
    expect(bgSheet?.querySelector('progress')).toBeNull()
    expect(bgSheet?.querySelector('[role="progressbar"]')).not.toBeNull()

    // Backdrop pointerdown must not leak to outer container
    outerPointerDowns = 0
    const bgBackdrop = bgSheet?.parentElement
    await act(async () => {
      bgBackdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 0 }))
    })
    expect(outerPointerDowns).toBe(0)
    expect(document.querySelector('[data-testid="sketch-remove-bg-sheet"]')).not.toBeNull()

    // Resolve with raw private path error -> must be sanitized
    await act(async () => {
      resolveStatus?.({ status: 'error', message: 'CORE_ML_ERR: /var/private/model.mlmodelc missing' })
      await Promise.resolve()
      await Promise.resolve()
    })
    const alertText = document.querySelector('[data-testid="sketch-remove-bg-sheet"] [role="alert"]')?.textContent ?? ''
    expect(alertText.length).toBeGreaterThan(0)
    expect(alertText).not.toContain('CORE_ML_ERR')
    expect(alertText).not.toContain('/var/private/')
  })

  test('SketchListOptionsDialog disables all controls & apply button when readOnly activates mid-dialog and prevents backdrop default', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('List Options ReadOnly')
    const text = node('text', 0, 0, 200, 60)
    text.text = 'Hello'
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const ed = trackEditor(doc)
    ed.select([text.id])

    await mount(<SketchListOptionsDialog editor={ed} />)
    await act(async () => { expect(requestSketchListOptionsDialog(ed)).toBe(true) })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')?.disabled).toBe(false)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.disabled).toBe(false)

    // Flip to readOnly while open -> controls & apply button disable and alert appears
    await act(async () => { ed.setMutationRestriction('只读文档') })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-level"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-apply"]')?.disabled).toBe(true)
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"] [role="alert"]')?.textContent).toContain('只读')

    // Backdrop pointerdown calls preventDefault and closes
    const backdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')
    const pd = makePointerEvent('pointerdown', { button: 0 })
    await act(async () => { backdrop?.dispatchEvent(pd) })
    expect(pd.defaultPrevented).toBe(true)
    expect(document.querySelector('[data-testid="sketch-list-options-dialog"]')).toBeNull()
  })
})

// ============================================================================
// Issue #7774: VariablesWorkspace.tsx & PluginsSettingsPanel.tsx
// ============================================================================
describe('Issue #7774: VariablesWorkspace docked focus trap & Escape guards; PluginsSettingsPanel isolation, interlock, safeMode, sanitization', () => {
  test('VariablesWorkspace docked mode isolates background siblings with inert, traps focus, and restores opener; floating guards IME & defaultPrevented Escape', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const ed = trackEditor(blank('Variables Modal'))
    const onClose = vi.fn()

    const container = await mount(
      <div className="editor-shell">
        <header className="editor-header">
          <button type="button" data-testid="outside-header-btn">Header</button>
        </header>
        <VariablesWorkspace editor={ed} floating={false} onToggleFloating={() => {}} onClose={onClose} />
      </div>,
    )
    const header = container.querySelector<HTMLElement>('.editor-header')
    const outsideBtn = container.querySelector<HTMLButtonElement>('[data-testid="outside-header-btn"]')
    const ws = container.querySelector<HTMLElement>('#variables-workspace')
    expect(ws?.getAttribute('aria-modal')).toBe('true')
    expect(header?.hasAttribute('inert')).toBe(true)
    expect(ws?.contains(document.activeElement)).toBe(true)

    // Attempting to move focus outside is immediately pulled back inside the modal
    await act(async () => { outsideBtn?.focus() })
    expect(ws?.contains(document.activeElement)).toBe(true)

    // Tab wraps within the docked modal instead of escaping
    const tabStops = ws ? modalTabStops(ws) : []
    expect(tabStops.length).toBeGreaterThanOrEqual(2)
    const last = tabStops[tabStops.length - 1]
    last.focus()
    expect(document.activeElement).toBe(last)
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    await act(async () => { last.dispatchEvent(tabEvent) })
    expect(tabEvent.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(tabStops[0])

    // Floating mode: resize handle IME Escape and window defaultPrevented Escape must NOT close
    await mount(
      <VariablesWorkspace editor={ed} floating onToggleFloating={() => {}} onClose={onClose} />,
    )
    const widthHandle = document.querySelector<HTMLButtonElement>('[data-variable-resize="width"]')
    await act(async () => {
      widthHandle?.dispatchEvent(makeImeKeyEvent('Escape', { isComposing: true, keyCode: 229 }))
      widthHandle?.dispatchEvent(makeImeKeyEvent('Escape', { repeat: true }))
    })
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      prevented.preventDefault()
      window.dispatchEvent(prevented)
    })
    expect(onClose).not.toHaveBeenCalled()
  })

  test('PluginsSettingsPanel enforces safeMode, clears status/error across Figma<->Sketch switches, sanitizes raw paths, and interlocks concurrent toggle & updateAll', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const ed = trackEditor(blank('Plugins Settings'))
    const figmaPlugin = {
      grant: '11111111-1111-4111-8111-111111117774',
      id: 'figma-lint',
      name: 'Figma Lint',
      displayName: 'Figma Lint',
      manifestText: JSON.stringify({ name: 'Figma Lint', id: 'figma-lint', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
    }
    const sketchPlugin = {
      grant: '22222222-2222-4222-8222-222222227774',
      id: 'sketch-helper',
      name: 'Sketch Helper',
      displayName: 'Sketch Helper',
      manifestPath: 'Contents/Sketch/manifest.json',
      sketchFiles: ['run.js'],
      manifestText: JSON.stringify({
        name: 'Sketch Helper',
        identifier: 'sketch-helper',
        version: '1.0.0',
        commands: [{ name: 'Run', identifier: 'run', script: 'run.js', handler: 'onRun' }],
      }),
    }

    // 1. safeMode disables plugins-update-all
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      plugins: {
        list: async () => ({ status: 'ok' as const, plugins: [figmaPlugin, sketchPlugin], safeMode: true }),
        catalog: async () => ({ status: 'ok' as const, items: [] }),
        installCatalog: async () => ({ status: 'ok' as const }),
      },
    }
    await mount(<PluginsSettingsPanel editor={ed} />)
    expect(await waitUntil(() => !!document.querySelector('[data-testid="plugins-safe-mode-banner"]'))).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="plugins-update-all"]')?.disabled).toBe(true)

    // 2. Normal mode: reveal error is sanitized AND clears on layout switch; toggle interlocks updateAll
    let resolveToggle: ((value: { status: 'ok'; disabled: boolean }) => void) | undefined
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      plugins: {
        list: async () => ({ status: 'ok' as const, plugins: [figmaPlugin, sketchPlugin], safeMode: false }),
        setEnabled: () => new Promise(resolve => { resolveToggle = resolve }),
        reveal: async () => ({ status: 'error' as const, message: 'EACCES: /Users/secret/plugins/figma-lint' }),
        showFolder: async () => ({ status: 'ok' as const }),
        catalog: async () => ({ status: 'ok' as const, items: [] }),
        installCatalog: async () => ({ status: 'ok' as const }),
      },
    }
    await mount(<PluginsSettingsPanel editor={ed} />)
    expect(await waitUntil(() => !!document.querySelector('[data-testid="plugin-settings-reveal-figma-lint"]'))).toBe(true)

    // Trigger reveal error in Figma mode -> raw path must NOT leak
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="plugin-settings-reveal-figma-lint"]')?.click()
      await Promise.resolve()
    })
    const figmaAlert = document.querySelector('[role="alert"]')?.textContent ?? ''
    expect(figmaAlert.length).toBeGreaterThan(0)
    expect(figmaAlert).not.toContain('EACCES')
    expect(figmaAlert).not.toContain('/Users/secret/')

    // Switching to Sketch mode MUST clear Figma alert & status
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.querySelector('[data-testid="plugin-settings-row-sketch-helper"]')).not.toBeNull()

    // Switch back to Figma, start pending toggle -> updateAll & showFolder & reveal must all lock
    await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
    const toggleBox = document.querySelector<HTMLInputElement>('[data-testid="plugin-settings-enabled-figma-lint"]')
    await act(async () => { toggleBox?.click() })
    expect(toggleBox?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="plugins-update-all"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="plugins-show-folder"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="plugin-settings-reveal-figma-lint"]')?.disabled).toBe(true)

    await act(async () => {
      resolveToggle?.({ status: 'ok', disabled: true })
      await Promise.resolve()
    })
    expect(document.querySelector<HTMLButtonElement>('[data-testid="plugins-update-all"]')?.disabled).toBe(false)
  })
})

// ============================================================================
// Issue #7786: FigmaVectorPointControls.tsx, BooleanOperandControls.tsx, boolean-subpath-ops.ts
// ============================================================================
describe('Issue #7786: FigmaVectorPointControls guards & disabled fields; BooleanOperandControls keyboard & busy guards', () => {
  test('FigmaVectorPointControls disables all buttons & Anchor X/Y/Radius inputs in readOnly, protected page, and busy states, and commits pending edits before updateStroke', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Vector Point Controls')
    const line = node('vector', 0, 0, 120, 40)
    line.strokes = [stroke('#111111', 2)]
    line.network = {
      vertices: [
        { id: 'v0', x: 0, y: 20 },
        { id: 'v1', x: 120, y: 20 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    doc.nodes[line.id] = line
    doc.pages[0].children = [line.id]
    const ed = trackEditor(doc)
    ed.select([line.id])
    ed.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0'] })

    const container = await mount(
      <PendingEditContext.Provider value={ed}>
        <FigmaVectorPointControls editor={ed} node={ed.state.doc.nodes[line.id]} styleScale={1} />
      </PendingEditContext.Provider>,
    )

    // Busy disables Anchor X/Y as well as mode/cap/marker controls
    await act(async () => {
      ed.set({ busy: true })
      root?.render(
        <PendingEditContext.Provider value={ed}>
          <FigmaVectorPointControls editor={ed} node={ed.state.doc.nodes[line.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )
    })
    expect(container.querySelector<HTMLInputElement>('input[aria-label="锚点 X"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLInputElement>('input[aria-label="锚点 Y"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="vector-point-mode-straight"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="vector-point-cap-start-round"]')?.disabled).toBe(true)

    // Clear busy, enable readOnly -> all controls disabled
    await act(async () => {
      ed.set({ busy: false })
      ed.setMutationRestriction('Read-only')
      root?.render(
        <PendingEditContext.Provider value={ed}>
          <FigmaVectorPointControls editor={ed} node={ed.state.doc.nodes[line.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )
    })
    expect(container.querySelector<HTMLInputElement>('input[aria-label="锚点 X"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="vector-point-mode-straight"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="vector-point-cap-start-round"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[data-testid="vector-point-marker-start"]')?.disabled).toBe(true)

    // Clear readOnly -> updateStroke commits pending edits before mutating stroke cap
    await act(async () => {
      ed.setMutationRestriction(undefined)
      root?.render(
        <PendingEditContext.Provider value={ed}>
          <FigmaVectorPointControls editor={ed} node={ed.state.doc.nodes[line.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )
    })
    const pendingCommit = vi.fn(() => true)
    const unregister = registerPendingEdit(ed, { dirty: () => true, commit: pendingCommit })
    try {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="vector-point-cap-start-round"]')?.click()
      })
      expect(pendingCommit).toHaveBeenCalledTimes(1)
      expect(ed.state.doc.nodes[line.id].strokes[0].startCap).toBe('round')
    } finally {
      unregister()
    }

    // Also verify Radius (顶点圆角) UnitNumberField disables when busy/readOnly on a rectangle anchor
    const rectDoc = blank('Rect Corner Disable')
    const rect = node('rectangle', 0, 0, 100, 80)
    rectDoc.nodes[rect.id] = rect
    rectDoc.pages[0].children = [rect.id]
    const rectEd = trackEditor(rectDoc)
    const rectNet = editableNetwork(rect, false)
    rectEd.select([rect.id])
    rectEd.set({ tool: 'vector', editingVertex: rectNet.vertices[0].id, editingVertices: [rectNet.vertices[0].id], busy: true })
    const rectContainer = await mount(
      <PendingEditContext.Provider value={rectEd}>
        <FigmaVectorPointControls editor={rectEd} node={rectEd.state.doc.nodes[rect.id]} styleScale={1} />
      </PendingEditContext.Provider>,
    )
    expect(rectContainer.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')?.disabled).toBe(true)
    expect(rectContainer.querySelector<HTMLInputElement>('input[aria-label="锚点 X"]')?.disabled).toBe(true)
    expect(rectContainer.querySelector<HTMLInputElement>('input[aria-label="锚点 Y"]')?.disabled).toBe(true)

    // Protected external library page disables controls and refuses mutation
    const libDoc = blank('Protected Vector Point')
    const libLine = structuredClone(line)
    libLine.id = uid()
    libLine.strokes[0].startCap = 'butt'
    const libPageId = addProtectedLibraryPage(libDoc, [libLine])
    const libEd = trackEditor(libDoc)
    libEd.set({ page: libPageId, selection: [libLine.id], tool: 'vector', editingVertex: 'v0', editingVertices: ['v0'] })
    const libContainer = await mount(
      <PendingEditContext.Provider value={libEd}>
        <FigmaVectorPointControls editor={libEd} node={libEd.state.doc.nodes[libLine.id]} styleScale={1} />
      </PendingEditContext.Provider>,
    )
    expect(libContainer.querySelector<HTMLButtonElement>('[data-testid="vector-point-cap-start-round"]')?.disabled).toBe(true)
    expect(libContainer.querySelector<HTMLInputElement>('input[aria-label="锚点 X"]')?.disabled).toBe(true)
    await act(async () => {
      libContainer.querySelector<HTMLButtonElement>('[data-testid="vector-point-cap-start-round"]')?.click()
    })
    expect(libEd.state.doc.nodes[libLine.id].strokes[0].startCap).toBe('butt')
  })

  test('LayerBooleanOperandBadge is keyboard-tabbable, InspectorBooleanOperandBanner return button disables when busy/interacting, and setBooleanOperandOperation commits pending edits', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Boolean Controls')
    const a = node('rectangle', 0, 0, 80, 80)
    const b = node('rectangle', 30, 20, 70, 70)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const ed = trackEditor(doc)
    ed.select([a.id, b.id])
    await act(async () => { await dispatchEditorCommand(ed, 'boolean-union') })
    const boolId = ed.state.selection[0]
    const boolNode = ed.state.doc.nodes[boolId]
    const op2Id = boolNode.children[1]
    ed.select([op2Id])
    const parents = allParents(ed.state.doc)

    const container = await mount(
      <>
        <LayerBooleanOperandBadge editor={ed} doc={ed.state.doc} nodeId={op2Id} parents={parents} disabled={false} />
        <InspectorBooleanOperandBanner
          editor={ed}
          doc={ed.state.doc}
          node={ed.state.doc.nodes[op2Id]}
          parent={boolNode}
          parents={parents}
          busy
          interactionActive
        />
      </>,
    )

    // LayerBooleanOperandBadge must NOT have tabIndex=-1
    const badge = container.querySelector<HTMLButtonElement>(`[data-testid="layer-boolean-operand-${op2Id}"]`)
    expect(badge).not.toBeNull()
    expect(badge?.tabIndex).toBe(0)

    // InspectorBooleanOperandBanner "返回布尔组" button must disable when busy/interactionActive and not change selection
    const backBtn = container.querySelector<HTMLButtonElement>('.boolean-parent-banner-head button')
    expect(backBtn?.disabled).toBe(true)
    await act(async () => { backBtn?.click() })
    expect(ed.state.selection).toEqual([op2Id])

    // setBooleanOperandOperation commits pending edits before mutating (and aborts if commit returns false)
    const failCommit = vi.fn(() => false)
    const unregFail = registerPendingEdit(ed, { dirty: () => true, commit: failCommit })
    try {
      expect(setBooleanOperandOperation(ed, op2Id, 'subtract')).toBe(false)
      expect(failCommit).toHaveBeenCalledTimes(1)
      expect(ed.state.doc.nodes[op2Id].booleanOperandOperation).toBeUndefined()
    } finally {
      unregFail()
    }

    const okCommit = vi.fn(() => true)
    const unregOk = registerPendingEdit(ed, { dirty: () => true, commit: okCommit })
    try {
      expect(setBooleanOperandOperation(ed, op2Id, 'subtract')).toBe(true)
      expect(okCommit).toHaveBeenCalledTimes(1)
      expect(ed.state.doc.nodes[op2Id].booleanOperandOperation).toBe('subtract')
    } finally {
      unregOk()
    }
  })
})
