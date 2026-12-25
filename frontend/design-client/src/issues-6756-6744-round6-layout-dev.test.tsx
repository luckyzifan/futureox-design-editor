// @vitest-environment jsdom
// Regression coverage for #6756 (Paste Replace & Cut instance prototype
// overrides + cross-kind scroll-to/set-visibility, Camera-Free zoom>16 hover &
// 5 canvas overlays lockstep pan, and change-to hybrid directional transition
// exiting-variant opacity) and #6744 (Sketch minimap & rotation origin cleanup
// on Figma switch, Sketch minimap clearance above .kernel-status, DevInspector
// keyframe spacing & .dev-unit-bar responsive wrapping).
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createClip } from './animation'
import { Canvas } from './Canvas'
import { insertInstance, stampKeys } from './components'
import { DevInspector } from './DevInspector'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { animation_plan_sample_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { encodeDocumentBinary } from './kernel/binfmt'
import { kernelLayout } from './kernel/picking'
import { blank, node, paint, type DesignDocument, type DesignNode } from './model'
import { initialPrototype, planBakedTransition, prototypeDocument, prototypeEvent, type Interaction } from './prototype'
import { buildChangeToBakeDocument } from './prototype-bake-document'
import { setPrototypeTab } from './prototype-chrome'
import { applyHybridDirectionalTransition } from './prototype-motion'
import { resetUiModeRuntime } from './ui-mode-switch-cleanup'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          view: props.view, preview: false, document: props.document, pageId: props.pageId,
          epoch: props.presentationEpoch ?? 1, width: props.width, height: props.height, pixelRatio: 1,
          managed: false, computeBackend: 'webgpu', grid: props.grid, checkerboard: props.checkerboard,
          pixelPreview: props.pixelPreview,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" data-view={`${props.view.x},${props.view.y},${props.view.zoom}`} />
    },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined
