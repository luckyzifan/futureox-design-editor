// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultTextStyle,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Network,
  type Paint,
} from './model'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { interfacePreference } from './interface-preference'
import { commitFigmaTextCommand, commitListIndent } from './figma-text-shortcuts'
import {
  applyImageFillMode,
  clearPlaceImageQueue,
  closeImageCrop,
  commitImageCropEdit,
  cancelImageCropEdit,
  fillNodeWithPlacedImage,
  imageFillMode,
  isPureRotatedImageTransform,
  previewImageCrop,
  replaceImageFill,
  requestImageCrop,
} from './image-editing'
import {
  changeCurveModes,
  dragBezierHandle,
  penAffordance,
  penHandleMove,
  penPointerDown,
  type PenDraft,
} from './pen-geometry'
import { devBoxModel, devHandoffCode, devTokenRows } from './dev-handoff'
import { DevInspector } from './DevInspector'
import {
  deleteSharedStyleInDraft,
  detachSharedStyleFieldInDraft,
} from './shared-style-apply'
import { LayoutPanel } from './LayoutPanel'
import { PendingEditContext } from './pending-edit-context'
import { validate_document_json } from './generated/design-kernel/design_kernel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function DevInspectorHarness({ editor }: { editor: Editor }) {
  const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  return (
    <DevInspector
      editor={editor}
      document={snap.doc}
      page={snap.page}
      selection={snap.selection}
      locale="en"
      syntax="css"
      onSyntaxChange={() => {}}
    />
  )
}

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

const editors: Editor[] = []
const mounts: { host: HTMLDivElement; root: Root }[] = []

