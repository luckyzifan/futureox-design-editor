// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasGuides } from './CanvasGuides'
import { createCanvasGuideIndex } from './canvas-guide-index'
import { layoutGridSnapTargets, placedSmartGuides, smartGuideTargets } from './canvas-smart-guides'
import type { Drag } from './canvas-types'
import { snapDevMeasurePoint } from './dev-measures'
import { Editor } from './engine'
import { setFigmaDevMode } from './figma-dev-mode'
import { allParents, scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { MeshGradientEditor } from './MeshGradientEditor'
import { defaultMeshGradient } from './mesh-gradient'
import { blank, defaultPatternTile, node, paint, stroke, uid, type DesignDocument, type Matrix, type Paint } from './model'
import { PaintEditor } from './PaintEditor'
import { appendCopiedPaintRow, copyPaintRow, resetPaintRowClipboard } from './paint-row-clipboard'
import {
  cancelPatternSourcePick,
  isValidPatternSource,
  isValidPatternSourceInDoc,
  patternSourceCandidates,
  patternSourcePickSession,
  requestPatternSourcePick,
} from './pattern-source-picker'
import { PendingEditContext } from './pending-edit-context'
import { PrototypeVideoLayer } from './PrototypeVideoLayer'
import { defaultShaderDefinition } from './shader-model'
import { initialSketchGrids, writeSketchGrid } from './sketch-canvas-grids'
import { geometrySnapCandidates, nearestGeometrySnap } from './snap-to-geometry'
import * as localVideoFill from './local-video-fill'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | null = null
let root: Root | null = null
const editors: Editor[] = []

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function makePointer(type: string, init: Record<string, unknown> = {}) {
  const Base = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  const event = new Base(type, { bubbles: true, cancelable: true, ...init }) as PointerEvent
  for (const [key, value] of Object.entries(init)) {
    if ((event as unknown as Record<string, unknown>)[key] !== value) {
      Object.defineProperty(event, key, { value, configurable: true })
    }
  }
  return event
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  interfacePreference.reset()
  setFigmaDevMode(false)
  cancelPatternSourcePick()
  resetPaintRowClipboard()
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  host?.remove()
  host = null
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  setFigmaDevMode(false)
  cancelPatternSourcePick()
  resetPaintRowClipboard()
  vi.restoreAllMocks()
})