let frames: Map<number, FrameRequestCallback>
let frameId = 0
let originalRaf: typeof requestAnimationFrame
let originalCancelRaf: typeof cancelAnimationFrame
let originalResizeObserver: typeof ResizeObserver | undefined
let originalMatchMedia: typeof window.matchMedia | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  setPrototypeTab('design')
  document.body.innerHTML = ''
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
  frames = new Map()
  frameId = 0
  originalRaf = window.requestAnimationFrame
  originalCancelRaf = window.cancelAnimationFrame
  window.requestAnimationFrame = (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId }
  window.cancelAnimationFrame = (id: number) => { frames.delete(id) }
  originalResizeObserver = window.ResizeObserver
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  originalMatchMedia = window.matchMedia
  window.matchMedia = (() => ({ matches: false, media: '', onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() { return {} },
  } as DOMRect)
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  editor?.dispose()
  editor = undefined
  window.requestAnimationFrame = originalRaf
  window.cancelAnimationFrame = originalCancelRaf
  if (originalResizeObserver) window.ResizeObserver = originalResizeObserver
  if (originalMatchMedia) window.matchMedia = originalMatchMedia
  setPrototypeTab('design')
  interfacePreference.reset()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function settleFrames() {
  for (let round = 0; round < 6 && (frames.size || round === 0); round++) {
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
    if (!frames.size) break
    await act(async () => {
      for (const [id, fn] of [...frames]) {
        frames.delete(id)
        fn(performance.now())
      }
    })
  }
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
}

async function commitView(ed: Editor, view: { x: number; y: number; zoom: number }) {
  await act(async () => { ed.set({ view }) })
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
}

function readStyle(file: string) {
  return readFileSync(new URL(file, import.meta.url), 'utf8')
}

describe('#6756 Defect 1: Paste Replace & Cut with instance prototype overrides and cross-kind targets', () => {
  function instanceOverrideFixture(includeRootTable: boolean) {
    const doc = blank('Instance override replace')
    doc.schemaVersion = 39
    const master = node('frame', 0, 0, 80, 50)
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 5, 5, 30, 20)
    master.children = [child.id]
    const targetFrame = node('frame', 300, 0, 120, 100)
    const replacementFrame = node('frame', 500, 0, 120, 100)
    for (const n of [master, child, targetFrame, replacementFrame]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, targetFrame.id, replacementFrame.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 140, y: 0 })
    const events: Interaction[] = [{ trigger: 'click', actions: [{ kind: 'navigate', target: targetFrame.id }] }]
    doc.nodes[instId].instance!.overrides[child.id] = { prototypeInteractions: events }
    if (includeRootTable) doc.prototype = { interactions: {} }
    return { doc, instId, childId: child.id, targetFrame, replacementFrame }
  }

  test.each([false, true])('Paste Replace (frame -> frame) remaps instance prototype override (rootTable=%s)', (rootTable) => {
    const { doc, instId, childId, targetFrame, replacementFrame } = instanceOverrideFixture(rootTable)
    editor = new Editor(doc)
    editor.select([replacementFrame.id]); editor.copy()
    editor.select([targetFrame.id])
    const beforeBin = encodeDocumentBinary(editor.authoredDocument)
    editor.pasteToSelection(true)
    const [newId] = editor.state.selection
    expect(newId).toBeTruthy()
    expect(newId).not.toBe(targetFrame.id)
    expect(editor.authoredDocument.nodes[targetFrame.id]).toBeUndefined()
    expect(editor.authoredDocument.nodes[instId].instance?.overrides[childId]?.prototypeInteractions).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: newId }] },
    ])
    const afterBin = encodeDocumentBinary(editor.authoredDocument)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBin)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBin)
  })

  test('Cut enforces external prototype guard for component instance overrides', () => {
    const { doc, instId, childId, targetFrame } = instanceOverrideFixture(false)
    editor = new Editor(doc)
    editor.select([targetFrame.id])
    expect(() => editor!.exportClipboard(true)).toThrow(/原型/)
    expect(editor.authoredDocument.nodes[targetFrame.id]).toBeDefined()
    expect(editor.authoredDocument.nodes[instId].instance?.overrides[childId]?.prototypeInteractions).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: targetFrame.id }] },
    ])
  })

  test('cross-kind Paste Replace remaps scroll-to / set-visibility targets but rejects incompatible navigate replacement', () => {
    const doc = blank('Cross-kind replace')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 300, 300)
    const triggerBtn = node('rectangle', 10, 10, 40, 20)
    const oldRect = node('rectangle', 10, 100, 80, 40)
    screen.children = [triggerBtn.id, oldRect.id]
    const ellipse = node('ellipse', 400, 0, 80, 40)
    const navTarget = node('frame', 600, 0, 200, 200)
    for (const n of [screen, triggerBtn, oldRect, ellipse, navTarget]) doc.nodes[n.id] = n
    doc.pages[0].children = [screen.id, ellipse.id, navTarget.id]
    doc.prototype = {
      interactions: {
        [triggerBtn.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'scroll-to', target: oldRect.id },
            { kind: 'set-visibility', target: oldRect.id, value: false },
            { kind: 'navigate', target: navTarget.id },
          ],
        }],
      },
    }
    editor = new Editor(doc)

    // rectangle -> ellipse for scroll-to & set-visibility succeeds and remaps both targets.
    editor.select([ellipse.id]); editor.copy()
    editor.select([oldRect.id]); editor.pasteToSelection(true)
    const [newEllipseId] = editor.state.selection
    expect(editor.authoredDocument.nodes[newEllipseId]?.kind).toBe('ellipse')
    expect(editor.authoredDocument.prototype?.interactions[triggerBtn.id]?.[0].actions).toEqual([
      { kind: 'scroll-to', target: newEllipseId },
      { kind: 'set-visibility', target: newEllipseId, value: false },
      { kind: 'navigate', target: navTarget.id },
    ])

    // frame -> ellipse for navigate target must be rejected atomically!
    editor.select([ellipse.id]); editor.copy()
    editor.select([navTarget.id])
    const beforeNavBin = encodeDocumentBinary(editor.authoredDocument)
    editor.pasteToSelection(true)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeNavBin)
    expect(editor.authoredDocument.nodes[navTarget.id]).toBeDefined()
  })
})