afterEach(() => {
  while (mounts.length) {
    const item = mounts.pop()
    if (item) {
      act(() => item.root.unmount())
      item.host.remove()
    }
  }
  editors.forEach(editor => cancelImageCropEdit(editor))
  closeImageCrop()
  clearPlaceImageQueue()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounts.push({ host, root })
  return host
}

describe('#7133 figma-text-shortcuts list, indent, style detach, and caret span', () => {
  test('partial paragraph list switch preserves inherited textStyle.listLevel and outdented level 0', () => {
    const doc = blank('ListLevelInherit')
    doc.schemaVersion = 33
    const layer = node('text', 0, 0, 200, 80)
    layer.text = 'Alpha\nBeta'
    layer.textStyle = { ...defaultTextStyle(), list: 'bullet', listLevel: 2 }
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]
    const editor = makeEditor(doc)

    expect(commitFigmaTextCommand(editor, layer.id, 'text-numbered-list', [6, 10])).toBe(true)
    const after = editor.state.doc.nodes[layer.id]
    const betaRun = after.textRuns?.find(run => run.start === 6 && run.end === 10)
    expect(betaRun?.paragraph?.list).toBe('ordered')
    expect(betaRun?.paragraph?.listLevel).toBe(2)
    expect(() => validate_document_json(JSON.stringify(editor.state.doc))).not.toThrow()

    // Outdent Beta to level 0, then toggle Beta back to bullet: must stay level 0, not re-inherit level 2.
    expect(commitListIndent(editor, layer.id, [6, 10], -1)).toBe(true)
    expect(commitListIndent(editor, layer.id, [6, 10], -1)).toBe(true)
    expect(commitFigmaTextCommand(editor, layer.id, 'text-bullet-list', [6, 10])).toBe(true)
    const betaAfter = editor.state.doc.nodes[layer.id].textRuns?.find(run => run.start === 6 && run.end === 10)
    expect(betaAfter?.paragraph?.list).toBe('bullet')
    expect(betaAfter?.paragraph?.listLevel).toBe(0)
  })

  test('text-list-none strips listLevel so indented paragraphs can cancel lists without kernel rejection', () => {
    const doc = blank('ListNoneIndented')
    doc.schemaVersion = 33
    const layer = node('text', 0, 0, 200, 80)
    layer.text = 'First\nSecond'
    layer.textStyle = defaultTextStyle()
    layer.textRuns = [
      {
        start: 0,
        end: 5,
        paragraph: {
          align: 'start',
          minimumLineHeight: 0,
          maximumLineHeight: 0,
          spacing: 0,
          indent: 0,
          list: 'bullet',
          listLevel: 2,
        },
      },
    ]
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]
    const editor = makeEditor(doc)

    expect(commitFigmaTextCommand(editor, layer.id, 'text-list-none', [0, 5])).toBe(true)
    const firstRun = editor.state.doc.nodes[layer.id].textRuns?.find(run => run.start === 0 && run.end === 5)
    expect(firstRun?.paragraph?.list).toBe('none')
    expect(firstRun?.paragraph?.listLevel).toBeUndefined()
    expect(() => validate_document_json(JSON.stringify(editor.state.doc))).not.toThrow()
  })

  test('commitListIndent detaches Figma shared textStyle on valid indent and leaves it linked at bounds', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('ListIndentSharedStyle')
    doc.schemaVersion = 33
    const system = (doc.designSystem = emptySystem())
    system.styles.listStyle = {
      name: 'List Style',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 16, list: 'bullet', listLevel: 1 },
    }
    system.styles.maxListStyle = {
      name: 'Max List Style',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 16, list: 'bullet', listLevel: 4 },
    }
    const styled = node('text', 0, 0, 200, 40)
    styled.text = 'Item alpha'
    styled.styleRefs = { textStyle: 'listStyle' }
    const maxed = node('text', 0, 60, 200, 40)
    maxed.text = 'Item max'
    maxed.styleRefs = { textStyle: 'maxListStyle' }
    doc.nodes = { [styled.id]: styled, [maxed.id]: maxed }
    doc.pages[0].children = [styled.id, maxed.id]
    const editor = makeEditor(doc)

    expect(commitListIndent(editor, styled.id, [0, 10], 1)).toBe(true)
    expect(editor.state.doc.nodes[styled.id].styleRefs?.textStyle).toBeUndefined()
    expect(editor.state.doc.nodes[styled.id].textStyle?.listLevel).toBe(2)

    editor.undo()
    expect(editor.state.doc.nodes[styled.id].styleRefs?.textStyle).toBe('listStyle')
    expect(editor.state.doc.nodes[styled.id].textStyle?.listLevel).toBe(1)

    // At max indent (level 4), indent +1 must no-op without detaching the shared text style.
    expect(commitListIndent(editor, maxed.id, [0, 8], 1)).toBe(false)
    expect(editor.state.doc.nodes[maxed.id].styleRefs?.textStyle).toBe('maxListStyle')

    // Sketch mode locked ancestor still blocks commitListIndent.
    interfacePreference.set({ uiMode: 'sketch' })
    const frame = node('frame', 0, 120, 200, 60)
    frame.locked = true
    const nested = node('text', 10, 10, 120, 30)
    nested.text = 'Locked item'
    nested.textStyle = { ...defaultTextStyle(), list: 'bullet', listLevel: 1 }
    frame.children = [nested.id]
    editor.change('add locked parent', draft => {
      draft.nodes[frame.id] = frame
      draft.nodes[nested.id] = nested
      draft.pages[0].children.push(frame.id)
    })
    expect(commitListIndent(editor, nested.id, [0, 6], 1)).toBe(false)
    expect(editor.state.doc.nodes[nested.id].textStyle?.listLevel).toBe(1)
  })

  test('collapsed caret inside an unstyled gap of mixed rich text edits only that gap, not the whole layer', () => {
    const doc = blank('MixedRichCaret')
    doc.schemaVersion = 4
    const layer = node('text', 0, 0, 240, 40)
    layer.text = 'Hello World'
    layer.fontSize = 16
    layer.textStyle = defaultTextStyle()
    layer.textRuns = [{ start: 0, end: 5, weight: 700 }]
    const middle = node('text', 0, 60, 240, 40)
    middle.text = 'Hello Big World'
    middle.fontSize = 16
    middle.textStyle = defaultTextStyle()
    middle.textRuns = [
      { start: 0, end: 5, weight: 700 },
      { start: 10, end: 15, weight: 700 },
    ]
    const plain = node('text', 0, 120, 240, 40)
    plain.text = 'Plain text'
    plain.fontSize = 16
    plain.textStyle = defaultTextStyle()
    doc.nodes = { [layer.id]: layer, [middle.id]: middle, [plain.id]: plain }
    doc.pages[0].children = [layer.id, middle.id, plain.id]
    const editor = makeEditor(doc)

    // Caret at offset 8 (inside unstyled "World") increases only [5, 11].
    expect(commitFigmaTextCommand(editor, layer.id, 'increase-font-size', [8, 8])).toBe(true)
    const afterFirst = editor.state.doc.nodes[layer.id]
    expect(afterFirst.fontSize).toBe(16)
    expect(afterFirst.textRuns?.find(run => run.start === 0 && run.end === 5)?.fontSize).toBeUndefined()
    expect(afterFirst.textRuns?.find(run => run.start === 5 && run.end === 11)?.fontSize).toBe(17)

    // Repeating at the same caret continues modifying only [5, 11].
    expect(commitFigmaTextCommand(editor, layer.id, 'increase-font-size', [8, 8])).toBe(true)
    expect(editor.state.doc.nodes[layer.id].fontSize).toBe(16)
    expect(editor.state.doc.nodes[layer.id].textRuns?.find(run => run.start === 5 && run.end === 11)?.fontSize).toBe(18)

    // Caret in middle unstyled gap [5, 10] affects only [5, 10] for underline and weight.
    expect(commitFigmaTextCommand(editor, middle.id, 'toggle-text-underline', [7, 7])).toBe(true)
    const midRuns = editor.state.doc.nodes[middle.id].textRuns ?? []
    expect(midRuns.find(run => run.start === 5 && run.end === 10)?.underline).toBe(true)
    expect(midRuns.find(run => run.start === 0 && run.end === 5)?.underline).toBeUndefined()
    expect(midRuns.find(run => run.start === 10 && run.end === 15)?.underline).toBeUndefined()

    // Plain layer with no runs still updates whole-layer fontSize on collapsed caret.
    expect(commitFigmaTextCommand(editor, plain.id, 'increase-font-size', [2, 2])).toBe(true)
    expect(editor.state.doc.nodes[plain.id].fontSize).toBe(17)
  })
})

