// Regression tests for #6599, #6600, and #6604 (unit + Canvas + PageList + QuadTransform).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasQuadTransform } from './CanvasQuadTransform'
import { ColorEditSession } from './color-edit-session'
import { Editor } from './engine'
import { bindExportSelectedRequest } from './export-request'
import { setFigmaDevMode } from './figma-dev-mode'
import { apply, around, multiply, rotate, worldMatrix } from './geometry'
import {
  clearPlaceImageQueue,
  closeImageCrop,
  commitImageCropEdit,
  enqueuePlaceImages,
  imageCropSnapshot,
  placeImageSnapshot,
  previewImageCrop,
  requestImageCrop,
} from './image-editing'
import { interfacePreference } from './interface-preference'
import { closeLayerFind, layerFindSnapshot, requestLayerFind } from './layer-find-session'
import { applyInterfaceLayoutShortcut } from './layout-shortcut'
import { HomeCanvasGate } from './LocalHome'
import { blank, node, paint, stroke, uid, type DesignDocument, type Matrix } from './model'
import { multiEditVariantsStatus, toggleMultiEditVariants } from './multi-edit-variants'
import { duplicatePagesAtomic } from './page-batch-commands'
import { PageList } from './PageList'
import {
  cancelQuadTransform,
  endQuadTransform,
  finishQuadDrag,
  moveQuadCorner,
  quadTransformSnapshot,
  requestQuadTransform,
} from './quad-transform-session'
import { shortcutPreference } from './shortcut-preference'
import { installDom, installTestGlobals } from './test-dom'
import { reconcileUiModeTool, resetHomeCanvasSessions, resetUiModeRuntime } from './ui-mode-switch-cleanup'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>')
})
bootstrap.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
let frames: Map<number, FrameRequestCallback>
let frameId: number

function track(doc: DesignDocument = blank('Regression')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage', 'SVGElement',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  frames = new Map()
  frameId = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  setFigmaDevMode(false)
  closeImageCrop()
  clearPlaceImageQueue()
  closeLayerFind(false)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const editor of editors) {
    if (quadTransformSnapshot()) cancelQuadTransform(editor)
  }
  closeImageCrop()
  clearPlaceImageQueue()
  closeLayerFind(false)
  setFigmaDevMode(false)
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element, pointerId = 7) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

async function runFrames() {
  await act(async () => {
    for (const [id, fn] of [...frames]) {
      frames.delete(id)
      fn(performance.now())
    }
  })
}

describe('#6599 — layout switch settles valid ColorEditSession instead of cancelling', () => {
  test('resetUiModeRuntime, reconcileUiModeTool, and layout shortcut commit valid dirty ColorEditSession and block invalid draft on shortcut', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Color layout switch')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.fills = [paint('#818cf8')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(doc)
    editor.select([rect.id])

    const target = { kind: 'solid-fill' as const, nodeId: rect.id, fillId: rect.fills[0].id, fillIndex: 0 }
    const session = ColorEditSession.open(editor, target)
    expect(session).not.toBeNull()
    expect(session?.update({ color: '#00ff00' })).toBe('preview')
    expect(editor.interactionActive).toBe(true)

    resetUiModeRuntime(editor, 'sketch')
    reconcileUiModeTool(editor, 'sketch')

    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#00ff00')
    expect(editor.authoredDocument.nodes[rect.id].fills[0].color).toBe('#00ff00')
    expect(editor.interactionActive).toBe(false)
    expect(editor.propertyPreviewActive).toBe(false)
    expect(editor.canUndo).toBe(true)
    expect(session?.active).toBe(false)

    // Layout shortcut commits a valid dirty ColorEditSession instead of cancelling it.
    interfacePreference.set({ uiMode: 'sketch' })
    const session2 = ColorEditSession.open(editor, target)
    expect(session2?.update({ color: '#ff3366' })).toBe('preview')
    const toFigma = new dom.window.KeyboardEvent('keydown', {
      key: 'f', code: 'KeyF', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true,
    })
    expect(applyInterfaceLayoutShortcut(toFigma, editor)).toBe(true)
    expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#ff3366')
    expect(editor.interactionActive).toBe(false)

    // Invalid draft blocks layout shortcut with notification instead of silently discarding user input.
    const invalid = ColorEditSession.open(editor, target)
    expect(invalid?.update({ color: '#notacolor' })).toBe('blocked')
    const toSketch = new dom.window.KeyboardEvent('keydown', {
      key: 'l', code: 'KeyL', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true,
    })
    expect(applyInterfaceLayoutShortcut(toSketch, editor)).toBe(false)
    expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
    expect(editor.propertyPreviewActive).toBe(true)
    expect(invalid?.active).toBe(true)
    invalid?.cancel()
  })
})