describe('#6756 Defect 2: Camera-Free zoom>16 hover outline & 5 DOM overlays track same-zoom pan', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_DESIGN_CANVAS_CAMERA_FREE', '1')
  })

  test('zoom > 16 hover outline renders inside [data-canvas-camera-pan="screen"] and translates on pan', async () => {
    const doc = blank('High zoom hover')
    const box = node('rectangle', 10, 10, 40, 30)
    doc.nodes[box.id] = box; doc.pages[0].children = [box.id]
    editor = new Editor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 24 }, pixelGrid: false, snap: false, snapPixels: false })
    await act(async () => { root?.render(<Canvas editor={editor!} />) })
    await settleFrames()
    await act(async () => { editor!.hoverLayer(box.id, 'layers') })
    await settleFrames()

    const hoverOutline = mount!.querySelector<SVGElement>('[data-testid="canvas-hover-outline"]')
    expect(hoverOutline).not.toBeNull()
    const panGroup = hoverOutline!.closest<SVGGElement>('[data-canvas-camera-pan="screen"]')
    expect(panGroup).not.toBeNull()

    await commitView(editor, { x: 48, y: 24, zoom: 24 })
    expect(panGroup!.getAttribute('transform')).toBe('translate(48 24)')
  })

  test('MultiEditVariantsButton, text-link pill, Sketch back-to-parent, PrototypeInteractionPopover, and PrototypeWireLive track pan immediately', async () => {
    // 1. Figma text-link pill + MultiEditVariantsButton (via CanvasSelectionFloatingActions)
    const doc = blank('Floating overlays pan')
    doc.schemaVersion = 39
    const cs = node('frame', 20, 20, 200, 120); cs.componentSet = true
    const v1 = node('frame', 10, 10, 80, 60); v1.name = 'State=A'; v1.component = { variants: { State: 'A' }, properties: {} }
    const v2 = node('frame', 100, 10, 80, 60); v2.name = 'State=B'; v2.component = { variants: { State: 'B' }, properties: {} }
    const linkText = node('text', 300, 40, 120, 24); linkText.text = 'Docs'
    linkText.textRuns = [{ start: 0, end: 4, link: 'https://example.com' }]
    cs.children = [v1.id, v2.id]
    for (const n of [cs, v1, v2, linkText]) doc.nodes[n.id] = n
    doc.pages[0].children = [cs.id, linkText.id]
    stampKeys(doc, v1.id); stampKeys(doc, v2.id)
    editor = new Editor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 2 }, pixelGrid: false, snap: false, snapPixels: false })
    editor.select([linkText.id])
    await act(async () => { root?.render(<Canvas editor={editor!} />) })
    await settleFrames()

    const linkPillBefore = mount!.querySelector<HTMLElement>('[data-testid="canvas-text-link-pill"]')?.style.transform
    expect(linkPillBefore).toBeTruthy()
    await commitView(editor, { x: 50, y: 30, zoom: 2 })
    const linkPillAfter = mount!.querySelector<HTMLElement>('[data-testid="canvas-text-link-pill"]')?.style.transform
    expect(linkPillAfter).not.toBe(linkPillBefore)

    // MultiEditVariantsButton on variant component inside componentSet
    await settleFrames()
    await act(async () => { editor!.select([v1.id]); editor!.set({ view: { x: 0, y: 0, zoom: 2 } }) })
    await settleFrames()
    const multiEditBefore = mount!.querySelector<HTMLElement>('.canvas-multi-edit-variants')?.style.transform
    expect(multiEditBefore).toBeTruthy()
    await commitView(editor, { x: 60, y: 20, zoom: 2 })
    const multiEditAfter = mount!.querySelector<HTMLElement>('.canvas-multi-edit-variants')?.style.transform
    expect(multiEditAfter).not.toBe(multiEditBefore)

    // 2. Sketch canvas-back-to-parent + Sketch PrototypeWireLive (sketchDesignWire)
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      editor!.set({ view: { x: 0, y: 0, zoom: 2 } })
    })
    const instId = insertInstance(doc, v1.id, doc.pages[0].id, { x: 40, y: 200 })
    const sketchDoc = structuredClone(doc)
    const childInsideComp = node('rectangle', 5, 5, 20, 20)
    sketchDoc.nodes[childInsideComp.id] = childInsideComp
    sketchDoc.nodes[v1.id].children = [childInsideComp.id]
    const f1 = node('frame', 0, 320, 120, 100)
    const f2 = node('frame', 240, 320, 120, 100)
    sketchDoc.nodes[f1.id] = f1; sketchDoc.nodes[f2.id] = f2
    sketchDoc.pages[0].children.push(f1.id, f2.id)
    sketchDoc.prototype = { interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }] } }
    await act(async () => {
      editor!.load(sketchDoc)
      editor!.set({ view: { x: 0, y: 0, zoom: 2 }, pixelGrid: false, snap: false, snapPixels: false })
      editor!.select([childInsideComp.id])
    })
    await settleFrames()
    expect(instId).toBeTruthy()
    const backBefore = mount!.querySelector<HTMLElement>('[data-testid="canvas-back-to-parent"]')?.style.transform
    expect(backBefore).toBeTruthy()
    await commitView(editor, { x: 40, y: 25, zoom: 2 })
    const backAfter = mount!.querySelector<HTMLElement>('[data-testid="canvas-back-to-parent"]')?.style.transform
    expect(backAfter).not.toBe(backBefore)

    // Sketch design-mode prototype wire (`sketchDesignWire`) moves immediately on pan
    await settleFrames()
    await act(async () => { editor!.select([f1.id]); editor!.set({ view: { x: 0, y: 0, zoom: 2 } }) })
    await settleFrames()
    const wireLayer = () => mount!.querySelector<HTMLElement>('.prototype-wire-layer')
    const wireHtmlBefore = wireLayer()?.innerHTML
    expect(wireHtmlBefore).toBeTruthy()
    await commitView(editor, { x: 70, y: 15, zoom: 2 })
    expect(wireLayer()?.innerHTML).not.toBe(wireHtmlBefore)

    // 3. Figma CanvasPrototypeInteractionPopover tracks same-zoom pan immediately
    await settleFrames()
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
      setPrototypeTab('prototype')
      editor!.set({ view: { x: 0, y: 0, zoom: 1 } })
      editor!.select([f1.id])
    })
    await settleFrames()
    const wireHitPath = mount!.querySelector<SVGPathElement>('[data-testid="prototype-link"] path')
    expect(wireHitPath).not.toBeNull()
    await act(async () => {
      wireHitPath!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 180, clientY: 370 }))
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    const popover = () => mount!.querySelector<HTMLElement>('[data-testid="prototype-interaction-popover"]')
    expect(popover()).not.toBeNull()
    const popoverStyleBefore = popover()!.style.transform || `${popover()!.style.left}:${popover()!.style.top}`
    await commitView(editor, { x: 55, y: 25, zoom: 1 })
    const popoverStyleAfter = popover()!.style.transform || `${popover()!.style.left}:${popover()!.style.top}`
    expect(popoverStyleAfter).not.toBe(popoverStyleBefore)
  })
})