describe('#7132 image-editing rotated crop mode, exit deadlock, shared fill style detach, and video replace', () => {
  test('180° zoomed crop is classified as Crop and 90°/180°/flipped zoomed crops cleanly exit to Fill/Fit', () => {
    const base: Paint = { ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }
    const rot180Zoom3: Matrix = [-3, 0, 0, -3, 2, 2]
    const rot180Shrink: Matrix = [-0.5, 0, 0, -0.5, 0.75, 0.75]
    const rot90Zoom3: Matrix = [0, 3, -3, 0, 2, -1]
    const flipHZoom3: Matrix = [-3, 0, 0, 3, 2, -1]
    const flipVZoom3: Matrix = [3, 0, 0, -3, -1, 2]

    expect(isPureRotatedImageTransform(rot180Zoom3)).toBe(false)
    expect(imageFillMode({ ...base, transform: rot180Zoom3 })).toBe('crop')
    expect(isPureRotatedImageTransform(rot180Shrink)).toBe(false)
    expect(imageFillMode({ ...base, transform: rot180Shrink })).toBe('crop')

    // Uncropped 180° rotations (square, non-square Fit, non-square Fill) still stay Fill/Fit.
    expect(isPureRotatedImageTransform([-1, 0, 0, -1, 1, 1])).toBe(true)
    expect(imageFillMode({ ...base, transform: [-1, 0, 0, -1, 1, 1] })).toBe('fill')
    expect(isPureRotatedImageTransform([-0.5, 0, 0, -1, 0.75, 1])).toBe(true)
    expect(imageFillMode({ ...base, fit: 'contain', transform: [-0.5, 0, 0, -1, 0.75, 1] })).toBe('fit')

    for (const transform of [rot90Zoom3, rot180Zoom3, flipHZoom3, flipVZoom3]) {
      const toFill = applyImageFillMode({ ...base, transform }, 'fill')
      expect(toFill.fit).toBe('cover')
      expect(toFill.transform).toBeUndefined()
      expect(imageFillMode(toFill)).toBe('fill')

      const toFit = applyImageFillMode({ ...base, transform }, 'fit')
      expect(toFit.fit).toBe('contain')
      expect(toFit.transform).toBeUndefined()
      expect(imageFillMode(toFit)).toBe('fit')
    }
  })

  test('image crop commit and place-image fill detach shared styleRefs.fills without bouncing back', () => {
    const doc = blank('StyledImageCrop')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.theme = 'Default'
    system.variables.redVar = { name: 'Red', kind: 'color', collection: 'theme', values: { Default: '#ff0000' } }
    system.styles.imgStyle = {
      name: 'Image Style',
      kind: 'paint',
      value: [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }],
    }
    system.styles.redStyle = {
      name: 'Red Style',
      kind: 'paint',
      value: [paint('#ff0000')],
      bindings: { 'fills.0.color': 'redVar' },
    }
    const imgRect = node('rectangle', 0, 0, 200, 120)
    imgRect.styleRefs = { fills: 'imgStyle' }
    const redRect = node('rectangle', 240, 0, 120, 120)
    redRect.styleRefs = { fills: 'redStyle' }
    doc.nodes = { [imgRect.id]: imgRect, [redRect.id]: redRect }
    doc.pages[0].children = [imgRect.id, redRect.id]
    const editor = makeEditor(doc)
    editor.select([imgRect.id])

    const fillId = editor.state.doc.nodes[imgRect.id].fills[0].id
    expect(requestImageCrop(editor, imgRect.id, fillId)).toBe(true)
    const firstTransform: Matrix = [2, 0, 0, 2, -0.4, -0.4]
    const secondTransform: Matrix = [2.5, 0, 0, 2.5, -0.75, -0.75]
    // Two consecutive previews in the same drag ensure the detach survives base re-application.
    expect(previewImageCrop(editor, imgRect.id, fillId, firstTransform)).toBe(true)
    expect(previewImageCrop(editor, imgRect.id, fillId, secondTransform)).toBe(true)
    expect(commitImageCropEdit(editor)).toBe(true)

    const cropped = editor.state.doc.nodes[imgRect.id]
    expect(cropped.styleRefs?.fills).toBeUndefined()
    expect(cropped.fills[0].transform).toEqual(secondTransform)

    editor.undo()
    expect(editor.state.doc.nodes[imgRect.id].styleRefs?.fills).toBe('imgStyle')
    expect(editor.state.doc.nodes[imgRect.id].fills[0].transform).toBeUndefined()

    // Place Image into a rectangle linked to a solid color style detaches styleRefs.fills.
    expect(fillNodeWithPlacedImage(editor, redRect.id, { uri: PNG_1X1, width: 64, height: 64, name: 'photo.png' })).toBe(true)
    const placed = editor.state.doc.nodes[redRect.id]
    expect(placed.styleRefs?.fills).toBeUndefined()
    expect(placed.fills.some(f => f.kind === 'image' && f.image === PNG_1X1)).toBe(true)
    editor.undo()
    expect(editor.state.doc.nodes[redRect.id].styleRefs?.fills).toBe('redStyle')

    // Component instance child inheriting shared image style can also be cropped without bouncing back.
    const master = node('frame', 0, 200, 160, 120)
    master.component = { variants: {}, properties: {} }
    const photo = node('rectangle', 0, 0, 160, 120)
    photo.styleRefs = { fills: 'imgStyle' }
    master.children = [photo.id]
    editor.change('add component with styled image', draft => {
      draft.nodes[master.id] = master
      draft.nodes[photo.id] = photo
      draft.pages[0].children.push(master.id)
      stampKeys(draft, master.id)
      insertInstance(draft, master.id, draft.pages[0].id, { x: 200, y: 200 })
    })
    const instPhoto = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin && candidate.styleRefs?.fills === 'imgStyle',
    )
    expect(instPhoto).toBeDefined()
    const instFillId = instPhoto!.fills[0].id
    const instCrop: Matrix = [1.8, 0, 0, 1.8, -0.4, -0.4]
    expect(previewImageCrop(editor, instPhoto!.id, instFillId, instCrop)).toBe(true)
    expect(commitImageCropEdit(editor)).toBe(true)
    expect(editor.state.doc.nodes[instPhoto!.id].styleRefs?.fills).toBeUndefined()
    expect(editor.state.doc.nodes[instPhoto!.id].fills[0].transform).toEqual(instCrop)
  })

  test('replaceImageFill replaces a video paint with kind: image and removes video metadata', () => {
    const videoPaint = {
      ...paint('#000000'),
      kind: 'video',
      video: 'data:video/mp4;base64,AAAA',
      videoSettings: { autoplay: true, muted: true },
    } as unknown as Paint
    const replaced = replaceImageFill(videoPaint, PNG_1X1)
    expect(replaced.kind).toBe('image')
    expect(replaced.image).toBe(PNG_1X1)
    expect(replaced.video).toBeUndefined()
    expect(replaced.videoSettings).toBeUndefined()
  })
})