describe('#6568 Pattern, Video, and Mesh Gradient Fill Defects', () => {
  test('converting pattern or shader fill to video fill clears residual sourceNodeId and shader fields', async () => {
    vi.spyOn(localVideoFill, 'readLocalVideoFill').mockResolvedValue({
      video: 'data:video/mp4;base64,AAAA',
      image: 'data:image/png;base64,BBBB',
      width: 320,
      height: 180,
    })

    for (const initialPaint of [
      { ...paint('#ff0000', 'pattern'), sourceNodeId: 'src-node', tile: defaultPatternTile() } as Paint,
      { ...paint('#00ff00', 'shader'), shader: defaultShaderDefinition('shader-1') } as Paint,
    ]) {
      const doc = blank('Video conversion #6568')
      const rect = node('rectangle', 0, 0, 120, 80)
      rect.fills = [initialPaint]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      const editor = track(new Editor(doc))
      editor.select([rect.id])

      let updated: Paint | null = null
      await act(async () => {
        root?.render(
          <PendingEditContext.Provider value={editor}>
            <PaintEditor
              editor={editor}
              nodeId={rect.id}
              value={initialPaint}
              maxImagePixels={16_777_216}
              onChange={next => { updated = next }}
            />
          </PendingEditContext.Provider>,
        )
      })

      const input = host?.querySelector<HTMLInputElement>('input[aria-label="选择视频"]')
      expect(input).not.toBeNull()
      const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' })
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      await act(async () => {
        input?.dispatchEvent(new Event('change', { bubbles: true }))
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(updated).not.toBeNull()
      expect(updated!.kind).toBe('image')
      expect(updated!.video).toBe('data:video/mp4;base64,AAAA')
      expect(updated!.image).toBe('data:image/png;base64,BBBB')
      expect(updated!.sourceNodeId).toBeUndefined()
      expect(updated!.shader).toBeUndefined()
      expect(updated!.tile).toBeUndefined()
      expect(updated!.mesh).toBeUndefined()
      expect(updated!.adjust).toBeUndefined()
      expect(updated!.transform).toBeUndefined()
    }
  })

  test('detects subtree and ancestor indirect pattern cycles and blocks clipboard paste self/indirect cycles', () => {
    const doc = blank('Pattern cycles #6568')
    const page = doc.pages[0]

    // Subtree indirect cycle: C -> FrameF (contains B) -> C
    const frameF = node('frame', 0, 0, 200, 200)
    const childB = node('rectangle', 10, 10, 60, 60)
    const rectC = node('rectangle', 240, 0, 80, 80)
    childB.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: rectC.id, tile: defaultPatternTile() }]
    frameF.children = [childB.id]

    // Ancestor indirect cycle: D (inside FrameP) -> RectX -> FrameP
    const frameP = node('frame', 0, 240, 200, 200)
    const childD = node('rectangle', 10, 10, 60, 60)
    const rectX = node('rectangle', 240, 240, 80, 80)
    rectX.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: frameP.id, tile: defaultPatternTile() }]
    frameP.children = [childD.id]

    // Valid independent sibling (negative control)
    const validSibling = node('rectangle', 400, 0, 80, 80)

    for (const item of [frameF, childB, rectC, frameP, childD, rectX, validSibling]) {
      doc.nodes[item.id] = item
    }
    page.children = [frameF.id, rectC.id, frameP.id, rectX.id, validSibling.id]
    const editor = track(new Editor(doc))

    // Subtree cycle blocked
    expect(isValidPatternSource(editor, rectC.id, frameF.id)).toBe(false)
    expect(isValidPatternSourceInDoc(doc, rectC.id, frameF.id)).toBe(false)
    expect(patternSourceCandidates(editor, rectC.id).some(c => c.node.id === frameF.id)).toBe(false)

    // Ancestor cycle blocked
    expect(isValidPatternSource(editor, childD.id, rectX.id)).toBe(false)
    expect(isValidPatternSourceInDoc(doc, childD.id, rectX.id)).toBe(false)
    expect(patternSourceCandidates(editor, childD.id).some(c => c.node.id === rectX.id)).toBe(false)

    // Valid sibling allowed
    expect(isValidPatternSource(editor, rectC.id, validSibling.id)).toBe(true)
    expect(isValidPatternSource(editor, childD.id, validSibling.id)).toBe(true)

    // Clipboard paste self-cycle stripped for both fills and strokes
    copyPaintRow('fills', { ...paint('#ffffff', 'pattern'), sourceNodeId: validSibling.id, tile: defaultPatternTile() })
    const selfIndex = appendCopiedPaintRow(validSibling, 'fills', true, doc)
    expect(selfIndex).not.toBeNull()
    expect(validSibling.fills[selfIndex!].sourceNodeId).toBeUndefined()

    copyPaintRow('strokes', { ...stroke('#ffffff', 2), paint: { ...paint('#ffffff', 'pattern'), sourceNodeId: validSibling.id, tile: defaultPatternTile() } })
    const selfStrokeIndex = appendCopiedPaintRow(validSibling, 'strokes', true, doc)
    expect(selfStrokeIndex).not.toBeNull()
    expect(validSibling.strokes[selfStrokeIndex!].paint.sourceNodeId).toBeUndefined()

    // Clipboard paste indirect cycle stripped when doc is supplied
    copyPaintRow('fills', { ...paint('#ffffff', 'pattern'), sourceNodeId: frameF.id, tile: defaultPatternTile() })
    const cycleFillIndex = appendCopiedPaintRow(rectC, 'fills', true, doc)
    expect(cycleFillIndex).not.toBeNull()
    expect(rectC.fills[cycleFillIndex!].sourceNodeId).toBeUndefined()

    // Clipboard paste to unrelated valid target preserves sourceNodeId
    const unrelated = node('rectangle', 520, 0, 80, 80)
    doc.nodes[unrelated.id] = unrelated
    page.children.push(unrelated.id)
    copyPaintRow('fills', { ...paint('#ffffff', 'pattern'), sourceNodeId: validSibling.id, tile: defaultPatternTile() })
    const okIndex = appendCopiedPaintRow(unrelated, 'fills', true, doc)
    expect(okIndex).not.toBeNull()
    expect(unrelated.fills[okIndex!].sourceNodeId).toBe(validSibling.id)
  })

  test('PatternFillControls cancels its active pick session when unmounting or switching layer', async () => {
    const doc = blank('Pattern pick unmount #6568')
    const a = node('rectangle', 0, 0, 80, 80)
    const b = node('rectangle', 120, 0, 80, 80)
    const patA = { ...paint('#ffffff', 'pattern'), tile: defaultPatternTile() }
    a.fills = [patA]
    b.fills = [paint('#0000ff')]
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = track(new Editor(doc))
    editor.select([a.id])

    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <PaintEditor editor={editor} nodeId={a.id} value={patA} maxImagePixels={16_777_216} onChange={() => {}} />
        </PendingEditContext.Provider>,
      )
    })

    const pickButton = host?.querySelector<HTMLButtonElement>('[data-testid="pattern-select-source"]')
    expect(pickButton).not.toBeNull()
    await act(async () => { pickButton?.click() })
    expect(patternSourcePickSession()?.ownerNodeId).toBe(a.id)
    expect(patternSourcePickSession()?.paintId).toBe(patA.id)

    // Switching to another layer unmounts PatternFillControls -> cancels pick session
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <PaintEditor editor={editor} nodeId={b.id} value={b.fills[0]} maxImagePixels={16_777_216} onChange={() => {}} />
        </PendingEditContext.Provider>,
      )
    })
    expect(patternSourcePickSession()).toBeNull()

    // Unrelated pick session for a different layer is NOT cancelled by unmounting b
    requestPatternSourcePick({ editor, ownerNodeId: a.id, paintId: patA.id, onPick: () => {} })
    await act(async () => { root?.render(<div />) })
    expect(patternSourcePickSession()?.ownerNodeId).toBe(a.id)
  })

  test('MeshGradientEditor ignores right-click and cancels vertex drags on Escape, window blur, and lostpointercapture', async () => {
    const doc = blank('Mesh editor #6568')
    const rect = node('rectangle', 0, 0, 120, 120)
    const initialMesh = defaultMeshGradient()
    rect.fills = [{ ...paint('#4f46e5', 'mesh'), mesh: initialMesh }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    const changes: ReturnType<typeof defaultMeshGradient>[] = []
    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const fill = state.doc.nodes[rect.id].fills[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <MeshGradientEditor
            editor={editor}
            nodeId={rect.id}
            paintId={fill.id}
            mesh={fill.mesh ?? initialMesh}
            onChange={next => {
              changes.push(next)
              editor.updateProperties([rect.id], target => {
                if (target.fills[0]) target.fills[0] = { ...target.fills[0], mesh: next }
              }, '调整网格渐变')
            }}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root?.render(<Harness />) })
    const pad = host?.querySelector<HTMLElement>('[data-testid="mesh-gradient-pad"]')!
    pad.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
    const vertex = host?.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')!
    const initialX = initialMesh.points[0].x

    // 1. Right-click must not initiate a drag
    await act(async () => {
      vertex.dispatchEvent(makePointer('pointerdown', { button: 2, isPrimary: true, pointerId: 1, clientX: 0, clientY: 0 }))
      pad.dispatchEvent(makePointer('pointermove', { pointerId: 1, isPrimary: true, clientX: 50, clientY: 50 }))
      pad.dispatchEvent(makePointer('pointerup', { pointerId: 1, isPrimary: true, clientX: 50, clientY: 50 }))
    })
    expect(changes).toHaveLength(0)
    expect(editor.authoredDocument.nodes[rect.id].fills[0].mesh?.points[0].x).toBe(initialX)

    // 2. Escape cancels an active drag without committing
    await act(async () => {
      vertex.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 2, clientX: 0, clientY: 0 }))
      pad.dispatchEvent(makePointer('pointermove', { pointerId: 2, isPrimary: true, clientX: 40, clientY: 40 }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      pad.dispatchEvent(makePointer('pointerup', { pointerId: 2, isPrimary: true, clientX: 40, clientY: 40 }))
    })
    expect(changes).toHaveLength(0)
    expect(editor.authoredDocument.nodes[rect.id].fills[0].mesh?.points[0].x).toBe(initialX)

    // 3. Window blur cancels an active drag
    await act(async () => {
      vertex.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 3, clientX: 0, clientY: 0 }))
      pad.dispatchEvent(makePointer('pointermove', { pointerId: 3, isPrimary: true, clientX: 45, clientY: 45 }))
      window.dispatchEvent(new Event('blur'))
      pad.dispatchEvent(makePointer('pointerup', { pointerId: 3, isPrimary: true, clientX: 45, clientY: 45 }))
    })
    expect(changes).toHaveLength(0)

    // 4. lostpointercapture cancels an active drag
    await act(async () => {
      vertex.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 4, clientX: 0, clientY: 0 }))
      pad.dispatchEvent(makePointer('pointermove', { pointerId: 4, isPrimary: true, clientX: 45, clientY: 45 }))
      pad.dispatchEvent(makePointer('lostpointercapture', { pointerId: 4, isPrimary: true }))
      pad.dispatchEvent(makePointer('pointerup', { pointerId: 4, isPrimary: true, clientX: 45, clientY: 45 }))
    })
    expect(changes).toHaveLength(0)

    // 5. Positive control: normal primary left-drag commits
    await act(async () => {
      vertex.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 5, clientX: 0, clientY: 0 }))
      pad.dispatchEvent(makePointer('pointermove', { pointerId: 5, isPrimary: true, clientX: 35, clientY: 25 }))
      pad.dispatchEvent(makePointer('pointerup', { pointerId: 5, isPrimary: true, clientX: 35, clientY: 25 }))
    })
    expect(changes).toHaveLength(1)
    expect(editor.authoredDocument.nodes[rect.id].fills[0].mesh?.points[0].x).toBeCloseTo(0.35, 2)
  })

  test('PrototypeVideoLayer respects trimStart when native looping video wraps to 0 without trimEnd', async () => {
    const synced: Array<{ currentTime?: number; playing?: boolean; ended?: boolean }> = []
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

    await act(async () => {
      root?.render(
        <PrototypeVideoLayer
          nodeId="vid-1"
          src="blob:http://localhost/test-video-6568"
          settings={{ autoplay: true, loop: true, muted: true, trimStart: 3.5 }}
          width={320}
          height={180}
          transform="matrix(1, 0, 0, 1, 0, 0)"
          opacity={1}
          radii={[0, 0, 0, 0]}
          onRuntimeSync={(_id, patch) => synced.push(patch)}
        />,
      )
    })

    const video = host?.querySelector<HTMLVideoElement>('[data-testid="prototype-video-vid-1"]')!
    expect(video).not.toBeNull()
    Object.defineProperty(video, 'duration', { value: 10, configurable: true })

    // Simulate native <video loop> wrapping back to 0.01s
    video.currentTime = 0.01
    await act(async () => {
      video.dispatchEvent(new Event('timeupdate'))
    })
    expect(video.currentTime).toBeCloseTo(3.5, 2)
    expect(synced.at(-1)?.currentTime).toBeCloseTo(3.5, 2)

    // Simulate ended event with loop + trimStart
    playSpy.mockClear()
    video.currentTime = 10
    await act(async () => {
      video.dispatchEvent(new Event('ended'))
    })
    expect(video.currentTime).toBeCloseTo(3.5, 2)
    expect(playSpy).toHaveBeenCalled()
  })
})