describe('#6600 — cross-page, tab load, Home, Dev Mode, and layout state isolation', () => {
  test('Defect 1: switchPage clears vector tool/vertices/handle/commentDraft/renamingLayer and load clears renamingLayer', () => {
    const doc = blank('MultiPage')
    const page1 = doc.pages[0].id
    const page2 = uid()
    const vec = node('vector', 10, 10, 100, 100)
    vec.network = {
      fillRule: 'nonzero',
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 100 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: 25, y: 0 }, c2: { x: 75, y: 100 } }],
    }
    const page2Rect = node('rectangle', 20, 20, 80, 60)
    doc.nodes[vec.id] = vec
    doc.nodes[page2Rect.id] = page2Rect
    doc.pages[0].children = [vec.id]
    doc.pages.push({ id: page2, name: 'Page 2', children: [page2Rect.id], background: '#eeeff3' })

    const editor = track(doc)
    editor.select([vec.id])
    editor.set({
      tool: 'vector',
      editingVertex: 'v0',
      editingVertices: ['v0', 'v1'],
      editingHandle: { nodeId: vec.id, edgeId: 'e0', control: 'c1' },
      commentSelection: 'thread-1',
      commentDraft: { position: { x: 20, y: 30 }, nodeId: vec.id, pageId: page1, kind: 'comment' },
      renamingLayer: vec.id,
    })

    expect(editor.switchPage(page2)).toBe(true)
    expect(editor.state.page).toBe(page2)
    expect(editor.state.tool).toBe('select')
    expect(editor.state.editingVertex).toBeNull()
    expect(editor.state.editingVertices).toEqual([])
    expect(editor.state.editingHandle).toBeNull()
    expect(editor.state.commentSelection).toBeUndefined()
    expect(editor.state.commentDraft).toBeUndefined()
    expect(editor.state.renamingLayer).toBeNull()

    // Editor.load across tabs clears renamingLayer.
    editor.set({ renamingLayer: page2Rect.id })
    expect(editor.state.renamingLayer).toBe(page2Rect.id)
    const doc2 = blank('Second Tab')
    expect(editor.load(doc2)).toBe(true)
    expect(editor.state.renamingLayer).toBeNull()
  })

  test('Defect 2: QuadTransform clears on switchPage without reviving ghost handles and never hijacks LocalHome Enter', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Quad page isolation')
    const page1 = doc.pages[0].id
    const page2 = uid()
    const rect = node('rectangle', 20, 30, 100, 100)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    doc.pages.push({ id: page2, name: 'Page 2', children: [], background: '#eeeff3' })

    const editor = track(doc)
    editor.select([rect.id])
    expect(requestQuadTransform(editor)).toBe(true)
    moveQuadCorner(editor, 0, { x: 40, y: 30 })
    finishQuadDrag(editor)
    expect(quadTransformSnapshot()).not.toBeNull()
    expect(editor.interactionActive).toBe(true)

    expect(editor.switchPage(page2)).toBe(true)
    expect(quadTransformSnapshot()).toBeNull()
    expect(editor.interactionActive).toBe(false)

    // Returning to Page 1 must NOT revive ghost quad handles; node was rolled back.
    expect(editor.switchPage(page1)).toBe(true)
    expect(quadTransformSnapshot()).toBeNull()
    expect(editor.state.doc.nodes[rect.id].transform).toEqual([1, 0, 0, 1, 20, 30])

    // Unstarted QuadTransform + HomeCanvasGate keeping CanvasQuadTransform mounted must not hijack LocalHome Enter.
    expect(requestQuadTransform(editor)).toBe(true)
    let homeBtnSawEnter = false
    await act(async () => {
      root.render(
        <div>
          <section className="local-home">
            <button type="button" data-testid="home-btn" onKeyDown={e => { if (e.key === 'Enter') homeBtnSawEnter = true }}>
              New Design
            </button>
          </section>
          <HomeCanvasGate home={false}>
            <CanvasQuadTransform editor={editor} view={{ x: 0, y: 0, zoom: 1 }} />
          </HomeCanvasGate>
        </div>,
      )
    })
    const homeBtn = mount.querySelector<HTMLButtonElement>('[data-testid="home-btn"]')!
    const enterEvent = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    await act(async () => { homeBtn.dispatchEvent(enterEvent) })
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(homeBtnSawEnter).toBe(true)

    // resetHomeCanvasSessions closes QuadTransform and LayerFind cleanly.
    requestLayerFind(null)
    expect(layerFindSnapshot()).toBeGreaterThan(0)
    await act(async () => { resetHomeCanvasSessions(editor) })
    expect(quadTransformSnapshot()).toBeNull()
    expect(layerFindSnapshot()).toBe(0)
  })

  test('Defect 3: ImageCrop closes on switchPage, selection change, and layout switch without rolling back committed crop on Esc', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Crop page isolation')
    const page1 = doc.pages[0].id
    const page2 = uid()
    const img = node('rectangle', 20, 20, 200, 120)
    img.fills = [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }]
    const other = node('rectangle', 260, 20, 80, 80)
    doc.nodes[img.id] = img
    doc.nodes[other.id] = other
    doc.pages[0].children = [img.id, other.id]
    doc.pages.push({ id: page2, name: 'Page 2', children: [], background: '#eeeff3' })

    const editor = track(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    editor.select([img.id])
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    const paintId = img.fills[0].id
    const committedTransform: Matrix = [0.8, 0, 0, 0.8, 0.1, 0.1]
    await act(async () => {
      expect(requestImageCrop(editor, img.id, paintId)).toBe(true)
      expect(previewImageCrop(editor, img.id, paintId, committedTransform)).toBe(true)
      expect(commitImageCropEdit(editor)).toBe(true)
    })
    expect(editor.state.doc.nodes[img.id].fills[0].transform).toEqual(committedTransform)
    expect(imageCropSnapshot()).not.toBeNull()

    // Switch Page 1 -> Page 2 closes ImageCrop cleanly and preserves committed crop.
    await act(async () => { expect(editor.switchPage(page2)).toBe(true) })
    expect(imageCropSnapshot()).toBeNull()

    // Returning to Page 1 restores selection but must NOT revive ImageCrop or let Esc roll back the crop.
    await act(async () => { expect(editor.switchPage(page1)).toBe(true) })
    expect(editor.state.selection).toEqual([img.id])
    expect(imageCropSnapshot()).toBeNull()
    await act(async () => {
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[img.id].fills[0].transform).toEqual(committedTransform)

    // Selection change closes ImageCrop cleanly without rolling back committed crop.
    await act(async () => {
      editor.select([img.id])
      expect(requestImageCrop(editor, img.id, paintId)).toBe(true)
    })
    expect(imageCropSnapshot()).not.toBeNull()
    await act(async () => { editor.select([other.id]) })
    expect(imageCropSnapshot()).toBeNull()
    await act(async () => { editor.select([img.id]) })
    expect(imageCropSnapshot()).toBeNull()

    // Layout switch clears both imageCropSnapshot and placeImageQueue.
    await act(async () => { expect(requestImageCrop(editor, img.id, paintId)).toBe(true) })
    expect(imageCropSnapshot()).not.toBeNull()
    await act(async () => { resetUiModeRuntime(editor, 'sketch') })
    expect(imageCropSnapshot()).toBeNull()

    await act(async () => {
      expect(enqueuePlaceImages(editor, [{ uri: PNG_1X1, width: 100, height: 100, name: 'photo.png' }])).toBe(true)
    })
    expect(placeImageSnapshot().items).toHaveLength(1)
    await act(async () => { resetUiModeRuntime(editor, 'figma') })
    expect(placeImageSnapshot().items).toHaveLength(0)
  })

  test('Defect 4: PageList in Figma Dev Mode executes read-only copy-link and export-page while blocking mutations', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    setFigmaDevMode(true)
    const doc = blank('DevMode Pages')
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(doc)
    const onRename = vi.fn()
    const onCopyPageLink = vi.fn()
    const exportRequests: string[] = []
    const unbindExport = bindExportSelectedRequest(editor, scope => exportRequests.push(scope))
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    try {
      await act(async () => {
        root.render(
          <PageList
            editor={editor}
            onRename={onRename}
            defaultExpanded
            pageLink={page => `futureox://doc/page/${page.id}`}
            onCopyPageLink={onCopyPageLink}
          />,
        )
      })
      const openMenu = async () => {
        const row = mount.querySelector<HTMLElement>('.page-row button.page')!
        await act(async () => {
          row.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
        })
      }

      await openMenu()
      const copyBtn = document.querySelector<HTMLButtonElement>('[data-page-menu-action="copy-link"]')!
      expect(copyBtn.disabled).toBe(false)
      await act(async () => { copyBtn.click(); await Promise.resolve() })
      expect(onCopyPageLink).toHaveBeenCalledTimes(1)
      expect(writeText).toHaveBeenCalledWith(`futureox://doc/page/${doc.pages[0].id}`)

      await openMenu()
      const exportBtn = document.querySelector<HTMLButtonElement>('[data-page-menu-action="export-page"]')!
      expect(exportBtn.disabled).toBe(false)
      await act(async () => { exportBtn.click() })
      expect(exportRequests).toEqual(['page'])

      // Mutating commands remain disabled & blocked in Dev Mode.
      await openMenu()
      const renameBtn = document.querySelector<HTMLButtonElement>('[data-page-menu-action="rename"]')!
      expect(renameBtn.disabled).toBe(true)
      expect(onRename).not.toHaveBeenCalled()
    } finally {
      unbindExport()
    }
  })

  test('Defect 5: renamePage honors admitPageMutation, duplicatePagesAtomic records afterPage for redo, and Figma->Sketch clears vector/cut + multiEditVariants', () => {
    const doc = blank('Page sync')
    const p1 = doc.pages[0].id
    const p2 = uid()
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    doc.pages.push({ id: p2, name: 'Page 2', children: [], background: '#eeeff3' })
    const editor = track(doc)

    // renamePage must be blocked while a drag gesture is active, never folded into its rollback.
    editor.begin('移动图层')
    editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 50, 50] } })
    editor.renamePage('Should Not Apply', p1)
    expect(editor.state.doc.pages[0].name).not.toBe('Should Not Apply')
    editor.cancel()
    expect(editor.state.doc.pages[0].name).not.toBe('Should Not Apply')

    // duplicatePagesAtomic in Sketch mode records afterPage so Undo -> Redo lands on the duplicated page.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    expect(duplicatePagesAtomic(editor, [p1, p2], 'sketch')).toBe(true)
    const duplicatedTarget = editor.state.page
    expect(duplicatedTarget).not.toBe(p1)
    expect(duplicatedTarget).not.toBe(p2)
    editor.undo()
    expect(editor.state.page).toBe(p1)
    editor.redo()
    expect(editor.state.page).toBe(duplicatedTarget)

    // Figma -> Sketch empty selection resets vector/cut to select and clears multiEditVariants session.
    const compDoc = blank('Variants')
    const set = node('frame', 0, 0, 300, 120)
    set.componentSet = true
    const vA = node('frame', 10, 10, 80, 40)
    vA.component = { variants: { State: 'A' }, properties: {} }
    const vB = node('frame', 110, 10, 80, 40)
    vB.component = { variants: { State: 'B' }, properties: {} }
    set.children = [vA.id, vB.id]
    compDoc.nodes = { [set.id]: set, [vA.id]: vA, [vB.id]: vB }
    compDoc.pages[0].children = [set.id]
    const ed2 = track(compDoc)
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    ed2.select([set.id])
    expect(toggleMultiEditVariants(ed2)).toBe(true)
    expect(multiEditVariantsStatus(ed2).active).toBe(true)

    resetUiModeRuntime(ed2, 'sketch')
    expect(multiEditVariantsStatus(ed2).active).toBe(false)

    ed2.select([])
    ed2.set({ tool: 'vector' })
    reconcileUiModeTool(ed2, 'sketch')
    expect(ed2.state.tool).toBe('select')

    ed2.set({ tool: 'cut' })
    reconcileUiModeTool(ed2, 'sketch')
    expect(ed2.state.tool).toBe('select')
  })
})