describe('#7131 pen-geometry topology, closed affordance/heal, 2-vertex smoothing, and Alt independent', () => {
  const emptyDraft = (): PenDraft => ({
    network: { vertices: [], edges: [], fillRule: 'evenodd' },
    last: null,
    first: null,
  })

  test('inserting a point on an open-path segment preserves active draft.last and avoids midpoint branching', () => {
    let draft = emptyDraft()
    draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
    draft = penPointerDown(draft, { x: 100, y: 0 }, false, 8).draft
    draft = penPointerDown(draft, { x: 100, y: 100 }, false, 8).draft
    const v2 = draft.last
    expect(v2).toBeTruthy()

    const inserted = penPointerDown(draft, { x: 50, y: 0 }, false, 8)
    expect(inserted.dragVertex).toBeTruthy()
    expect(inserted.dragVertex).not.toBe(v2)
    expect(inserted.draft.last).toBe(v2)
    expect(inserted.draft.network.vertices).toHaveLength(4)
    expect(inserted.draft.network.edges).toHaveLength(3)

    // Dragging handles on the newly inserted midpoint must not pollute outgoing for v2.
    const curvedMid = penHandleMove(inserted.draft, inserted.dragVertex as string, { x: 50, y: 0 }, { x: 65, y: 15 }, false, false, 2)
    expect(curvedMid.outgoing).toBeUndefined()

    const continued = penPointerDown(curvedMid, { x: 200, y: 100 }, false, 8)
    const addedEdge = continued.draft.network.edges.find(edge => edge.to === continued.dragVertex)
    expect(addedEdge?.from).toBe(v2)
    expect(addedEdge?.from).not.toBe(inserted.dragVertex)
  })

  test('closed draft affordances match penPointerDown: no close on vertices, insert works on edges, Option-delete preserves closed loop', () => {
    let draft = emptyDraft()
    draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
    draft = penPointerDown(draft, { x: 100, y: 0 }, false, 8).draft
    draft = penPointerDown(draft, { x: 100, y: 100 }, false, 8).draft
    draft = penPointerDown(draft, { x: 0, y: 100 }, false, 8).draft
    draft = penPointerDown(draft, { x: 0, y: 0 }, false, 8).draft
    expect(draft.closed).toBe(true)

    // Hovering another vertex on a closed path is not 'close'; clicking it is a no-op.
    expect(penAffordance(draft, { x: 100, y: 0 }, 8, false)).toBeNull()
    expect(penAffordance(draft, { x: 100, y: 0 }, 8, true)).toBe('delete')
    const onVertex = penPointerDown(draft, { x: 100, y: 0 }, false, 8)
    expect(onVertex.dragVertex).toBeNull()
    expect(onVertex.draft.network.vertices).toHaveLength(4)

    // Hovering an edge on a closed path advertises 'insert' and clicking actually inserts a vertex.
    expect(penAffordance(draft, { x: 50, y: 0 }, 8, false)).toBe('insert')
    const onEdge = penPointerDown(draft, { x: 50, y: 0 }, false, 8)
    expect(onEdge.dragVertex).toBeTruthy()
    expect(onEdge.draft.closed).toBe(true)
    expect(onEdge.draft.network.vertices).toHaveLength(5)
    expect(onEdge.draft.network.edges).toHaveLength(5)

    // Option-deleting a vertex on a closed square heals into a closed triangle with no stray edge on next click.
    const healed = penPointerDown(draft, { x: 100, y: 100 }, true, 8)
    expect(healed.healed).toBe(true)
    expect(healed.draft.network.vertices).toHaveLength(3)
    expect(healed.draft.network.edges).toHaveLength(3)
    expect(healed.draft.closed).toBe(true)
    expect(healed.draft.last).toBeNull()

    const stray = penPointerDown(healed.draft, { x: 250, y: 50 }, false, 8)
    expect(stray.dragVertex).toBeNull()
    expect(stray.draft.network.vertices).toHaveLength(3)
    expect(stray.draft.network.edges).toHaveLength(3)

    // Option-deleting a vertex on the straight triangle collapses to an open 1-edge segment (closed: false).
    const opened = penPointerDown(healed.draft, { x: 100, y: 0 }, true, 8)
    expect(opened.draft.network.vertices).toHaveLength(2)
    expect(opened.draft.network.edges).toHaveLength(1)
    expect(opened.draft.closed).toBe(false)
  })

  test('changeCurveModes synthesizes orthogonal handles on a 2-vertex straight loop and rejects degenerate zero-length loops', () => {
    const twoVtx: Network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 120, y: 0 },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'a' },
      ],
    }
    expect(changeCurveModes(twoVtx, ['a', 'b'], 'mirrored')).toBe(true)
    expect(twoVtx.curveModes).toEqual({ a: 'mirrored', b: 'mirrored' })
    const [e1, e2] = twoVtx.edges
    expect(e1.c1).toEqual({ x: 0, y: 40 })
    expect(e2.c2).toEqual({ x: 0, y: -40 })
    expect(e1.c2).toEqual({ x: 120, y: 40 })
    expect(e2.c1).toEqual({ x: 120, y: -40 })

    const degenerate: Network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'a', x: 10, y: 10 },
        { id: 'b', x: 10, y: 10 },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'a' },
      ],
    }
    expect(changeCurveModes(degenerate, ['a'], 'mirrored')).toBe(false)
    expect(degenerate.curveModes).toBeUndefined()
  })

  test('dragBezierHandle writes independent when Alt-shortening a collinear handle without explicit curveModes', () => {
    const network: Network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'z', x: -100, y: 0 },
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 100, y: 0 },
      ],
      edges: [
        { id: 'in', from: 'z', to: 'a', c2: { x: -30, y: 0 } },
        { id: 'out', from: 'a', to: 'b', c1: { x: 30, y: 0 } },
      ],
    }
    const shortened = dragBezierHandle(network, 'out', 'c1', { x: 15, y: 0 }, true)
    expect(shortened.curveModes?.a).toBe('independent')
    const rotated = dragBezierHandle(shortened, 'out', 'c1', { x: 0, y: 20 }, false)
    expect(rotated.edges.find(edge => edge.id === 'in')?.c2).toEqual({ x: -30, y: 0 })
  })
})

