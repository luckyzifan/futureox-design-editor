import { afterEach, describe, expect, test } from 'vitest'
import { pose, type AnimationClip } from './animation'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { insertKeyboardPlacedNode, keyboardPlacedNode } from './keyboard-placement'
import { blank, defaultLayout, defaultSizing, node, paint, stroke, uid, validateDocument, type DesignNode } from './model'
import { nestedPrototypeView } from './prototype-nested-scroll'
import { defaultRepeat } from './repeat-transforms'
import { editSketchCorners } from './sketch-corner-commands'
import { changeSketchContainerType, convertPageGroupsToFrames } from './sketch-container-commands'
import { bindSketchDetachPrompt, detachSketchSymbols } from './sketch-detach'
import { colorPlan, replaceDocumentColors } from './sketch-find-color'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { swapSelectionPaints } from './sketch-paint-commands'
import {
  canOpenSelectionPath,
  canRemoveSketchScissorsSegment,
  deleteSketchInteriorAnchor,
  openSelectionPath,
  orderedPathContour,
  removeSketchScissorsSegment,
  sketchPathAction,
} from './sketch-path-commands'
import { applyAssetTextStyle, editAssetStyles } from './sketch-shared-style'
import { sizeSelectionToFill } from './sketch-sizing-commands'
import { applySketchTextStyle } from './sketch-text-style'
import { linkTextPathToSource } from './text-path-link'
import { sanitizeDocumentColorsForUnmanaged } from './unmanaged-colors'
import { editablePointCorners, pointNetworkPatch, setEditablePointCorners, setEditablePointSmoothings } from './vector-point-corners'
import { vectorVertexKey } from './vector-vertex-key'
import { canEditCanvasWidthStroke, prepareCanvasWidthStrokePick, startCanvasWidthToolDrag } from './width-tool-hit'
import { convertFigmaContainerType } from './figma-container-commands'

afterEach(() => {
  interfacePreference.reset()
})

function makeClip(pageId: string, tracks: AnimationClip['tracks']): AnimationClip {
  return {
    id: uid(),
    name: 'Clip 1',
    pageId,
    durationMs: 1000,
    delayMs: 0,
    repeat: 'once',
    tracks,
  }
}