describe('#6604 — cross-parent QuadTransform math, canvas drag isolation, and handle blur/lostpointercapture cleanup', () => {
  test('Defect 1: cross-parent multi-select QuadTransform uses parent world inverse (no teleport, preserves rotation & scale)', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Cross-parent quad')
    const frame = node('frame', 200, 100, 260, 220)
    const child = node('rectangle', 40, 50, 100, 100)
    const rootRect = node('rectangle', 500, 200, 100, 100)
    frame.children = [child.id]
    doc.nodes = { [frame.id]: frame, [child.id]: child, [rootRect.id]: rootRect }
    doc.pages[0].children = [frame.id, rootRect.id]

    const editor = track(doc)
    editor.select([child.id, rootRect.id])
    expect(requestQuadTransform(editor)).toBe(true)
    const initialSnap = quadTransformSnapshot()!
    // Nudge top-left corner by +1px in X.
    moveQuadCorner(editor, 0, { x: initialSnap.corners[0].x + 1, y: initialSnap.corners[0].y })

    const afterChild = editor.state.doc.nodes[child.id]
    const afterRoot = editor.state.doc.nodes[rootRect.id]
    const childWorldOrigin = apply(worldMatrix(editor.state.doc, child.id), { x: 0, y: 0 })
    const rootWorldOrigin = apply(worldMatrix(editor.state.doc, rootRect.id), { x: 0, y: 0 })

    // Must move by ~1px, NOT teleport to (0,0)!
    expect(childWorldOrigin.x).toBeCloseTo(241, 1)
    expect(childWorldOrigin.y).toBeCloseTo(150, 1)
    expect(afterChild.transform[4]).toBeCloseTo(41, 1)
    expect(afterChild.transform[5]).toBeCloseTo(50, 1)
    expect(rootWorldOrigin.x).toBeCloseTo(500, 0)
    expect(rootWorldOrigin.y).toBeCloseTo(200, 0)
    expect(afterRoot.transform[4]).toBeCloseTo(500, 0)
    expect(afterRoot.transform[5]).toBeCloseTo(200, 0)
    cancelQuadTransform(editor)

    // Verify rotated + scaled child inside a rotated parent also preserves its rotation & scale on 0px / 1px nudge.
    const posedDoc = blank('Posed cross-parent')
    const rotatedFrame = node('frame', 150, 80, 300, 300)
    rotatedFrame.transform = multiply([1, 0, 0, 1, 150, 80], around({ x: 150, y: 150 }, rotate(20)))
    const posedChild = node('rectangle', 0, 0, 80, 60)
    posedChild.transform = multiply([1, 0, 0, 1, 60, 70], multiply(rotate(30), [1.5, 0, 0, 1.25, 0, 0]))
    const peer = node('rectangle', 520, 180, 90, 70)
    rotatedFrame.children = [posedChild.id]
    posedDoc.nodes = { [rotatedFrame.id]: rotatedFrame, [posedChild.id]: posedChild, [peer.id]: peer }
    posedDoc.pages[0].children = [rotatedFrame.id, peer.id]

    const ed2 = track(posedDoc)
    const beforeLocal = [...ed2.state.doc.nodes[posedChild.id].transform]
    ed2.select([posedChild.id, peer.id])
    expect(requestQuadTransform(ed2)).toBe(true)
    const snap2 = quadTransformSnapshot()!
    moveQuadCorner(ed2, 0, { x: snap2.corners[0].x, y: snap2.corners[0].y })
    const afterLocal = ed2.state.doc.nodes[posedChild.id].transform
    for (let i = 0; i < 6; i++) {
      expect(afterLocal[i]).toBeCloseTo(beforeLocal[i], 5)
    }
    endQuadTransform(ed2)
  })

  test('Defect 2A: canvas pointerdown/drag and pan cannot hijack active QuadTransform transaction or break Esc rollback', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    shortcutPreference.set('sketch-like')
    const doc = blank('Quad canvas isolation')
    const rect = node('rectangle', 100, 100, 100, 100)
    rect.fills = [paint('#0d99ff')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = track(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    editor.select([rect.id])
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => { expect(requestQuadTransform(editor)).toBe(true) })
    const handle0 = mount.querySelector<SVGElement>('[data-testid="quad-transform-handle-0"]')!
    expect(handle0).not.toBeNull()

    // Drag corner handle 0 and release — transaction stays open awaiting Enter or Esc.
    await act(async () => pointer('pointerdown', 100, 100, { buttons: 1 }, handle0))
    await act(async () => pointer('pointermove', 130, 120, { buttons: 1 }, handle0))
    await act(async () => pointer('pointerup', 130, 120, { buttons: 0 }, handle0))
    expect(editor.interactionActive).toBe(true)
    expect(editor.canUndo).toBe(false)
    const transformedMatrix = [...editor.state.doc.nodes[rect.id].transform]
    expect(transformedMatrix).not.toEqual([1, 0, 0, 1, 100, 100])

    // Click and drag on the layer body / canvas background must NOT hijack or commit the QuadTransform transaction.
    await act(async () => pointer('pointerdown', 150, 150, { buttons: 1 }, canvasHost))
    await act(async () => pointer('pointermove', 240, 240, { buttons: 1 }, canvasHost))
    await runFrames()
    await act(async () => pointer('pointerup', 240, 240, { buttons: 0 }, canvasHost))
    expect(editor.interactionActive).toBe(true)
    expect(editor.canUndo).toBe(false)
    expect(quadTransformSnapshot()).not.toBeNull()
    expect(editor.state.doc.nodes[rect.id].transform).toEqual(transformedMatrix)

    // Middle-button pan during QuadTransform also must NOT commit the QuadTransform transaction.
    await act(async () => pointer('pointerdown', 300, 300, { button: 1, buttons: 4 }, canvasHost))
    await act(async () => pointer('pointermove', 340, 320, { button: 1, buttons: 4 }, canvasHost))
    await runFrames()
    await act(async () => pointer('pointerup', 340, 320, { button: 1, buttons: 0 }, canvasHost))
    expect(editor.interactionActive).toBe(true)
    expect(editor.canUndo).toBe(false)

    // Pressing Esc cleanly rolls back the entire QuadTransform with zero undo history.
    await act(async () => {
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(quadTransformSnapshot()).toBeNull()
    expect(editor.interactionActive).toBe(false)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc.nodes[rect.id].transform).toEqual([1, 0, 0, 1, 100, 100])
  })

  test('Defect 2B: QuadTransform handles stop dragging on lostpointercapture and window blur (no sticky hover drag)', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Quad blur cleanup')
    const rect = node('rectangle', 100, 100, 100, 100)
    rect.fills = [paint('#0d99ff')]
    rect.strokes = [stroke('#111827', 1)]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = track(doc)
    editor.select([rect.id])
    await act(async () => {
      expect(requestQuadTransform(editor)).toBe(true)
      root.render(<CanvasQuadTransform editor={editor} view={{ x: 0, y: 0, zoom: 1 }} />)
    })

    const handle0 = mount.querySelector<SVGElement>('[data-testid="quad-transform-handle-0"]')!
    await act(async () => pointer('pointerdown', 100, 100, { buttons: 1 }, handle0))
    await act(async () => pointer('pointermove', 120, 110, { buttons: 1 }, handle0))
    const afterDrag = [...editor.state.doc.nodes[rect.id].transform]
    expect(afterDrag).not.toEqual([1, 0, 0, 1, 100, 100])

    // Dispatch lostpointercapture + window blur, then hover move with buttons = 0.
    await act(async () => {
      const lost = new dom.window.Event('lostpointercapture', { bubbles: true })
      Object.defineProperty(lost, 'pointerId', { value: 7 })
      handle0.dispatchEvent(lost)
      window.dispatchEvent(new dom.window.Event('blur'))
    })
    await act(async () => pointer('pointermove', 180, 160, { buttons: 0 }, handle0))
    expect(editor.state.doc.nodes[rect.id].transform).toEqual(afterDrag)

    // Also test window.blur alone on an edge handle.
    const edge0 = mount.querySelector<SVGElement>('[data-testid="quad-transform-edge-handle-0"]')!
    await act(async () => pointer('pointerdown', 150, 100, { buttons: 1 }, edge0))
    await act(async () => pointer('pointermove', 150, 85, { buttons: 1 }, edge0))
    const afterEdgeDrag = [...editor.state.doc.nodes[rect.id].transform]
    expect(afterEdgeDrag).not.toEqual(afterDrag)
    await act(async () => { window.dispatchEvent(new dom.window.Event('blur')) })
    await act(async () => pointer('pointermove', 150, 20, { buttons: 0 }, edge0))
    expect(editor.state.doc.nodes[rect.id].transform).toEqual(afterEdgeDrag)
  })
})