describe('#7130 dev-handoff box model, scaled CSS, indirect style tokens, and SwiftUI/Compose codegen', () => {
  test('devBoxModel and DevInspector report sideWeights when stroke.width === 0', () => {
    const doc = blank('SideWeightsDev')
    const card = node('frame', 0, 0, 120, 80)
    card.name = 'SideWeightCard'
    card.strokes = [{ ...stroke('#111111', 0), sideWeights: [0, 0, 3, 0] }]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]

    expect(devBoxModel(card, doc).border).toBe(3)

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = makeEditor(doc)
    editor.select([card.id])
    const host = mount(<DevInspectorHarness editor={editor} />)
    const boxModel = host.querySelector('[data-testid="dev-box-model"]')
    expect(boxModel?.getAttribute('data-border')).toBe('3')
    expect(host.textContent).toContain('0 / 0 / 3 / 0')
  })

  test('scaleNodeForStandaloneCss scales strokes[].sideWeights and effects under 2x ancestor scale', () => {
    const doc = blank('ScaledShadowCss')
    const group = node('group', 0, 0, 100, 100)
    group.transform = [2, 0, 0, 2, 0, 0]
    const box = node('rectangle', 0, 0, 50, 50)
    box.name = 'ScaledShadow'
    box.fills = [paint('#ffffff')]
    box.strokes = [{ ...stroke('#111111', 0), sideWeights: [0, 0, 2, 0] }]
    box.effects = [
      {
        id: 'fx-shadow',
        kind: 'shadow',
        visible: true,
        x: 2,
        y: 4,
        radius: 8,
        spread: 1,
        color: '#000000',
        opacity: 0.5,
        amount: 0,
      },
      {
        id: 'fx-blur',
        kind: 'blur',
        visible: true,
        x: 0,
        y: 0,
        radius: 6,
        spread: 0,
        color: '#000000',
        opacity: 1,
        amount: 0,
      },
    ]
    group.children = [box.id]
    doc.nodes = { [group.id]: group, [box.id]: box }
    doc.pages[0].children = [group.id]

    expect(devBoxModel(box, doc).border).toBe(4)
    const css = devHandoffCode(doc, doc.pages[0].id, [box.id], 'css')
    expect(css.error).toBeUndefined()
    expect(css.text).toContain('width:100px')
    expect(css.text).toContain('height:100px')
    expect(css.text).toContain('border-width:0px 0px 4px 0px')
    expect(css.text).toContain('box-shadow:4px 8px 16px 2px')
    expect(css.text).toContain('blur(12px)')
  })

  test('devTokenRows expands codeSyntax of variables bound indirectly through shared styles', () => {
    const doc = blank('StyledTokenRows')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.brand = { name: 'Brand', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.brand = 'Light'
    system.variables.brand = {
      name: 'Brand',
      kind: 'color',
      collection: 'brand',
      values: { Light: '#2563eb' },
      codeSyntax: { WEB: 'var(--brand)', iOS: 'Color.brand', ANDROID: 'BrandColor' },
    }
    system.styles.brandFill = {
      name: 'Brand Fill',
      kind: 'paint',
      value: [paint('#2563eb')],
      bindings: { 'fills.0.color': 'brand' },
    }
    const styled = node('rectangle', 0, 0, 80, 40)
    styled.name = 'StyledTokenBox'
    styled.styleRefs = { fills: 'brandFill' }
    const stroked = node('rectangle', 100, 0, 80, 40)
    stroked.styleRefs = { strokes: 'brandFill' }
    doc.nodes = { [styled.id]: styled, [stroked.id]: stroked }
    doc.pages[0].children = [styled.id, stroked.id]

    expect(devTokenRows(doc, styled)).toEqual([
      { path: 'fills', name: 'Brand Fill' },
      { path: 'fills.0.color', name: 'Brand', web: 'var(--brand)', ios: 'Color.brand', android: 'BrandColor' },
    ])
    expect(devTokenRows(doc, stroked)).toEqual([
      { path: 'strokes', name: 'Brand Fill' },
      { path: 'strokes.0.paint.color', name: 'Brand', web: 'var(--brand)', ios: 'Color.brand', android: 'BrandColor' },
    ])

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = makeEditor(doc)
    editor.select([styled.id])
    const host = mount(<DevInspectorHarness editor={editor} />)
    expect(host.textContent).toContain('var(--brand)')
  })

  test('SwiftUI/Compose public API emits valid gradient syntax, preserves Row/Column align/justify, and reads sideWeights', () => {
    const doc = blank('MobileCodegen')
    const radial = node('rectangle', 0, 0, 120, 80)
    radial.fills = [
      {
        ...paint('#ff0000', 'radial'),
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: '#00ff00' },
        ],
      },
    ]
    radial.strokes = [{ ...stroke('#111111', 0), sideWeights: [0, 0, 4, 0] }]

    const linear = node('rectangle', 140, 0, 100, 60)
    linear.fills = [
      {
        ...paint('#ff0000', 'linear'),
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: '#00ff00' },
        ],
      },
    ]
    linear.strokes = [{ ...stroke('#111111', 0), sideWeights: [0, 0, 4, 0] }]

    const row = node('frame', 0, 120, 240, 60)
    row.layout = { ...defaultLayout(), mode: 'horizontal', align: 'center', justify: 'space-between', gap: 12, wrap: false }
    const child = node('rectangle', 0, 0, 40, 40)
    row.children = [child.id]

    const col = node('frame', 0, 200, 120, 200)
    col.layout = { ...defaultLayout(), mode: 'vertical', align: 'end', justify: 'center', gap: 8, wrap: false }
    const child2 = node('rectangle', 0, 0, 40, 40)
    col.children = [child2.id]

    doc.nodes = {
      [radial.id]: radial,
      [linear.id]: linear,
      [row.id]: row,
      [child.id]: child,
      [col.id]: col,
      [child2.id]: child2,
    }
    doc.pages[0].children = [radial.id, linear.id, row.id, col.id]

    const swiftRadial = devHandoffCode(doc, doc.pages[0].id, [radial.id], 'swiftui').text
    expect(swiftRadial).toContain('RadialGradient(stops: [Gradient.Stop(color: Color(red: 1, green: 0, blue: 0, opacity: 1), location: 0), Gradient.Stop(color: Color(red: 0, green: 1, blue: 0, opacity: 1), location: 1)]')
    expect(swiftRadial).toContain('center: .center, startRadius: 0, endRadius: 60)')
    expect(swiftRadial).not.toContain('startPoint:')
    expect(swiftRadial).toContain('.overlay(alignment: .bottom)')
    expect(swiftRadial).toContain('.frame(height: 4)')
    expect(swiftRadial).not.toContain('.overlay(alignment: .top)')

    const composeLinear = devHandoffCode(doc, doc.pages[0].id, [linear.id], 'compose').text
    expect(composeLinear).toContain('Brush.linearGradient(colorStops = arrayOf(0f to Color(0xFFFF0000), 1f to Color(0xFF00FF00)), start = Offset(')
    expect(composeLinear).toContain('start = Offset(0f, size.height), end = Offset(size.width, size.height), strokeWidth = 4.dp.toPx()')
    expect(composeLinear.match(/drawLine\(/g)).toHaveLength(1)

    const composeRadial = devHandoffCode(doc, doc.pages[0].id, [radial.id], 'compose').text
    expect(composeRadial).toContain('Brush.radialGradient(colorStops = arrayOf(0f to Color(0xFFFF0000), 1f to Color(0xFF00FF00)))')

    const composeRow = devHandoffCode(doc, doc.pages[0].id, [row.id], 'compose').text
    expect(composeRow).toContain('Row(horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically)')

    const composeCol = devHandoffCode(doc, doc.pages[0].id, [col.id], 'compose').text
    expect(composeCol).toContain('Column(verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.End)')
  })
})