describe('#6572 Snapping, Ruler Guides, and Clipped-Child Pollution', () => {
  test('infinite page guides and Sketch page grids clamp guide spans to moving box and emit zero 499px target gaps', () => {
    const doc = blank('Infinite page guide #6572')
    const page = doc.pages[0]
    doc.schemaVersion = 12
    page.guides = [{ id: uid(), axis: 'x', position: 100 }]
    const moving = node('rectangle', 98, 500, 50, 50)
    doc.nodes[moving.id] = moving
    page.children = [moving.id]

    const editor = track(new Editor(doc))
    editor.set({ rulers: true, showAuthoredLayout: false })
    const entries = scene(editor.state.doc, editor.state.page)
    const drag = { kind: 'move', ids: [moving.id], originalIds: [moving.id] } as unknown as Drag
    const guideIndex = createCanvasGuideIndex(editor, entries, drag, 'sketch')
    try {
      const snapped = guideIndex.index?.snap({ x: 98, y: 500, width: 50, height: 50 }, 5)
      expect(snapped?.dx).toBe(2)
      expect(snapped?.guides[0]).toEqual({ axis: 'x', position: 100, start: 500, end: 550 })
      const placed = placedSmartGuides(snapped, { x: 100, y: 500, width: 50, height: 50 }, { x: true, y: false }, true)
      expect(placed.x).toEqual({ axis: 'x', position: 100, start: 500, end: 550 })
      expect(placed.distances).toBeUndefined()
    } finally {
      guideIndex.index?.free()
    }
  })

  test('hidden Sketch default page layout grid does not cause phantom snapping when a visible frame configures sketchLayout', () => {
    const doc = blank('Hidden default page layout #6572')
    const page = doc.pages[0]
    const frame = node('frame', 0, 0, 320, 240)
    const moving = node('rectangle', 948, 500, 50, 50)
    doc.nodes[frame.id] = frame
    doc.nodes[moving.id] = moving
    page.children = [frame.id, moving.id]

    writeSketchGrid(doc, frame.id, 'layout', {
      ...initialSketchGrids.layout,
      totalWidth: 280,
      offset: 20,
      columns: 2,
      gutterWidth: 20,
      outsideGutter: false,
      rowsEnabled: false,
    })

    // Default page layout must be suppressed because a visible frame has its own Sketch layout.
    expect(layoutGridSnapTargets(doc, [page.id])).toEqual([])

    const editor = track(new Editor(doc))
    editor.set({ showAuthoredLayout: true })
    const entries = scene(editor.state.doc, editor.state.page)
    const drag = { kind: 'move', ids: [moving.id], originalIds: [moving.id] } as unknown as Drag
    const guideIndex = createCanvasGuideIndex(editor, entries, drag, 'sketch')
    try {
      const snapped = guideIndex.index?.snap({ x: 948, y: 500, width: 50, height: 50 }, 5)
      expect(snapped?.dx).toBe(0)
      expect(snapped?.guides[0]).toBeNull()
    } finally {
      guideIndex.index?.free()
    }
  })

  test('CanvasGuides blocks Dev Mode mutations, avoids rotated frame AABB corners, and handles singular frames without throwing', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const doc = blank('CanvasGuides #6572')
    const page = doc.pages[0]
    doc.schemaVersion = 12
    const existingGuideId = uid()
    page.guides = [{ id: existingGuideId, axis: 'x', position: 40 }]

    // 45-degree rotated 100x100 frame centered around (200, 200)
    const angle = Math.PI / 4
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    const rotatedFrame = node('frame', 0, 0, 100, 100)
    rotatedFrame.transform = [c, s, -s, c, 200, 130] as Matrix

    doc.nodes[rotatedFrame.id] = rotatedFrame
    page.children = [rotatedFrame.id]

    const editor = track(new Editor(doc))
    editor.set({ rulers: true })

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const entries = scene(state.doc, state.page)
      return (
        <CanvasGuides
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 600, height: 600 }}
          entries={entries}
          intercept={() => false}
        />
      )
    }

    await act(async () => { root?.render(<Harness />) })
    const layer = host?.querySelector<HTMLElement>('.canvas-guide-layer')!
    layer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 600, right: 600, bottom: 600, x: 0, y: 0, toJSON: () => ({}) })
    const vRuler = host?.querySelector<HTMLElement>('[data-testid="vertical-ruler"]')!
    const origin = host?.querySelector<HTMLElement>('[data-testid="ruler-origin"]')!
    for (const el of [layer, vRuler, origin]) {
      el.setPointerCapture = () => {}
      el.releasePointerCapture = () => {}
    }

    // 1. Dev Mode blocks ruler guide creation and origin drag cleanly
    await act(async () => { setFigmaDevMode(true) })
    const beforeDevDoc = editor.state.doc
    await act(async () => {
      vRuler.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 10, clientX: 10, clientY: 150 }))
      layer.dispatchEvent(makePointer('pointermove', { pointerId: 10, isPrimary: true, clientX: 120, clientY: 150 }))
      layer.dispatchEvent(makePointer('pointerup', { pointerId: 10, isPrimary: true, clientX: 120, clientY: 150 }))
    })
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.doc).toBe(beforeDevDoc)
    expect(editor.state.doc.pages[0].guides).toHaveLength(1)

    await act(async () => {
      origin.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 11, clientX: 5, clientY: 5 }))
      layer.dispatchEvent(makePointer('pointermove', { pointerId: 11, isPrimary: true, clientX: 80, clientY: 80 }))
      layer.dispatchEvent(makePointer('pointerup', { pointerId: 11, isPrimary: true, clientX: 80, clientY: 80 }))
    })
    expect(editor.interactionActive).toBe(false)

    // 2. Exit Dev Mode -> drag to rotated frame's world AABB top-left corner (outside rotated local box)
    await act(async () => { setFigmaDevMode(false) })
    const rotatedEntry = scene(editor.state.doc, editor.state.page).find(e => e.id === rotatedFrame.id)!
    const cornerX = rotatedEntry.bounds.x + 2
    const cornerY = rotatedEntry.bounds.y + 2
    await act(async () => {
      vRuler.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 12, clientX: 10, clientY: cornerY }))
      layer.dispatchEvent(makePointer('pointermove', { pointerId: 12, isPrimary: true, clientX: cornerX, clientY: cornerY }))
      layer.dispatchEvent(makePointer('pointerup', { pointerId: 12, isPrimary: true, clientX: cornerX, clientY: cornerY }))
    })
    // Must belong to page, NOT rotatedFrame with negative local coordinates
    expect(editor.state.doc.nodes[rotatedFrame.id].guides ?? []).toHaveLength(0)
    expect(editor.state.doc.pages[0].guides?.length).toBe(2)

    // Positive control: dragging to the center of the rotated frame attaches a valid local guide
    const centerX = rotatedEntry.bounds.x + rotatedEntry.bounds.width / 2
    const centerY = rotatedEntry.bounds.y + rotatedEntry.bounds.height / 2
    await act(async () => {
      vRuler.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 13, clientX: 10, clientY: centerY }))
      layer.dispatchEvent(makePointer('pointermove', { pointerId: 13, isPrimary: true, clientX: centerX, clientY: centerY }))
      layer.dispatchEvent(makePointer('pointerup', { pointerId: 13, isPrimary: true, clientX: centerX, clientY: centerY }))
    })
    const rotatedGuides = editor.state.doc.nodes[rotatedFrame.id].guides ?? []
    expect(rotatedGuides).toHaveLength(1)
    expect(rotatedGuides[0].position).toBeGreaterThanOrEqual(0)
    expect(rotatedGuides[0].position).toBeLessThanOrEqual(100)

    // 3. Singular frame (det === 0) must not throw during drag
    const singularDoc = blank('Singular CanvasGuides #6572')
    const singularFrame = node('frame', 0, 0, 100, 100)
    singularFrame.transform = [0, 0, 0, 1, 50, 50] as Matrix
    singularDoc.nodes[singularFrame.id] = singularFrame
    singularDoc.pages[0].children = [singularFrame.id]
    const singularEditor = track(new Editor(singularDoc))
    singularEditor.set({ rulers: true })

    await act(async () => {
      root?.render(
        <CanvasGuides
          editor={singularEditor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 600, height: 600 }}
          entries={scene(singularEditor.state.doc, singularEditor.state.page)}
          intercept={() => false}
        />,
      )
    })
    const singularLayer = host?.querySelector<HTMLElement>('.canvas-guide-layer')!
    singularLayer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 600, right: 600, bottom: 600, x: 0, y: 0, toJSON: () => ({}) })
    const singularVRuler = host?.querySelector<HTMLElement>('[data-testid="vertical-ruler"]')!
    singularLayer.setPointerCapture = () => {}
    singularVRuler.setPointerCapture = () => {}
    expect(() => {
      act(() => {
        singularVRuler.dispatchEvent(makePointer('pointerdown', { button: 0, isPrimary: true, pointerId: 14, clientX: 10, clientY: 70 }))
        singularLayer.dispatchEvent(makePointer('pointermove', { pointerId: 14, isPrimary: true, clientX: 50, clientY: 70 }))
        singularLayer.dispatchEvent(makePointer('pointerup', { pointerId: 14, isPrimary: true, clientX: 50, clientY: 70 }))
      })
    }).not.toThrow()
    expect(singularEditor.state.doc.nodes[singularFrame.id].guides ?? []).toHaveLength(0)
  })

  test('clip: true clipped-out children are excluded from Smart Guides, Snap-to-Geometry, and Dev Measure snapping', () => {
    const doc = blank('Clipped children snap #6572')
    const page = doc.pages[0]

    const clipFrame = node('frame', 0, 0, 100, 100)
    clipFrame.clip = true
    const hiddenChild = node('rectangle', 400, 0, 50, 50)
    const visibleChild = node('rectangle', 20, 20, 30, 30)
    clipFrame.children = [hiddenChild.id, visibleChild.id]

    const moving = node('rectangle', 348, 0, 50, 50)
    doc.nodes[clipFrame.id] = clipFrame
    doc.nodes[hiddenChild.id] = hiddenChild
    doc.nodes[visibleChild.id] = visibleChild
    doc.nodes[moving.id] = moving
    page.children = [clipFrame.id, moving.id]

    const entries = scene(doc, page.id)
    const parents = allParents(doc)

    // System 1: Smart Guides
    const targets = smartGuideTargets(entries, [moving.id], [moving.id], false, false, doc)
    expect(targets.siblings.some(box => Math.abs(box.x - 400) < 1e-6)).toBe(false)
    expect(targets.siblings.some(box => Math.abs(box.x - 20) < 1e-6)).toBe(true)

    const editor = track(new Editor(doc))
    const drag = { kind: 'move', ids: [moving.id], originalIds: [moving.id] } as unknown as Drag
    const guideIndex = createCanvasGuideIndex(editor, entries, drag, 'figma')
    try {
      const snapped = guideIndex.index?.snap({ x: 348, y: 0, width: 50, height: 50 }, 5)
      expect(snapped?.dx).toBe(0)
      expect(snapped?.guides[0]).toBeNull()
    } finally {
      guideIndex.index?.free()
    }

    // System 2: Snap-to-Geometry
    const candidates = geometrySnapCandidates(doc, page.id, moving.id, parents)
    expect(candidates.some(c => Math.abs(c.point.x - 400) < 1e-6)).toBe(false)
    expect(candidates.some(c => Math.abs(c.point.x - 20) < 1e-6 && Math.abs(c.point.y - 20) < 1e-6)).toBe(true)
    expect(nearestGeometrySnap({ doc, pageId: page.id, parents, excludeId: moving.id, point: { x: 398, y: 2 }, radius: 6 })).toBeNull()
    expect(nearestGeometrySnap({ doc, pageId: page.id, parents, excludeId: moving.id, point: { x: 22, y: 22 }, radius: 6 })?.point).toEqual({ x: 20, y: 20 })

    // System 3: Dev Mode Measure
    const measureEntries = entries.filter(e => e.id !== moving.id)
    expect(snapDevMeasurePoint({ x: 398, y: 2 }, measureEntries, 8, doc)).toEqual({ x: 398, y: 2 })
    expect(snapDevMeasurePoint({ x: 19, y: 19 }, measureEntries, 8, doc)).toEqual({ x: 20, y: 20 })
    expect(snapDevMeasurePoint({ x: 22, y: 22 }, measureEntries, 8, doc)).toEqual({ x: 20, y: 22 })
  })
})