test('#7739 quad corner follows live modifiers and exits on read-only transition',async()=>{
  interfacePreference.set({uiMode:'sketch'})
  const doc = blank('Perspective')
  const rect = node('rectangle',100,100,100,100)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = track(doc)
  editor.select([rect.id])
  const show = () => root.render(<CanvasQuadTransform editor={editor} view={{x:0,y:0,zoom:1}}/>)
  await act(async()=>{ expect(requestQuadTransform(editor)).toBe(true);show() })
  const handle=mount.querySelector<SVGElement>('[data-testid="quad-transform-handle-0"]')!
  const opposite={...quadTransformSnapshot()!.corners[2]}
  await act(async()=>{
    pointer('pointerdown',100,100,{buttons:1,metaKey:true},handle)
    pointer('pointermove',110,110,{buttons:1,metaKey:true},handle)
  })
  expect(quadTransformSnapshot()?.corners[2]).toEqual(opposite)
  await act(async()=>{
    pointer('pointermove',120,120,{buttons:1},handle)
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',isComposing:true}))
  })
  expect(quadTransformSnapshot()).not.toBeNull()
  expect(quadTransformSnapshot()?.corners[2]).not.toEqual(opposite)
  for (const key of ['altKey', 'shiftKey', 'ctrlKey', 'metaKey']) {
    await act(async () => { window.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape', [key]:true})) })
    expect(quadTransformSnapshot()).not.toBeNull()
  }
  editor.setMutationRestriction('Viewer')
  await act(async()=>show())
  expect(quadTransformSnapshot()).toBeNull()
  expect(editor.interactionActive).toBe(false)
})