describe('#7129 shared-style-apply delete preserves unmodified instance inheritance and includeAlignment:false', () => {
  test('deleteSharedStyleInDraft does not freeze unmodified instances while materializing explicit overrides', () => {
    const doc = blank('StyleDeleteInheritance')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles.primary = { name: 'Primary Blue', kind: 'paint', value: [paint('#2563eb')] }
    system.styles.secondary = { name: 'Secondary Green', kind: 'paint', value: [paint('#16a34a')] }

    const master = node('frame', 0, 0, 160, 100)
    master.name = 'CardMaster'
    master.component = { variants: {}, properties: {} }
    master.styleRefs = { fills: 'primary' }
    const bg = node('rectangle', 10, 10, 80, 40)
    bg.name = 'Bg'
    bg.styleRefs = { fills: 'primary' }
    const badge = node('rectangle', 100, 10, 40, 40)
    badge.name = 'Badge'
    badge.styleRefs = { fills: 'secondary' }
    master.children = [bg.id, badge.id]
    doc.nodes = { [master.id]: master, [bg.id]: bg, [badge.id]: badge }
    doc.pages[0].children = [master.id]
    stampKeys(doc, master.id)

    const cleanInstId = insertInstance(doc, master.id, doc.pages[0].id, { x: 200, y: 0 })
    const overriddenInstId = insertInstance(doc, master.id, doc.pages[0].id, { x: 400, y: 0 })
    const badgeKey = doc.nodes[badge.id].componentKey as string
    const bgKey = doc.nodes[bg.id].componentKey as string
    doc.nodes[overriddenInstId].instance!.overrides[badgeKey] = { styleRefs: { fills: 'primary' } }

    const editor = makeEditor(doc)
    expect(editor.state.doc.nodes[cleanInstId].instance?.overrides).toEqual({})

    const deleted = editor.change('删除共享样式', draft => {
      deleteSharedStyleInDraft(draft, 'primary')
    })
    expect(deleted.status).toBe('committed')
    expect(editor.state.doc.designSystem?.styles.primary).toBeUndefined()
    // Unmodified instance must keep empty overrides (both root and child).
    expect(editor.state.doc.nodes[cleanInstId].instance?.overrides).toEqual({})
    // Explicit override on Badge materialized #2563eb and suppressed master's secondary style.
    const badgeOverride = editor.state.doc.nodes[overriddenInstId].instance?.overrides[badgeKey]
    expect((badgeOverride?.fills as Paint[] | undefined)?.[0]?.color).toBe('#2563eb')
    expect(badgeOverride?.styleRefs).toEqual({})

    // Updating master Bg and master root propagates immediately to the unmodified instance.
    editor.update([bg.id], target => { target.fills = [paint('#ef4444')] }, '改母版色')
    editor.update([master.id], target => { target.fills = [paint('#f97316')] }, '改母版根色')

    const cleanBg = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === cleanInstId && candidate.instanceOrigin.key === bgKey,
    )
    const overriddenBadge = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === overriddenInstId && candidate.instanceOrigin.key === badgeKey,
    )
    expect(editor.state.doc.nodes[bg.id].fills[0].color).toBe('#ef4444')
    expect(cleanBg?.fills[0].color).toBe('#ef4444')
    expect(editor.state.doc.nodes[cleanInstId].fills[0].color).toBe('#f97316')
    expect(overriddenBadge?.fills[0].color).toBe('#2563eb')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('detachSharedStyleFieldInDraft and deleteSharedStyleInDraft preserve local alignment when includeAlignment is false', () => {
    const doc = blank('IncludeAlignmentFalse')
    doc.schemaVersion = 26
    const system = (doc.designSystem = emptySystem())
    system.styles.headingNoAlign = {
      name: 'Heading No Align',
      kind: 'text',
      value: {
        ...defaultTextStyle(),
        includeAlignment: false,
        align: 'start',
        verticalAlign: 'top',
        fontSize: 24,
        weight: 700,
      },
    }
    const label = node('text', 0, 0, 160, 40)
    label.text = 'Centered'
    label.textStyle = { ...defaultTextStyle(), align: 'center', verticalAlign: 'center' }
    label.styleRefs = { textStyle: 'headingNoAlign' }

    const master = node('frame', 0, 100, 180, 60)
    master.component = { variants: {}, properties: {} }
    const childText = node('text', 10, 10, 140, 30)
    childText.text = 'Slot'
    childText.textStyle = { ...defaultTextStyle(), align: 'end', verticalAlign: 'bottom' }
    master.children = [childText.id]

    doc.nodes = { [label.id]: label, [master.id]: master, [childText.id]: childText }
    doc.pages[0].children = [label.id, master.id]
    stampKeys(doc, master.id)
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 220, y: 100 })
    const childKey = doc.nodes[childText.id].componentKey as string
    doc.nodes[instId].instance!.overrides[childKey] = { styleRefs: { textStyle: 'headingNoAlign' } }

    expect(detachSharedStyleFieldInDraft(doc.nodes[label.id], 'textStyle', doc)).toBe(true)
    expect(doc.nodes[label.id].textStyle?.align).toBe('center')
    expect(doc.nodes[label.id].textStyle?.verticalAlign).toBe('center')
    expect(doc.nodes[label.id].textStyle?.weight).toBe(700)
    expect(doc.nodes[label.id].fontSize).toBe(24)

    expect(deleteSharedStyleInDraft(doc, 'headingNoAlign')).toBe(true)
    const instOverrideTextStyle = doc.nodes[instId].instance?.overrides[childKey]?.textStyle as
      { align?: string; verticalAlign?: string; weight?: number } | undefined
    expect(instOverrideTextStyle?.align).toBe('end')
    expect(instOverrideTextStyle?.verticalAlign).toBe('bottom')
    expect(instOverrideTextStyle?.weight).toBe(700)
  })
})