describe('#7283 keyboard placement mask chain, Sketch text style Shift+X override, and Shift+W width tool guards', () => {
  test('insertKeyboardPlacedNode breaks an open sibling mask chain inside a target frame', () => {
    const doc = blank('Masked Frame')
    const frame = node('frame', 0, 0, 420, 320)
    frame.name = 'MaskedBoard'
    const maskCircle = node('ellipse', 24, 24, 96, 96)
    maskCircle.mask = true
    maskCircle.maskType = 'shape'
    const clippedRect = node('rectangle', 24, 24, 96, 96)
    clippedRect.fills = [paint('#3b82f6')]
    frame.children = [maskCircle.id, clippedRect.id]

    const cleanFrame = node('frame', 500, 0, 300, 300)
    const plainChild = node('rectangle', 10, 10, 40, 40)
    cleanFrame.children = [plainChild.id]

    doc.nodes = {
      [frame.id]: frame,
      [maskCircle.id]: maskCircle,
      [clippedRect.id]: clippedRect,
      [cleanFrame.id]: cleanFrame,
      [plainChild.id]: plainChild,
    }
    doc.pages[0].children = [frame.id, cleanFrame.id]

    const editor = new Editor(doc)
    try {
      const placed = keyboardPlacedNode('rectangle', { x: 280, y: 180 }, false)
      editor.change('创建矩形', draft => {
        insertKeyboardPlacedNode(draft, draft.pages[0].id, placed)
      })
      const after = editor.state.doc
      expect(after.nodes[frame.id].children).toContain(placed.id)
      expect(after.nodes[placed.id].maskChain).toBe('break')
      expect(after.schemaVersion).toBeGreaterThanOrEqual(4)
      expect(() => validateDocument(after)).not.toThrow()

      // Negative control: inserting into a frame without an open mask chain does not set maskChain.
      const unmaskedPlaced = keyboardPlacedNode('rectangle', { x: 650, y: 150 }, false)
      editor.change('创建无蒙版矩形', draft => {
        insertKeyboardPlacedNode(draft, draft.pages[0].id, unmaskedPlaced)
      })
      expect(editor.state.doc.nodes[cleanFrame.id].children).toContain(unmaskedPlaced.id)
      expect(editor.state.doc.nodes[unmaskedPlaced.id].maskChain).toBeUndefined()
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('Shift+X on a Sketch shared text style with includeColor marks sketchTextStyleOverridden and survives style sync', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Text Style Swap')
    doc.schemaVersion = 26
    const sys = (doc.designSystem = emptySystem())
    sys.styles.redDisplay = {
      kind: 'text',
      name: 'RedDisplay',
      value: { fontSize: 44, color: '#dc2626', includeColor: true, fontId: 'default', weight: 700, align: 'start', lineHeight: 1.2, letterSpacing: 0, wrap: false },
    }
    sys.styles.noColorStyle = {
      kind: 'text',
      name: 'NoColorStyle',
      value: { fontSize: 20, color: '#dc2626', includeColor: false, fontId: 'default', weight: 400, align: 'start', lineHeight: 1.2, letterSpacing: 0, wrap: false },
    }
    const label = node('text', 20, 20, 220, 60)
    label.text = 'SWAP FILL'
    applySketchTextStyle(doc, label, 'redDisplay', sys.styles.redDisplay)

    const noColorLabel = node('text', 20, 100, 220, 40)
    noColorLabel.text = 'KEEP LINK'
    noColorLabel.fills = [paint('#112233')]
    applySketchTextStyle(doc, noColorLabel, 'noColorStyle', sys.styles.noColorStyle)

    doc.nodes[label.id] = label
    doc.nodes[noColorLabel.id] = noColorLabel
    doc.pages[0].children = [label.id, noColorLabel.id]

    const editor = new Editor(doc)
    try {
      editor.select([label.id])
      swapSelectionPaints(editor, 'rejected')
      const afterSwap = editor.state.doc.nodes[label.id]
      expect(afterSwap.fills).toEqual([])
      expect(afterSwap.strokes).toHaveLength(1)
      expect(afterSwap.strokes[0].paint.color).toBe('#dc2626')
      expect(afterSwap.styleRefs?.textStyle).toBe('redDisplay')
      expect(afterSwap.sketchTextStyleOverridden).toBe(true)

      // Updating fontSize on RedDisplay must NOT resurrect the cleared red fill.
      expect(
        editAssetStyles(editor, editor.state.doc, ['redDisplay'], style => {
          ;(style.value as { fontSize?: number }).fontSize = 46
        }),
      ).toBe(true)
      const afterSync = editor.state.doc.nodes[label.id]
      expect(afterSync.fills).toEqual([])
      expect(afterSync.strokes[0].paint.color).toBe('#dc2626')
      expect(afterSync.sketchTextStyleOverridden).toBe(true)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()

      // Negative control: includeColor: false text style stays linked without override flag.
      editor.select([noColorLabel.id])
      swapSelectionPaints(editor, 'rejected')
      const afterNoColor = editor.state.doc.nodes[noColorLabel.id]
      expect(afterNoColor.styleRefs?.textStyle).toBe('noColorStyle')
      expect(afterNoColor.sketchTextStyleOverridden).toBeUndefined()

      // Figma mode unlinks a color-owning textStyle so Rust resolution never resurrects fills.
      interfacePreference.set({ uiMode: 'figma' })
      const figLabel = node('text', 20, 180, 220, 60)
      figLabel.text = 'FIGMA'
      editor.change('add fig text', draft => {
        applySketchTextStyle(draft, figLabel, 'redDisplay', draft.designSystem!.styles.redDisplay)
        draft.nodes[figLabel.id] = figLabel
        draft.pages[0].children.push(figLabel.id)
      })
      editor.select([figLabel.id])
      swapSelectionPaints(editor, 'rejected')
      const figAfter = editor.state.doc.nodes[figLabel.id]
      expect(figAfter.styleRefs?.textStyle).toBeUndefined()
      expect(figAfter.fills).toEqual([])
      expect(figAfter.strokes[0].paint.color).toBe('#dc2626')
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('Width tool rejects Sketch hotspots, individual sideWeights/strokeWeights, and linked stroke styles while admitting ordinary strokes', () => {
    const doc = blank('Width Guards')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.styles.st1 = {
      kind: 'paint',
      name: 'BorderStyle',
      value: [paint('#111111')],
      strokes: [stroke('#111111', 4)],
    }

    const hotspot = node('rectangle', 0, 0, 100, 60)
    hotspot.fills = []
    hotspot.strokes = [stroke('#ff0000', 6)]
    setSketchNodeBinding(doc, hotspot, 'sketchSourceHotspot', 'true')

    const sided = node('rectangle', 140, 0, 100, 60)
    sided.fills = []
    sided.strokes = [{ ...stroke('#0000ff', 4), sideWeights: [2, 4, 6, 8] }]

    const nodeSided = node('rectangle', 280, 0, 100, 60)
    nodeSided.fills = []
    nodeSided.strokeWeights = [2, 4, 6, 8]
    nodeSided.strokes = [stroke('#008800', 4)]

    const styled = node('rectangle', 420, 0, 100, 60)
    styled.fills = []
    styled.strokes = [stroke('#111111', 4)]
    styled.styleRefs = { strokes: 'st1' }

    const ordinary = node('rectangle', 560, 0, 100, 60)
    ordinary.fills = []
    ordinary.strokes = [stroke('#222222', 8)]

    const mixedStrokes = node('rectangle', 700, 0, 100, 60)
    mixedStrokes.fills = []
    mixedStrokes.strokes = [
      { ...stroke('#aa0000', 4), sideWeights: [1, 2, 3, 4] },
      stroke('#00aa00', 8),
    ]

    doc.nodes = Object.fromEntries([hotspot, sided, nodeSided, styled, ordinary, mixedStrokes].map(n => [n.id, n]))
    doc.pages[0].children = [hotspot.id, sided.id, nodeSided.id, styled.id, ordinary.id, mixedStrokes.id]

    const editor = new Editor(doc)
    try {
      const tryDrag = (id: string) => {
        const target = editor.state.doc.nodes[id]
        const p = { x: target.transform[4] + 50, y: target.transform[5] }
        return startCanvasWidthToolDrag({
          editor,
          p,
          screen: p,
          pointerId: 1,
          capturedView: { x: 0, y: 0, zoom: 1 },
          selectionBox: { x: target.transform[4], y: target.transform[5], width: target.width, height: target.height },
          hitId: id,
        })
      }

      for (const blocked of [hotspot, sided, nodeSided, styled]) {
        expect(canEditCanvasWidthStroke(editor.state.doc, editor.state.doc.nodes[blocked.id])).toBe(false)
        expect(prepareCanvasWidthStrokePick(editor.state.doc.nodes[blocked.id], { x: 50, y: 0 }, 0, 14, undefined, editor.state.doc)).toBeNull()
        expect(tryDrag(blocked.id)).toBeNull()
      }

      // Ordinary uniform stroke is admitted cleanly.
      expect(canEditCanvasWidthStroke(editor.state.doc, editor.state.doc.nodes[ordinary.id])).toBe(true)
      const drag = tryDrag(ordinary.id)
      expect(drag).not.toBeNull()
      expect(drag?.widthIndex).toBe(0)
      editor.commit()
      expect(editor.state.doc.nodes[ordinary.id].strokes[0].widthProfile?.length).toBeGreaterThan(2)

      // Multi-stroke layer skips the sideWeights stroke (index 0) and edits uniform stroke (index 1).
      expect(canEditCanvasWidthStroke(editor.state.doc, editor.state.doc.nodes[mixedStrokes.id])).toBe(true)
      const pick = prepareCanvasWidthStrokePick(editor.state.doc.nodes[mixedStrokes.id], { x: 50, y: 0 }, 0, 14, undefined, editor.state.doc)
      expect(pick?.strokeIndex).toBe(1)
      expect(pick?.strokes[0].widthProfile).toBeUndefined()
      expect(pick?.strokes[1].widthProfile?.length).toBeGreaterThan(2)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})

describe('#7282 sizeSelectionToFill unbinds Auto Layout variables and rebases repeat.pivot & animations', () => {
  test('unbinds width/height variables in Auto Layout and rebases repeat.pivot + animations in free containers and groups', () => {
    const doc = blank('Size To Fill')
    doc.schemaVersion = 37
    const sys = (doc.designSystem = emptySystem())
    sys.collections.dim = { name: 'Dims', modes: ['Base'], defaultMode: 'Base' }
    sys.activeModes.dim = 'Base'
    sys.variables.vW = { name: 'W', collection: 'dim', kind: 'number', values: { Base: 80 } }
    sys.variables.vH = { name: 'H', collection: 'dim', kind: 'number', values: { Base: 60 } }

    const stack = node('frame', 0, 0, 300, 120)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10], gap: 0 }
    const boundChild = node('rectangle', 10, 10, 80, 60)
    boundChild.bindings = { width: 'vW', height: 'vH' }
    stack.children = [boundChild.id]

    const freeFrame = node('frame', 0, 200, 300, 120)
    const animChild = node('rectangle', 40, 20, 80, 60)
    animChild.repeat = { ...defaultRepeat(animChild), pivot: { x: 40, y: 20 } }
    freeFrame.children = [animChild.id]

    const groupFrame = node('frame', 400, 200, 300, 120)
    const grp = node('group', 30, 20, 100, 50)
    grp.repeat = { ...defaultRepeat(grp), pivot: { x: 30, y: 20 } }
    const grpLeaf = node('rectangle', 10, 5, 60, 40)
    grpLeaf.repeat = { ...defaultRepeat(grpLeaf), pivot: { x: 10, y: 5 } }
    grp.children = [grpLeaf.id]
    groupFrame.children = [grp.id]

    doc.nodes = Object.fromEntries([stack, boundChild, freeFrame, animChild, groupFrame, grp, grpLeaf].map(n => [n.id, n]))
    doc.pages[0].children = [stack.id, freeFrame.id, groupFrame.id]
    doc.animations = [
      makeClip(doc.pages[0].id, [
        {
          nodeId: animChild.id,
          rotationTurns: 0,
          keyframes: [
            { timeMs: 0, value: pose(animChild), easing: { kind: 'linear' } },
            { timeMs: 500, value: { ...pose(animChild), transform: [1, 0, 0, 1, 90, 50] }, easing: { kind: 'linear' } },
          ],
          authoredKeyframes: [
            { timeMs: 0, value: pose(animChild), easing: { kind: 'linear' } },
          ],
          properties: {
            position: [{ timeMs: 0, value: { x: 40, y: 20 }, easing: { kind: 'linear' } }],
          },
          motionPath: { points: [{ x: 40, y: 20 }, { x: 90, y: 50 }] },
        },
        {
          nodeId: grp.id,
          rotationTurns: 0,
          keyframes: [{ timeMs: 0, value: pose(grp), easing: { kind: 'linear' } }],
        },
        {
          nodeId: grpLeaf.id,
          rotationTurns: 0,
          keyframes: [{ timeMs: 0, value: pose(grpLeaf), easing: { kind: 'linear' } }],
        },
      ]),
    ]

    const editor = new Editor(doc)
    try {
      // 1. Auto Layout single-axis fill unbinds width while keeping height bound.
      editor.select([boundChild.id])
      expect(sizeSelectionToFill(editor, ['width'])).toBe(true)
      const afterW = editor.state.doc.nodes[boundChild.id]
      expect(afterW.sizing?.width).toBe('fill')
      expect(afterW.width).toBeCloseTo(280, 4)
      expect(afterW.bindings).toEqual({ height: 'vH' })

      // Filling height unbinds height too and removes empty bindings.
      expect(sizeSelectionToFill(editor, ['height'])).toBe(true)
      expect(editor.state.doc.nodes[boundChild.id].bindings).toBeUndefined()

      // 2. Free container Size to Fill rebases repeat.pivot and animations.
      editor.select([animChild.id])
      expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)
      const afterAnim = editor.state.doc.nodes[animChild.id]
      expect([afterAnim.transform[4], afterAnim.transform[5], afterAnim.width, afterAnim.height]).toEqual([0, 0, 300, 120])
      expect(afterAnim.repeat?.pivot).toEqual({ x: 0, y: 0 })
      const animTrack = editor.state.doc.animations![0].tracks.find(t => t.nodeId === animChild.id)!
      expect(animTrack.keyframes[0].value.transform[4]).toBeCloseTo(0, 6)
      expect(animTrack.keyframes[0].value.transform[5]).toBeCloseTo(0, 6)
      expect(animTrack.keyframes[1].value.transform[4]).toBeCloseTo(50, 6)
      expect(animTrack.keyframes[1].value.transform[5]).toBeCloseTo(30, 6)
      expect(animTrack.authoredKeyframes![0].value.transform[4]).toBeCloseTo(0, 6)
      expect(animTrack.properties!.position![0].value).toEqual({ x: 0, y: 0 })
      expect(animTrack.motionPath!.points[0]).toEqual({ x: 0, y: 0 })

      // 3. Group resizeWithoutShear rebases group & child repeat.pivot + animations.
      editor.select([grp.id])
      expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)
      const afterGrp = editor.state.doc.nodes[grp.id]
      const afterLeaf = editor.state.doc.nodes[grpLeaf.id]
      expect(afterGrp.repeat?.pivot.x).toBeCloseTo(afterGrp.transform[4], 5)
      expect(afterGrp.repeat?.pivot.y).toBeCloseTo(afterGrp.transform[5], 5)
      expect(afterLeaf.repeat?.pivot.x).toBeCloseTo(afterLeaf.transform[4], 5)
      expect(afterLeaf.repeat?.pivot.y).toBeCloseTo(afterLeaf.transform[5], 5)
      const grpTrack = editor.state.doc.animations![0].tracks.find(t => t.nodeId === grp.id)!
      expect(grpTrack.keyframes[0].value.transform[4]).toBeCloseTo(afterGrp.transform[4], 5)
      expect(grpTrack.keyframes[0].value.transform[5]).toBeCloseTo(afterGrp.transform[5], 5)
      const leafTrack = editor.state.doc.animations![0].tracks.find(t => t.nodeId === grpLeaf.id)!
      expect(leafTrack.keyframes[0].value.transform[4]).toBeCloseTo(afterLeaf.transform[4], 5)
      expect(leafTrack.keyframes[0].value.transform[5]).toBeCloseTo(afterLeaf.transform[5], 5)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})

describe('#7281 nestedPrototypeView sticky inside stale-bounds group and non-direct fixedToViewport stretch', () => {
  test('pins sticky header inside stale-size group and stretches non-direct fixedToViewport descendant under custom viewport', () => {
    const doc = blank('Nested Scroll')
    const scroller = node('frame', 0, 0, 300, 200)
    scroller.prototypeOverflow = 'vertical'

    // Stale group bounds (100x50) while children actually span y=40..500.
    const grp = node('group', 0, 0, 100, 50)
    const stickyHdr = node('rectangle', 0, 40, 300, 40)
    stickyHdr.stickyScroll = true
    const tallBody = node('rectangle', 0, 80, 300, 420)
    grp.children = [stickyHdr.id, tallBody.id]

    const fixedWrap = node('group', 0, 0, 100, 50)
    const nestedFixedBar = node('frame', 10, 160, 280, 30)
    nestedFixedBar.fixedToViewport = true
    nestedFixedBar.constraints = { horizontal: 'stretch', vertical: 'end' }
    nestedFixedBar.sizing = { ...defaultSizing(), width: 'hug', height: 'fixed' }
    fixedWrap.children = [nestedFixedBar.id]

    // Extra content below `grp` so the scroller can scroll past `grp`'s bottom (y=500).
    const belowGroup = node('rectangle', 0, 500, 300, 400)
    scroller.children = [grp.id, belowGroup.id, fixedWrap.id]
    doc.nodes = Object.fromEntries([scroller, grp, stickyHdr, tallBody, belowGroup, fixedWrap, nestedFixedBar].map(n => [n.id, n]))
    doc.pages[0].children = [scroller.id]

    const view120 = nestedPrototypeView(doc, scroller.id, { [scroller.id]: { x: 0, y: 120 } }, true, true, { width: 420, height: 260 })
    const stickyWorldY = worldMatrix(view120.doc, stickyHdr.id)[5]
    expect(stickyWorldY).toBeCloseTo(0, 6)

    const fixedBar = view120.doc.nodes[nestedFixedBar.id]
    expect(fixedBar.width).toBeCloseTo(400, 6)
    expect(fixedBar.sizing?.width).toBe('fixed')
    expect(worldMatrix(view120.doc, nestedFixedBar.id)[5]).toBeCloseTo(220, 6)

    // Scrolling past maxY pushes the sticky header out smoothly.
    const view480 = nestedPrototypeView(doc, scroller.id, { [scroller.id]: { x: 0, y: 480 } }, true, true, { width: 300, height: 200 })
    expect(worldMatrix(view480.doc, stickyHdr.id)[5]).toBeCloseTo(-20, 6)

    // Pure horizontal custom-viewport stretch at scroll=0 (pinDx=0, pinDy=0) still resizes nested fixed bar!
    const topBar = node('rectangle', 10, 10, 280, 30)
    topBar.fixedToViewport = true
    topBar.constraints = { horizontal: 'stretch', vertical: 'start' }
    fixedWrap.children.push(topBar.id)
    doc.nodes[topBar.id] = topBar
    const viewStretchOnly = nestedPrototypeView(doc, scroller.id, { [scroller.id]: { x: 0, y: 0 } }, true, true, { width: 420, height: 200 })
    expect(viewStretchOnly.doc.nodes[topBar.id].width).toBeCloseTo(400, 6)
    expect(worldMatrix(viewStretchOnly.doc, topBar.id)[4]).toBeCloseTo(10, 6)
  })
})

describe('#7280 2-vertex closed curve open path, multi-layer anchor delete textPath cleanup, and reversed mixed contour corners', () => {
  test('opens a 2-vertex closed Bezier loop and supports scissors segment removal', () => {
    const doc = blank('2-Vertex Lens')
    const lens = node('vector', 0, 0, 100, 60)
    lens.network = {
      vertices: [
        { id: 'v0', x: 0, y: 30 },
        { id: 'v1', x: 100, y: 30 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1', c1: { x: 30, y: 0 }, c2: { x: 70, y: 0 } },
        { id: 'e1', from: 'v1', to: 'v0', c1: { x: 70, y: 60 }, c2: { x: 30, y: 60 } },
      ],
      fillRule: 'nonzero',
    }
    doc.nodes[lens.id] = lens
    doc.pages[0].children = [lens.id]

    expect(orderedPathContour(lens.network)?.closed).toBe(true)

    const editor = new Editor(doc)
    try {
      editor.select([lens.id])
      expect(canOpenSelectionPath(editor)).toBe(true)
      expect(sketchPathAction(editor)).toBe('open')
      expect(canRemoveSketchScissorsSegment(editor, editor.state.doc.nodes[lens.id])).toBe(true)
      expect(openSelectionPath(editor)).toBe(true)
      const opened = editor.state.doc.nodes[lens.id]
      expect(opened.network?.vertices).toHaveLength(2)
      expect(opened.network?.edges).toHaveLength(1)
      expect(opened.network?.edges[0].c1).toEqual({ x: 30, y: 0 })
      expect(opened.network?.edges[0].c2).toEqual({ x: 70, y: 0 })
      expect(() => validateDocument(editor.state.doc)).not.toThrow()

      // Undo and test scissors on edge e0 directly.
      editor.undo()
      expect(removeSketchScissorsSegment(editor, editor.state.doc.nodes[lens.id], 'e0', 'Path')).toBe(true)
      expect(editor.state.doc.nodes[lens.id].network?.edges).toHaveLength(1)
      expect(editor.state.doc.nodes[lens.id].network?.edges[0].id).toBe('e1')
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('multi-layer deleteSketchInteriorAnchor cleans sketchTextPathSource in both nodeMetadata and node.bindings', () => {
    const doc = blank('Multi Delete TextPath')
    const makeLine = (x: number) => {
      const v = node('vector', x, 0, 80, 10)
      v.network = {
        vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 80, y: 0 }],
        edges: [{ id: 'e', from: 'a', to: 'b' }],
        fillRule: 'nonzero',
      }
      return v
    }
    const p1 = makeLine(0)
    const p2 = makeLine(120)
    const txtMeta = node('text', 0, 40, 100, 30)
    txtMeta.text = 'On Path Meta'
    setSketchNodeBinding(doc, txtMeta, 'sketchTextPathSource', p1.id)

    const txtBound = node('text', 120, 40, 100, 30)
    txtBound.text = 'On Path Bound'
    linkTextPathToSource(txtBound, p2.id)

    doc.nodes = Object.fromEntries([p1, p2, txtMeta, txtBound].map(n => [n.id, n]))
    doc.pages[0].children = [p1.id, p2.id, txtMeta.id, txtBound.id]

    const editor = new Editor(doc)
    try {
      const keys = [
        vectorVertexKey(p1.id, 'a'),
        vectorVertexKey(p1.id, 'b'),
        vectorVertexKey(p2.id, 'a'),
        vectorVertexKey(p2.id, 'b'),
      ]
      editor.select([p1.id, p2.id])
      editor.set({ editingVertex: keys[0], editingVertices: keys })
      expect(deleteSketchInteriorAnchor(editor)).toBe(true)
      const after = editor.state.doc
      expect(after.nodes[p1.id]).toBeUndefined()
      expect(after.nodes[p2.id]).toBeUndefined()
      const meta = after.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined
      expect(meta?.[txtMeta.id]?.bindings?.sketchTextPathSource).toBeUndefined()
      expect(after.nodes[txtBound.id].bindings?.sketchTextPathSource).toBeUndefined()
      expect(() => validateDocument(after)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('bending one edge of a reversed closed rounded polygon preserves per-point cornerSource radii and smoothings', () => {
    const doc = blank('Reversed Rounded Poly')
    const poly = node('vector', 0, 0, 120, 120)
    poly.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 120, y: 0 },
        { id: 'v2', x: 120, y: 120 },
        { id: 'v3', x: 0, y: 120 },
      ],
      edges: [
        { id: 'e0', from: 'v1', to: 'v0' },
        { id: 'e1', from: 'v2', to: 'v1' },
        { id: 'e2', from: 'v3', to: 'v2' },
        { id: 'e3', from: 'v0', to: 'v3' },
      ],
      fillRule: 'nonzero',
    }
    const radiiByVertex: Record<string, number> = { v0: 10, v1: 20, v2: 30, v3: 40 }
    const smoothByVertex: Record<string, number> = { v0: 0.1, v1: 0.2, v2: 0.3, v3: 0.4 }
    for (const vid of ['v0', 'v1', 'v2', 'v3']) {
      const currentNet = poly.vectorGeometry?.cornerSource?.network ?? poly.network!
      const corners = editablePointCorners(poly, currentNet, [vid])!
      setEditablePointCorners(poly, corners, radiiByVertex[vid])
      const updatedNet = poly.vectorGeometry!.cornerSource!.network
      setEditablePointSmoothings(poly, editablePointCorners(poly, updatedNet, [vid])!, smoothByVertex[vid])
    }
    expect(poly.vectorGeometry?.cornerSource?.radii).toEqual([10, 20, 30, 40])

    // Bend only edges[0] (v1 -> v0) by adding cubic handles.
    const bentNet = structuredClone(poly.vectorGeometry!.cornerSource!.network)
    bentNet.edges[0].c1 = { x: 80, y: -25 }
    bentNet.edges[0].c2 = { x: 40, y: -25 }

    const patch = pointNetworkPatch(poly, bentNet)
    expect(patch.network).toBeUndefined()
    expect(patch.vectorGeometry?.cornerSource).toBeDefined()
    const cs = patch.vectorGeometry!.cornerSource!
    const actualRadii = Object.fromEntries(cs.network.vertices.map((v, i) => [v.id, cs.radii[i]]))
    const actualSmooth = Object.fromEntries(cs.network.vertices.map((v, i) => [v.id, cs.smoothings?.[i]]))
    expect(actualRadii).toEqual(radiiByVertex)
    expect(actualSmooth).toEqual(smoothByVertex)
    // Edges are sequential so Rust mixed_corner_geometry accepts subsequent edits too.
    expect(
      cs.network.edges.every(
        (e, i) => e.from === cs.network.vertices[i].id && e.to === cs.network.vertices[(i + 1) % cs.network.vertices.length].id,
      ),
    ).toBe(true)

    Object.assign(poly, patch)
    if (poly.network === undefined) delete poly.network
    doc.schemaVersion = 41
    doc.nodes[poly.id] = poly
    doc.pages[0].children = [poly.id]
    expect(() => validateDocument(doc)).not.toThrow()
  })
})

describe('#7279 / #7455 Sketch corner style commands clear autoCorners when switching to explicit styles and restore concentric linkage on Auto', () => {
  test('switching to Smooth, Angled, Inside Square, Inside Arc, or Rounded clears autoCorners so explicit styles take effect, while Auto restores concentric linkage', () => {
    const doc = blank('Concentric Corners')
    doc.schemaVersion = 38
    const parent = node('frame', 0, 0, 320, 220)
    parent.radii = [32, 32, 32, 32]
    const child = node('rectangle', 16, 16, 288, 188)
    child.autoCorners = true
    parent.children = [child.id]
    const standalone = node('rectangle', 400, 0, 120, 80)
    standalone.radii = [20, 20, 20, 20]
    standalone.autoCorners = true
    doc.nodes = { [parent.id]: parent, [child.id]: child, [standalone.id]: standalone }
    doc.pages[0].children = [parent.id, standalone.id]

    const editor = new Editor(doc)
    try {
      expect(editor.state.doc.nodes[child.id].radii).toEqual([16, 16, 16, 16])

      // Standalone autoCorners layer clears autoCorners when switched to explicit styles (#7455).
      editor.select([standalone.id])
      expect(editSketchCorners(editor, 'sketch-corners-smooth')).toBe(true)
      expect(editor.state.doc.nodes[standalone.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[standalone.id].smoothing).toBeCloseTo(0.6, 6)
      expect(editSketchCorners(editor, 'sketch-corners-auto')).toBe(true)
      expect(editor.state.doc.nodes[standalone.id].autoCorners).toBe(true)
      expect(editSketchCorners(editor, 'sketch-corners-angled')).toBe(true)
      expect(editor.state.doc.nodes[standalone.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[standalone.id].cornerStyle).toBe('angled')
      expect(editSketchCorners(editor, 'sketch-corners-auto')).toBe(true)
      expect(editSketchCorners(editor, 'sketch-corners-inside-square')).toBe(true)
      expect(editor.state.doc.nodes[standalone.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[standalone.id].cornerStyle).toBe('inside-square')
      expect(editSketchCorners(editor, 'sketch-corners-auto')).toBe(true)
      expect(editSketchCorners(editor, 'sketch-corners-inside-arc')).toBe(true)
      expect(editor.state.doc.nodes[standalone.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[standalone.id].cornerStyle).toBe('inside-arc')
      expect(editSketchCorners(editor, 'sketch-corners-auto')).toBe(true)
      expect(editSketchCorners(editor, 'sketch-corners-rounded')).toBe(true)
      expect(editor.state.doc.nodes[standalone.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[standalone.id].cornerStyle).toBeUndefined()
      expect(editor.state.doc.nodes[standalone.id].smoothing).toBe(0)

      // Nested concentric child clears autoCorners so explicit corner styles persist past resolve_auto_corners.
      editor.select([child.id])
      expect(editSketchCorners(editor, 'sketch-corners-angled')).toBe(true)
      expect(editor.state.doc.nodes[child.id].autoCorners).toBeUndefined()
      expect(editor.state.doc.nodes[child.id].cornerStyle).toBe('angled')
      expect(() => validateDocument(editor.state.doc)).not.toThrow()

      // Re-enabling Auto restores concentric linkage so enlarging parent radii 32 -> 48 updates child to 32.
      expect(editSketchCorners(editor, 'sketch-corners-auto')).toBe(true)
      expect(editor.state.doc.nodes[child.id].autoCorners).toBe(true)
      editor.update([parent.id], p => { p.radii = [48, 48, 48, 48] }, 'Enlarge parent radii')
      expect(editor.state.doc.nodes[child.id].autoCorners).toBe(true)
      expect(editor.state.doc.nodes[child.id].radii).toEqual([32, 32, 32, 32])

      // Radius-source commands still turn off autoCorners.
      expect(editSketchCorners(editor, 'sketch-corners-max')).toBe(true)
      expect(editor.state.doc.nodes[child.id].autoCorners).toBeUndefined()
      expect(editSketchCorners(editor, 'sketch-corners-auto')).toBe(true)
      expect(editor.state.doc.nodes[child.id].autoCorners).toBe(true)
      expect(editSketchCorners(editor, 'sketch-corners-reset')).toBe(true)
      expect(editor.state.doc.nodes[child.id].autoCorners).toBeUndefined()
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})

describe('#7278 Figma Frame->Section cleanup and dual-layout Group->Frame/Section animation preservation', () => {
  test('Figma Frame->Section strips strokeWeights, sideWeights, strokeSide, devStatus, guides, and strokeWeights bindings', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Frame To Section')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
    sys.activeModes.c = 'M'
    sys.variables.vNum = { name: 'BorderW', collection: 'c', kind: 'number', values: { M: 6 } }

    const frame = node('frame', 0, 0, 240, 160)
    frame.strokeWeights = [0, 0, 6, 0]
    frame.strokes = [{ ...stroke('#ef4444', 6), sideWeights: [0, 0, 6, 0], strokeSide: 'bottom' }]
    frame.bindings = { 'strokeWeights.2': 'vNum' }
    frame.devStatus = 'ready'
    frame.guides = [{ id: 'g1', axis: 'x', position: 40 }]
    setSketchNodeBinding(doc, frame, 'sketchOverlay', 'true')
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const editor = new Editor(doc)
    try {
      editor.select([frame.id])
      convertFigmaContainerType(editor, 'section')
      const sec = editor.state.doc.nodes[frame.id]
      expect(sec.kind).toBe('section')
      expect(sec.strokeWeights).toBeUndefined()
      expect(sec.strokes[0].sideWeights).toBeUndefined()
      expect(sec.strokes[0].strokeSide).toBeUndefined()
      expect(sec.devStatus).toBeUndefined()
      expect(sec.guides).toBeUndefined()
      expect(sec.bindings?.['strokeWeights.2']).toBeUndefined()
      expect(() => validateDocument(editor.state.doc)).not.toThrow()

      // Converting to Group also clears sketchOverlay metadata binding.
      convertFigmaContainerType(editor, 'group')
      const grp = editor.state.doc.nodes[frame.id]
      expect(grp.kind).toBe('group')
      const meta = editor.state.doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined
      expect(meta?.[frame.id]?.bindings?.sketchOverlay).toBeUndefined()
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('Group->Frame and Group->Section preserve and rebase the group own animation track in both Figma and Sketch', () => {
    const buildAnimatedGroupDoc = () => {
      const doc = blank('Group Anim')
      const grp = node('group', 100, 50, 10, 10)
      grp.fills = []
      const child = node('rectangle', 20, 30, 80, 60)
      grp.children = [child.id]
      doc.nodes = { [grp.id]: grp, [child.id]: child }
      doc.pages[0].children = [grp.id]
      doc.animations = [
        makeClip(doc.pages[0].id, [
          {
            nodeId: grp.id,
            rotationTurns: 0,
            keyframes: [
              { timeMs: 0, value: pose(grp), easing: { kind: 'linear' } },
              { timeMs: 500, value: { ...pose(grp), transform: [1, 0, 0, 1, 200, 50] }, easing: { kind: 'linear' } },
            ],
            authoredKeyframes: [{ timeMs: 0, value: pose(grp), easing: { kind: 'linear' } }],
            properties: {
              position: [{ timeMs: 0, value: { x: 100, y: 50 }, easing: { kind: 'linear' } }],
              size: [{ timeMs: 0, value: { width: 10, height: 10 }, easing: { kind: 'linear' } }],
            },
            motionPath: { points: [{ x: 100, y: 50 }, { x: 200, y: 50 }] },
          },
          {
            nodeId: child.id,
            rotationTurns: 0,
            keyframes: [{ timeMs: 0, value: pose(child), easing: { kind: 'linear' } }],
          },
        ]),
      ]
      return { doc, grp, child }
    }

    // Figma: Group -> Frame and Group -> Section
    interfacePreference.set({ uiMode: 'figma' })
    for (const targetKind of ['frame', 'section'] as const) {
      const { doc, grp, child } = buildAnimatedGroupDoc()
      const editor = new Editor(doc)
      try {
        editor.select([grp.id])
        convertFigmaContainerType(editor, targetKind)
        const after = editor.state.doc
        const tracks = after.animations![0].tracks
        expect(tracks.map(t => t.nodeId).sort()).toEqual([child.id, grp.id].sort())
        const grpTrack = tracks.find(t => t.nodeId === grp.id)!
        expect(grpTrack.keyframes[0].value.kind).toBe(targetKind)
        expect(grpTrack.keyframes[0].value.transform[4]).toBeCloseTo(120, 6)
        expect(grpTrack.keyframes[0].value.transform[5]).toBeCloseTo(80, 6)
        expect(grpTrack.keyframes[1].value.transform[4]).toBeCloseTo(220, 6)
        expect(grpTrack.keyframes[0].value.width).toBeCloseTo(80, 6)
        expect(grpTrack.keyframes[0].value.height).toBeCloseTo(60, 6)
        expect(grpTrack.authoredKeyframes![0].value.kind).toBe(targetKind)
        expect(grpTrack.properties!.position![0].value).toEqual({ x: 120, y: 80 })
        expect(grpTrack.properties!.size![0].value).toEqual({ width: 80, height: 60 })
        expect(grpTrack.motionPath!.points[0]).toEqual({ x: 120, y: 80 })
        expect(() => validateDocument(after)).not.toThrow()
      } finally {
        editor.dispose()
      }
    }

    // Sketch: changeSketchContainerType (Group -> Frame / Section) and convertPageGroupsToFrames
    interfacePreference.set({ uiMode: 'sketch' })
    for (const targetKind of ['frame', 'section'] as const) {
      const { doc, grp, child } = buildAnimatedGroupDoc()
      const editor = new Editor(doc)
      try {
        editor.select([grp.id])
        changeSketchContainerType(editor, targetKind)
        const after = editor.state.doc
        const tracks = after.animations![0].tracks
        expect(tracks.map(t => t.nodeId).sort()).toEqual([child.id, grp.id].sort())
        const grpTrack = tracks.find(t => t.nodeId === grp.id)!
        expect(grpTrack.keyframes[0].value.kind).toBe(targetKind)
        expect(grpTrack.keyframes[0].value.transform[4]).toBeCloseTo(120, 6)
        expect(grpTrack.keyframes[0].value.transform[5]).toBeCloseTo(80, 6)
        expect(() => validateDocument(after)).not.toThrow()
      } finally {
        editor.dispose()
      }
    }

    const { doc, grp, child } = buildAnimatedGroupDoc()
    const pageEditor = new Editor(doc)
    try {
      expect(convertPageGroupsToFrames(pageEditor)).toBe(true)
      const tracks = pageEditor.state.doc.animations![0].tracks
      expect(tracks.map(t => t.nodeId).sort()).toEqual([child.id, grp.id].sort())
      const grpTrack = tracks.find(t => t.nodeId === grp.id)!
      expect(grpTrack.keyframes[0].value.kind).toBe('frame')
      expect(grpTrack.keyframes[0].value.transform[4]).toBeCloseTo(120, 6)
      expect(grpTrack.keyframes[0].value.transform[5]).toBeCloseTo(80, 6)
      expect(() => validateDocument(pageEditor.state.doc)).not.toThrow()
    } finally {
      pageEditor.dispose()
    }
  })
})

describe('#7277 detachVariantSource & dissolveEmptyComponentSet clear non-layout sizing and rebase repeat/animations', () => {
  test('detaching variants and dissolving empty Auto Layout componentSet clears fill sizing and rebases repeat.pivot & animations', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Detach Variant')
    doc.schemaVersion = 15
    const set = node('section', 200, 150, 300, 160)
    set.componentSet = true
    set.layout = { ...defaultLayout(), mode: 'horizontal', padding: [20, 20, 20, 20], gap: 20 }

    const makeVariant = (name: string, x: number): DesignNode => {
      const v = node('frame', x, 20, 100, 80)
      v.name = name
      v.component = { variants: { State: name.slice(-1) }, properties: {} }
      v.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
      v.repeat = { ...defaultRepeat(v), pivot: { x, y: 20 } }
      return v
    }
    const v1 = makeVariant('State=A', 20)
    const nestedSec = node('section', 140, 20, 140, 120)
    nestedSec.name = 'Group'
    nestedSec.layout = { ...defaultLayout(), mode: 'vertical', padding: [10, 10, 10, 10], gap: 8 }
    const v2 = makeVariant('State=B', 10)
    v2.transform = [1, 0, 0, 1, 10, 10]
    v2.repeat = { ...defaultRepeat(v2), pivot: { x: 10, y: 10 } }
    nestedSec.children = [v2.id]
    set.children = [v1.id, nestedSec.id]

    doc.nodes = Object.fromEntries([set, v1, nestedSec, v2].map(n => [n.id, n]))
    doc.pages[0].children = [set.id]
    doc.animations = [
      makeClip(doc.pages[0].id, [
        { nodeId: v1.id, rotationTurns: 0, keyframes: [{ timeMs: 0, value: pose(v1), easing: { kind: 'linear' } }] },
        { nodeId: v2.id, rotationTurns: 0, keyframes: [{ timeMs: 0, value: pose(v2), easing: { kind: 'linear' } }] },
      ]),
    ]

    const editor = new Editor(doc)
    const unbind = bindSketchDetachPrompt(editor, prompt => prompt.remove())
    try {
      // Detach v1 via detachVariantSource while v2 remains in nestedSec.
      const v1LocalBefore = [...editor.state.doc.nodes[v1.id].transform]
      editor.select([v1.id])
      detachSketchSymbols(editor, 'instance', [v1.id])

      const afterV1 = editor.state.doc
      expect(afterV1.pages[0].children).toContain(v1.id)
      const liftedV1 = afterV1.nodes[v1.id]
      expect(liftedV1.transform[4]).toBeCloseTo(200 + v1LocalBefore[4], 5)
      expect(liftedV1.transform[5]).toBeCloseTo(150 + v1LocalBefore[5], 5)
      expect(liftedV1.sizing?.width).toBe('fixed')
      expect(liftedV1.repeat?.pivot.x).toBeCloseTo(200 + v1LocalBefore[4], 5)
      expect(liftedV1.repeat?.pivot.y).toBeCloseTo(150 + v1LocalBefore[5], 5)
      const v1Track = afterV1.animations![0].tracks.find(t => t.nodeId === v1.id)!
      expect(v1Track.keyframes[0].value.transform[4]).toBeCloseTo(220, 5)
      expect(v1Track.keyframes[0].value.transform[5]).toBeCloseTo(170, 5)
      expect(() => validateDocument(afterV1)).not.toThrow()

      // Detach last variant v2 inside nestedSec -> promotes v2 to page root and dissolves empty nestedSec & set!
      const v2WorldBefore = worldMatrix(afterV1, v2.id)
      const nestedSecWorldBefore = worldMatrix(afterV1, nestedSec.id)
      editor.select([v2.id])
      detachSketchSymbols(editor, 'instance', [v2.id])

      const afterDissolve = editor.state.doc
      expect(afterDissolve.nodes[set.id]).toBeUndefined()
      expect(afterDissolve.nodes[nestedSec.id]).toBeUndefined()
      expect(afterDissolve.pages[0].children).toContain(v2.id)
      const liftedV2 = afterDissolve.nodes[v2.id]
      expect(liftedV2.transform[4]).toBeCloseTo(v2WorldBefore[4], 5)
      expect(liftedV2.transform[5]).toBeCloseTo(v2WorldBefore[5], 5)
      expect(liftedV2.sizing?.width).toBe('fixed')
      expect(liftedV2.repeat?.pivot.x).toBeCloseTo(v2WorldBefore[4], 5)
      expect(liftedV2.repeat?.pivot.y).toBeCloseTo(v2WorldBefore[5], 5)
      const v2Track = afterDissolve.animations![0].tracks.find(t => t.nodeId === v2.id)!
      expect(v2Track.keyframes[0].value.transform[4]).toBeCloseTo(nestedSecWorldBefore[4] + 10, 5)
      expect(v2Track.keyframes[0].value.transform[5]).toBeCloseTo(nestedSecWorldBefore[5] + 10, 5)
      expect(() => validateDocument(afterDissolve)).not.toThrow()
    } finally {
      unbind()
      editor.dispose()
    }
  })
})

describe('#7276 Sketch Find & Replace Color text style & gradient sync, and unmanaged-colors text style & authoredKeyframes', () => {
  test('skips unoverridden includeColor textStyle fills, replaces overridden/no-color text and syncs gradient paint.color', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Find Color TextStyle & Gradient')
    doc.schemaVersion = 26
    const sys = (doc.designSystem = emptySystem())
    sys.styles.tsLinked = {
      kind: 'text',
      name: 'RedText',
      value: { fontSize: 24, color: '#ff0000', includeColor: true, fontId: 'default', weight: 400, align: 'start', lineHeight: 1.2, letterSpacing: 0, wrap: false },
    }
    sys.styles.tsNoColor = {
      kind: 'text',
      name: 'NoColorText',
      value: { fontSize: 24, color: '#ff0000', includeColor: false, fontId: 'default', weight: 400, align: 'start', lineHeight: 1.2, letterSpacing: 0, wrap: false },
    }

    const txtLinked = node('text', 0, 0, 120, 40)
    txtLinked.text = 'Linked'
    applySketchTextStyle(doc, txtLinked, 'tsLinked', sys.styles.tsLinked)

    const txtOverridden = node('text', 0, 50, 120, 40)
    txtOverridden.text = 'Overridden'
    applySketchTextStyle(doc, txtOverridden, 'tsLinked', sys.styles.tsLinked)
    txtOverridden.sketchTextStyleOverridden = true

    const txtNoColor = node('text', 0, 100, 120, 40)
    txtNoColor.text = 'NoColor'
    txtNoColor.fills = [paint('#ff0000')]
    applySketchTextStyle(doc, txtNoColor, 'tsNoColor', sys.styles.tsNoColor)

    const gradRect = node('rectangle', 160, 0, 120, 80)
    gradRect.fills = [
      { ...paint('#ff0000', 'linear'), stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] },
    ]
    gradRect.strokes = [
      { ...stroke('#ff0000', 4), paint: { ...paint('#ff0000', 'radial'), stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] } },
    ]

    doc.nodes = Object.fromEntries([txtLinked, txtOverridden, txtNoColor, gradRect].map(n => [n.id, n]))
    doc.pages[0].children = [txtLinked.id, txtOverridden.id, txtNoColor.id, gradRect.id]

    const options = {
      find: { color: '#ff0000', opacity: 1 },
      replace: { color: '#00ff00', opacity: 1 },
      allOpacities: false,
      preserveOpacity: false,
    }
    const plan = colorPlan(doc, options)
    // txtLinked is skipped because tsLinked owns its fill color and is not overridden.
    expect(plan.skipped).toBe(1)
    expect(plan.changes.map(c => c.id)).not.toContain(txtLinked.id)
    expect(plan.changes.map(c => c.id)).toContain(txtOverridden.id)
    expect(plan.changes.map(c => c.id)).toContain(txtNoColor.id)

    const editor = new Editor(doc)
    try {
      expect(replaceDocumentColors(editor, editor.state.doc, options)).toBe(true)
      const after = editor.state.doc
      expect(after.nodes[txtLinked.id].fills[0].color).toBe('#ff0000')
      expect(after.nodes[txtOverridden.id].fills[0].color).toBe('#00ff00')
      expect(after.nodes[txtNoColor.id].fills[0].color).toBe('#00ff00')
      expect(after.nodes[gradRect.id].fills[0].stops[0].color).toBe('#00ff00')
      expect(after.nodes[gradRect.id].fills[0].color).toBe('#00ff00')
      expect(after.nodes[gradRect.id].strokes[0].paint.stops[0].color).toBe('#00ff00')
      expect(after.nodes[gradRect.id].strokes[0].paint.color).toBe('#00ff00')

      // Style sync (fontSize 24 -> 26) must NOT revert txtOverridden or txtNoColor.
      expect(
        editAssetStyles(editor, editor.state.doc, ['tsLinked'], style => {
          ;(style.value as { fontSize?: number }).fontSize = 26
        }),
      ).toBe(true)
      expect(editor.state.doc.nodes[txtOverridden.id].fills[0].color).toBe('#00ff00')
      expect(editor.state.doc.nodes[txtNoColor.id].fills[0].color).toBe('#00ff00')
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('sanitizeDocumentColorsForUnmanaged downgrades Display-P3 text styles, authoredKeyframes, and property tracks', () => {
    const doc = blank('Unmanaged P3 Downgrade')
    doc.schemaVersion = 4
    const sys = (doc.designSystem = emptySystem())
    sys.styles.tsP3 = {
      kind: 'text',
      name: 'P3 Heading',
      value: {
        fontSize: 28,
        color: 'color(display-p3 1 0 0)',
        includeColor: true,
        fontId: 'default',
        weight: 600,
        align: 'start',
        lineHeight: 1.2,
        letterSpacing: 0,
        wrap: false,
      },
    }
    const rect = node('rectangle', 0, 0, 100, 60)
    rect.fills = [paint('color(display-p3 1 0 0)')]
    const txt = node('text', 0, 80, 160, 40)
    txt.text = 'Apply P3 Style'
    doc.nodes = { [rect.id]: rect, [txt.id]: txt }
    doc.pages[0].children = [rect.id, txt.id]
    doc.animations = [
      makeClip(doc.pages[0].id, [
        {
          nodeId: rect.id,
          rotationTurns: 0,
          keyframes: [{ timeMs: 0, value: pose(rect), easing: { kind: 'linear' } }],
          authoredKeyframes: [{ timeMs: 0, value: pose(rect), easing: { kind: 'linear' } }],
          properties: {
            fills: [{ timeMs: 0, value: [paint('color(display-p3 0 1 0)')], easing: { kind: 'linear' } }],
            strokes: [{ timeMs: 0, value: [stroke('color(display-p3 0 0 1)', 2)], easing: { kind: 'linear' } }],
          },
        },
      ]),
    ]

    sanitizeDocumentColorsForUnmanaged(doc, false)

    const downgradedStyleColor = (doc.designSystem.styles.tsP3.value as { color?: string }).color!
    expect(downgradedStyleColor).not.toContain('display-p3')
    expect(downgradedStyleColor).toMatch(/^#[0-9a-f]{6}$/i)
    const track = doc.animations[0].tracks[0]
    expect(track.keyframes[0].value.fills[0].color).not.toContain('display-p3')
    expect(track.authoredKeyframes![0].value.fills[0].color).not.toContain('display-p3')
    expect(track.properties!.fills![0].value[0].color).not.toContain('display-p3')
    expect(track.properties!.strokes![0].value[0].paint.color).not.toContain('display-p3')
    expect(() => validateDocument(doc)).not.toThrow()

    // Applying the downgraded text style in an unmanaged Editor must commit cleanly (never rejected by Rust).
    const editor = new Editor(doc)
    try {
      const res = editor.change('应用降级文本样式', draft => {
        const target = draft.nodes[txt.id]
        const style = draft.designSystem!.styles.tsP3
        applyAssetTextStyle(draft, target, 'tsP3', style.value as Record<string, unknown>)
        target.styleRefs = { ...target.styleRefs, textStyle: 'tsP3' }
      })
      expect(res.status).toBe('committed')
      expect(editor.state.doc.nodes[txt.id].fills[0].color).toBe(downgradedStyleColor)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})