describe('#6756 Defect 3: change-to hybrid directional transition restores exiting variant opacity to 1.0', () => {
  test.each(['push-left', 'move-out-left', 'slide-out-left'] as const)(
    'change-to with %s + Smart Animate keeps exiting variant at full opacity (not 0.5)',
    (style) => {
      const doc = blank(`change-to-${style}`)
      doc.schemaVersion = 39
      const cs = node('frame', 0, 0, 320, 200); cs.componentSet = true
      const vA = node('frame', 10, 10, 120, 80); vA.name = 'State=A'; vA.component = { variants: { State: 'A' }, properties: {} }
      const sharedA = node('rectangle', 10, 10, 40, 20); sharedA.name = 'Shared'
      const oldOnly = node('rectangle', 60, 10, 40, 20); oldOnly.name = 'OldOnly'; oldOnly.opacity = 1
      vA.children = [sharedA.id, oldOnly.id]

      const vB = node('frame', 160, 10, 120, 80); vB.name = 'State=B'; vB.component = { variants: { State: 'B' }, properties: {} }
      const sharedB = node('rectangle', 20, 30, 40, 20); sharedB.name = 'Shared'
      const newOnly = node('rectangle', 60, 40, 40, 20); newOnly.name = 'NewOnly'; newOnly.opacity = 1
      vB.children = [sharedB.id, newOnly.id]
      cs.children = [vA.id, vB.id]

      const screen = node('frame', 400, 0, 200, 200); screen.name = 'Screen'
      for (const n of [cs, vA, sharedA, oldOnly, vB, sharedB, newOnly, screen]) doc.nodes[n.id] = n
      doc.pages[0].children = [cs.id, screen.id]
      stampKeys(doc, vA.id); stampKeys(doc, vB.id)
      const instId = insertInstance(doc, vA.id, doc.pages[0].id, { x: 20, y: 20 }, screen.id)
      doc.nodes[instId].name = 'CardInstance'
      doc.prototype = {
        startNode: screen.id,
        interactions: {
          [vA.id]: [{
            trigger: 'click',
            actions: [{
              kind: 'change-to', target: vB.id, transitionShouldSmartAnimate: true, durationMs: 300,
            }],
          }],
        },
      }

      const start = initialPrototype(doc, screen.id)
      const next = prototypeEvent(doc, start, instId, 'click', {
        trigger: 'click',
        actions: [{
          kind: 'change-to', target: vB.id, transitionStyle: style,
          transitionShouldSmartAnimate: true, durationMs: 300,
        }],
      })
      expect(next.changeToTransition?.root).toBe(screen.id)
      expect(next.transition).toBeDefined()

      const settled = kernelLayout(prototypeDocument(doc, next))
      const beforeDoc = kernelLayout(prototypeDocument(doc, { ...next, instanceStates: next.changeToTransition?.fromStates }))
      const built = buildChangeToBakeDocument(settled, beforeDoc, screen.id)!
      expect(built).toBeDefined()
      const bakeJson = serializeDocumentJson(built.document)
      const bakeTransition = planBakedTransition(bakeJson, built.fromRootId, screen.id)!
      expect(bakeTransition).toBeDefined()
      expect(bakeTransition.dissolveStart.length).toBeGreaterThan(0)

      const rawMid = parseDocumentJson(animation_plan_sample_json(bakeJson, built.fromRootId, screen.id, 0.5)) as DesignDocument
      const hybrid = applyHybridDirectionalTransition(rawMid, built.document, bakeTransition, style, 0.5)
      for (const exitingId of bakeTransition.dissolveStart) {
        expect(built.document.nodes[exitingId]).toBeDefined()
        expect(settled.nodes[exitingId]).toBeUndefined()
        expect(rawMid.nodes[exitingId].opacity).toBeCloseTo(0.5, 2)
        expect(hybrid.nodes[exitingId].opacity).toBeCloseTo(1, 3)
      }
    },
  )
})