describe('#7157 Figma stack to grid column track template matches actual column/row counts', () => {
  function LayoutHarness({ instance, id }: { instance: Editor; id: string }) {
    const snap = useSyncExternalStore(instance.subscribe, instance.panelSnapshot)
    const current = snap.doc.nodes[id]
    return <LayoutPanel editor={instance} node={current} ids={[id]} uiMode="figma" />
  }

  test('switching a 5-child vertical stack via wrap to grid shows 1fr column template placeholder instead of repeat(3, 1fr)', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('StackToGrid')
    const stack = node('frame', 0, 0, 192, 411.2)
    stack.name = '层叠'
    stack.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      gap: 12,
      lineGap: 12,
      padding: [16, 16, 16, 16],
    }
    const items = Array.from({ length: 5 }, (_, index) => {
      const child = node('rectangle', 0, 0, 160, 64)
      child.name = `Item ${index + 1}`
      doc.nodes[child.id] = child
      return child.id
    })
    stack.children = items
    doc.nodes[stack.id] = stack
    doc.pages[0].children = [stack.id]
    const editor = makeEditor(doc)
    editor.select([stack.id])

    const host = mount(
      <PendingEditContext.Provider value={editor}>
        <LayoutHarness instance={editor} id={stack.id} />
      </PendingEditContext.Provider>,
    )

    // Click Wrap first, then Grid, reproducing the exact #7157 flow.
    const wrapBtn = host.querySelector<HTMLButtonElement>('button[aria-label="自动换行"]')
    expect(wrapBtn).not.toBeNull()
    act(() => { wrapBtn?.click() })
    const gridBtn = host.querySelector<HTMLButtonElement>('button[aria-label="网格布局"]')
    expect(gridBtn).not.toBeNull()
    act(() => { gridBtn?.click() })

    const updated = editor.state.doc.nodes[stack.id].layout
    expect(updated?.mode).toBe('grid')
    expect(updated?.columns).toBe(1)

    const colCountInput = host.querySelector<HTMLInputElement>('input[aria-label="列数"]')
    const rowCountInput = host.querySelector<HTMLInputElement>('input[aria-label="行数"]')
    const colTemplateInput = host.querySelector<HTMLInputElement>('input[aria-label="列轨道模板"]')
    const rowTemplateInput = host.querySelector<HTMLInputElement>('input[aria-label="行轨道模板"]')
    expect(colCountInput?.value).toBe('1')
    expect(rowCountInput?.value).toBe('5')
    expect(colTemplateInput?.value).toBe('')
    expect(colTemplateInput?.placeholder).toBe('1fr')
    expect(colTemplateInput?.placeholder).not.toBe('repeat(3, 1fr)')
    expect(rowTemplateInput?.value).toBe('')
    expect(rowTemplateInput?.placeholder).toBe('repeat(5, hug)')

    // Updating columns to 2 updates both column and row placeholders dynamically.
    act(() => {
      editor.update([stack.id], target => {
        if (target.layout) target.layout.columns = 2
      }, '改列数')
    })
    expect(host.querySelector<HTMLInputElement>('input[aria-label="列轨道模板"]')?.placeholder).toBe('repeat(2, 1fr)')
    expect(host.querySelector<HTMLInputElement>('input[aria-label="行轨道模板"]')?.placeholder).toBe('repeat(3, hug)')

    // Enabling fillRows updates the implicit row template placeholder from hug to 1fr.
    act(() => {
      editor.update([stack.id], target => {
        if (target.layout) target.layout.fillRows = true
      }, '行均分')
    })
    expect(host.querySelector<HTMLInputElement>('input[aria-label="行轨道模板"]')?.placeholder).toBe('repeat(3, 1fr)')
  })

  test('switching a 4-child horizontal stack to grid shows repeat(4, 1fr) columns and hug single-row placeholder', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('HStackToGrid')
    const stack = node('frame', 0, 0, 420, 80)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, lineGap: 8 }
    stack.children = Array.from({ length: 4 }, (_, index) => {
      const child = node('rectangle', 0, 0, 80, 40)
      child.name = `Col ${index + 1}`
      doc.nodes[child.id] = child
      return child.id
    })
    doc.nodes[stack.id] = stack
    doc.pages[0].children = [stack.id]
    const editor = makeEditor(doc)
    editor.select([stack.id])

    const host = mount(
      <PendingEditContext.Provider value={editor}>
        <LayoutHarness instance={editor} id={stack.id} />
      </PendingEditContext.Provider>,
    )

    const gridBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Grid layout"]')
    act(() => { gridBtn?.click() })

    expect(editor.state.doc.nodes[stack.id].layout?.columns).toBe(4)
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Column tracks"]')?.placeholder).toBe('repeat(4, 1fr)')
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Row tracks"]')?.placeholder).toBe('hug')
  })
})