describe('#6744 Dual-layout overview/pivot cleanup, Sketch minimap clearance, DevInspector spacing & unit bar', () => {
  test('Sketch overview minimap (Ctrl+M) and rotation origin crosshair (Alt+R) clear cleanly on switch to Figma', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Dual layout overlay leak')
    const box = node('rectangle', 40, 40, 100, 80)
    doc.nodes[box.id] = box; doc.pages[0].children = [box.id]
    editor = new Editor(doc)
    editor.select([box.id])
    await act(async () => { root?.render(<Canvas editor={editor!} />) })
    await settleFrames()

    const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
    const overviewChord = isMac ? { key: 'm', code: 'KeyM', ctrlKey: true } : { key: 'm', code: 'KeyM', altKey: true }
    const pivotChord = isMac ? { key: 'r', code: 'KeyR', ctrlKey: true, metaKey: true } : { key: 'r', code: 'KeyR', altKey: true, shiftKey: true }
    const canvas = mount!.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvas.focus()
    await act(async () => {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { ...overviewChord, bubbles: true, cancelable: true }))
      canvas.dispatchEvent(new KeyboardEvent('keydown', { ...pivotChord, bubbles: true, cancelable: true }))
    })
    await settleFrames()
    expect(editor.state.showOverview).toBe(true)
    expect(mount!.querySelector('[data-testid="canvas-overview"]')).not.toBeNull()
    expect(editor.selectionPivot?.visible).toBe(true)
    expect(mount!.querySelector('[data-testid="rotation-origin"]')).not.toBeNull()

    // Switching to Figma layout clears both overview minimap and rotation origin.
    await act(async () => {
      interfacePreference.set({ uiMode: 'figma' })
      resetUiModeRuntime(editor!, 'figma')
    })
    await settleFrames()
    expect(editor.state.showOverview).toBe(false)
    expect(mount!.querySelector('[data-testid="canvas-overview"]')).toBeNull()
    expect(editor.selectionPivot).toBeNull()
    expect(mount!.querySelector('[data-testid="rotation-origin"]')).toBeNull()

    // Overview chord remains blocked in Figma layout.
    await act(async () => {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { ...overviewChord, bubbles: true, cancelable: true }))
    })
    expect(editor.state.showOverview).toBe(false)
  })

  test('Sketch overview CSS clears .kernel-status and DevInspector fixes keyframe spacing + .dev-unit-bar wrapping', async () => {
    const styles = readStyle('./styles.css')
    expect(styles).toMatch(/\.editor-shell\[data-ui-mode="sketch"\] \.canvas-overview \{[^}]*bottom:\s*calc\(112px \+ var\(--editor-bottom-chrome, 0px\)\)/)

    const chromeCss = readStyle('./chrome-polish.css')
    expect(chromeCss).toMatch(/\.dev-inspector > \.dev-unit-bar \{[^}]*flex-wrap:\s*wrap;/)
    expect(chromeCss).toMatch(/\.dev-inspector \.dev-unit-bar label \{[^}]*min-width:\s*0;/)
    expect(chromeCss).toMatch(/\.dev-inspector \.dev-motion-keyframe \{[^}]*display:\s*flex;[^}]*gap:\s*8px;/)

    const doc = blank('Dev motion spacing')
    doc.schemaVersion = 40
    const box = node('rectangle', 0, 0, 80, 60); box.name = 'UnlockedBox'
    doc.nodes[box.id] = box; doc.pages[0].children = [box.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id], false, 'en')
    clip.name = 'Slide'
    clip.durationMs = 1000
    clip.tracks[0].keyframes[0].easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
    clip.tracks[0].keyframes[1].timeMs = 1000
    clip.tracks[0].keyframes[1].easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
    doc.animations = [clip]
    editor = new Editor(doc)
    editor.select([box.id])
    await act(async () => {
      root?.render(
        <DevInspector editor={editor!} document={editor!.state.doc} page={editor!.state.page}
          selection={[box.id]} locale="en" syntax="css" onSyntaxChange={() => {}} />,
      )
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })

    const keyframes = [...mount!.querySelectorAll<HTMLElement>('[data-testid="dev-motion-keyframe"]')]
    expect(keyframes).toHaveLength(2)
    expect(keyframes[0].textContent).toBe('0 ms cubic-bezier(0.42, 0, 0.58, 1)')
    expect(keyframes[1].textContent).toBe('1000 ms cubic-bezier(0.42, 0, 0.58, 1)')
    expect(keyframes[0].textContent).not.toContain('mscubic-bezier')
  })
})
