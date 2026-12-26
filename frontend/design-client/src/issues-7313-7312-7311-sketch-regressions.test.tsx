// @vitest-environment jsdom
// Regressions for P1 Sketch issues #7313 (Rotate Copies on mask layers),
// #7312 (multi-frame Adjust content on resize = OFF + MultiSelectionInspector toggle),
// and #7311 (Stack stacking order switching preserving sibling mask chains).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { VectorEngine, binfmt_decode, binfmt_encode } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint, stroke, validateDocument, type DesignDocument, type Matrix } from './model'
import { owningSiblingMask } from './mask-chain'
import { applySketchRotateCopies, rotateCopiesTarget } from './sketch-rotate-copies'
import { applySketchFrameResizePatches, setSketchFrameAdjustsContent, sketchFrameAdjustsContent } from './sketch-frame-resize'
import { resolveFrameResizePatches } from './canvas-gesture-resize'
import { nudgeSelectionDimensions } from './canvas-workflow-shortcuts'
import { selectionGesturePatches } from './selection-transform'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { LayoutPanel } from './LayoutPanel'
import { PendingEditContext } from './pending-edit-context'
import { editSketchStack } from './sketch-stack-commands'
import { reorderStackChildrenForOrderChange } from './sketch-stack-order'
import { worldMatrix } from './geometry'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []
const previousPreference = interfacePreference.getSnapshot()

beforeEach(() => {
  document.body.replaceChildren()
  interfacePreference.reset()
})

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set(previousPreference)
  document.body.replaceChildren()
})

function editorFor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  act(() => { root.render(element) })
  return host
}

function renderRgba(document: DesignDocument, width: number, height: number, tiled = false): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    const options = JSON.stringify({
      pageId: document.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'figma',
    })
    return tiled ? engine.assemble_tiled_rgba(options, 'null') : engine.render_rgba(options)
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, x: number, y: number, width: number): number[] {
  const offset = (y * width + x) * 4
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]
}

function expectValidDocument(doc: DesignDocument) {
  expect(() => validateDocument(doc)).not.toThrow()
}

function setInputValueAndCommit(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  act(() => {
    input.focus()
    descriptor?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

// ---------------------------------------------------------------------------
// Issue #7313: Sketch Rotate Copies on mask: true layers
// ---------------------------------------------------------------------------

test('#7313 Rotate Copies on a shape mask combines into one unified mask without blackening the original', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('rotate-mask-7313')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 260, 260)
  frame.fills = []
  const maskBar = node('rectangle', 110, 40, 40, 180)
  maskBar.name = 'Vertical Mask Bar'
  maskBar.fills = [paint('#0f172a')]
  maskBar.mask = true
  maskBar.maskType = 'shape'
  const redContent = node('rectangle', 20, 20, 220, 220)
  redContent.name = 'Red Content'
  redContent.fills = [paint('#ef4444')]
  frame.children = [maskBar.id, redContent.id]
  doc.nodes = { [frame.id]: frame, [maskBar.id]: maskBar, [redContent.id]: redContent }
  doc.pages[0].children = [frame.id]

  const editor = editorFor(doc)
  // Baseline pixel check before rotate copies: vertical arm red, horizontal arm transparent.
  const beforeRgba = renderRgba(editor.authoredDocument, 260, 260)
  expect(pixelAt(beforeRgba, 130, 60, 260)).toEqual([239, 68, 68, 255])
  expect(pixelAt(beforeRgba, 60, 130, 260)).toEqual([0, 0, 0, 0])
  expect(pixelAt(beforeRgba, 30, 30, 260)).toEqual([0, 0, 0, 0])

  const beforeDoc = editor.authoredDocument
  editor.select([maskBar.id])
  const target = rotateCopiesTarget(editor)
  expect(target).not.toBeNull()
  const result = applySketchRotateCopies(editor, target!, 3)
  expect(result?.status).toBe('committed')

  const afterDoc = editor.authoredDocument
  expectValidDocument(afterDoc)

  // Only ONE mask sibling sits below Red Content (never 4 stacked masks).
  const frameChildren = afterDoc.nodes[frame.id].children
  expect(frameChildren).toHaveLength(2)
  expect(frameChildren[1]).toBe(redContent.id)
  const combinedMaskId = frameChildren[0]
  const combinedMask = afterDoc.nodes[combinedMaskId]
  expect(combinedMask.mask).toBe(true)
  expect(combinedMask.maskType).toBe('shape')
  expect(combinedMask.booleanOperation).toBe('union')
  expect(combinedMask.name).toBe('Vertical Mask Bar')
  expect(combinedMask.children).toHaveLength(4)
  for (const operandId of combinedMask.children) {
    expect(afterDoc.nodes[operandId].mask).toBe(false)
    expect(afterDoc.nodes[operandId].maskType).toBeUndefined()
  }
  expect(editor.state.selection).toEqual([combinedMaskId])
  expect(owningSiblingMask(afterDoc, frame.id, redContent.id)?.mask.id).toBe(combinedMaskId)

  // Exact pixel check with real Rust WASM (both direct and tiled).
  const direct = renderRgba(afterDoc, 260, 260, false)
  const tiled = renderRgba(afterDoc, 260, 260, true)
  expect(Buffer.compare(direct, tiled)).toBe(0)
  // Original vertical arm stays masked red (NOT solid black #0f172a).
  expect(pixelAt(direct, 130, 60, 260)).toEqual([239, 68, 68, 255])
  // Rotated horizontal arms also clip red content.
  expect(pixelAt(direct, 60, 130, 260)).toEqual([239, 68, 68, 255])
  expect(pixelAt(direct, 200, 130, 260)).toEqual([239, 68, 68, 255])
  // Center of cross is red.
  expect(pixelAt(direct, 130, 130, 260)).toEqual([239, 68, 68, 255])
  // Corners outside the cross stay clipped transparent.
  expect(pixelAt(direct, 30, 30, 260)).toEqual([0, 0, 0, 0])
  expect(pixelAt(direct, 225, 225, 260)).toEqual([0, 0, 0, 0])

  // .fd binary round-trip keeps exact structure and pixels.
  const reopened = JSON.parse(binfmt_decode(binfmt_encode(JSON.stringify(afterDoc)))) as DesignDocument
  expectValidDocument(reopened)
  expect(Buffer.compare(renderRgba(reopened, 260, 260), direct)).toBe(0)

  // Single undo restores the original uncombined mask bar.
  editor.undo()
  expect(editor.authoredDocument).toEqual(beforeDoc)
  expect(pixelAt(renderRgba(editor.authoredDocument, 260, 260), 60, 130, 260)).toEqual([0, 0, 0, 0])
})

test('#7313 Rotate Copies preserves hidden shape mask, alpha mask group, stroke-only mask, and mixed selection', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })

  // 1. Hidden shape mask (visible: false) still clips into a red cross without underpaint.
  {
    const doc = blank('hidden-shape-mask')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 260, 260)
    frame.fills = []
    const maskBar = node('rectangle', 110, 40, 40, 180)
    maskBar.fills = [paint('#0f172a')]
    maskBar.mask = true
    maskBar.maskType = 'shape'
    maskBar.visible = false
    const red = node('rectangle', 20, 20, 220, 220)
    red.fills = [paint('#ef4444')]
    frame.children = [maskBar.id, red.id]
    doc.nodes = { [frame.id]: frame, [maskBar.id]: maskBar, [red.id]: red }
    doc.pages[0].children = [frame.id]

    const editor = editorFor(doc)
    editor.select([maskBar.id])
    const target = rotateCopiesTarget(editor)!
    expect(applySketchRotateCopies(editor, target, 3)?.status).toBe('committed')
    const after = editor.authoredDocument
    expectValidDocument(after)
    const wrapper = after.nodes[after.nodes[frame.id].children[0]]
    expect(wrapper.mask).toBe(true)
    expect(wrapper.visible).toBe(false)
    expect(wrapper.children.every(id => after.nodes[id].visible)).toBe(true)
    const rgba = renderRgba(after, 260, 260)
    expect(pixelAt(rgba, 130, 60, 260)).toEqual([239, 68, 68, 255])
    expect(pixelAt(rgba, 60, 130, 260)).toEqual([239, 68, 68, 255])
    expect(pixelAt(rgba, 30, 30, 260)).toEqual([0, 0, 0, 0])
  }

  // 2. Alpha mask wraps into a single mask group (preserving per-copy fills) and clips into a cross.
  {
    const doc = blank('alpha-mask-rotate')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 260, 260)
    frame.fills = []
    const maskBar = node('rectangle', 110, 40, 40, 180)
    maskBar.fills = [paint('#0f172a')]
    maskBar.mask = true
    maskBar.maskType = 'alpha'
    const red = node('rectangle', 20, 20, 220, 220)
    red.fills = [paint('#ef4444')]
    frame.children = [maskBar.id, red.id]
    doc.nodes = { [frame.id]: frame, [maskBar.id]: maskBar, [red.id]: red }
    doc.pages[0].children = [frame.id]

    const editor = editorFor(doc)
    editor.select([maskBar.id])
    const target = rotateCopiesTarget(editor)!
    expect(applySketchRotateCopies(editor, target, 3)?.status).toBe('committed')
    const after = editor.authoredDocument
    expectValidDocument(after)
    expect(after.nodes[frame.id].children).toHaveLength(2)
    const wrapper = after.nodes[after.nodes[frame.id].children[0]]
    expect(wrapper.kind).toBe('group')
    expect(wrapper.mask).toBe(true)
    expect(wrapper.maskType).toBe('alpha')
    expect(wrapper.children).toHaveLength(4)
    expect(wrapper.children.every(id => !after.nodes[id].mask)).toBe(true)
    const rgba = renderRgba(after, 260, 260)
    expect(pixelAt(rgba, 130, 60, 260)).toEqual([239, 68, 68, 255])
    expect(pixelAt(rgba, 60, 130, 260)).toEqual([239, 68, 68, 255])
    expect(pixelAt(rgba, 30, 30, 260)).toEqual([0, 0, 0, 0])
  }

  // 3. Stroke-only shape mask does not promote border paint into a solid fill.
  {
    const doc = blank('stroke-only-mask')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 260, 260)
    frame.fills = []
    const maskBar = node('rectangle', 110, 40, 40, 180)
    maskBar.fills = []
    maskBar.strokes = [stroke('#111827', 2)]
    maskBar.mask = true
    maskBar.maskType = 'shape'
    frame.children = [maskBar.id]
    doc.nodes = { [frame.id]: frame, [maskBar.id]: maskBar }
    doc.pages[0].children = [frame.id]

    const editor = editorFor(doc)
    editor.select([maskBar.id])
    const target = rotateCopiesTarget(editor)!
    expect(applySketchRotateCopies(editor, target, 1)?.status).toBe('committed')
    const after = editor.authoredDocument
    expectValidDocument(after)
    const wrapper = after.nodes[after.nodes[frame.id].children[0]]
    expect(wrapper.booleanOperation).toBe('union')
    expect(wrapper.mask).toBe(true)
    expect(wrapper.fills).toEqual([])
    expect(wrapper.strokes).toHaveLength(1)
  }

  // 4. Mixed selection [maskBar, normalRect] combines mask copies into one mask while keeping normalRect copies as siblings.
  {
    const doc = blank('mixed-mask-rotate')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 260, 260)
    frame.fills = []
    const maskBar = node('rectangle', 110, 40, 40, 180)
    maskBar.fills = [paint('#0f172a')]
    maskBar.mask = true
    maskBar.maskType = 'shape'
    const dot = node('rectangle', 120, 50, 20, 20)
    dot.fills = [paint('#3b82f6')]
    frame.children = [maskBar.id, dot.id]
    doc.nodes = { [frame.id]: frame, [maskBar.id]: maskBar, [dot.id]: dot }
    doc.pages[0].children = [frame.id]

    const editor = editorFor(doc)
    editor.select([maskBar.id, dot.id])
    const target = rotateCopiesTarget(editor)!
    expect(applySketchRotateCopies(editor, target, 2)?.status).toBe('committed')
    const after = editor.authoredDocument
    expectValidDocument(after)
    const maskSiblings = after.nodes[frame.id].children.filter(id => after.nodes[id].mask)
    expect(maskSiblings).toHaveLength(1)
    expect(after.nodes[frame.id].children).toHaveLength(4) // 1 combined mask + 3 dots
  }
})

// ---------------------------------------------------------------------------
// Issue #7312: Multi-frame Adjust content on resize = OFF across all paths
// ---------------------------------------------------------------------------

function makeMultiFrameResizeFixture(resizesA: boolean, resizesB: boolean) {
  const doc = blank('multi-frame-resizes-content-7312')
  doc.schemaVersion = 38

  const frameA = node('frame', 0, 0, 200, 140)
  frameA.name = 'Artboard A'
  const badgeA = node('rectangle', 140, 20, 40, 30)
  badgeA.name = 'Badge A'
  badgeA.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 200, referenceHeight: 140 }
  const barA = node('rectangle', 20, 80, 100, 24)
  barA.name = 'Bar A'
  barA.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'fixed' }
  const nestedGroup = node('group', 140, 90, 40, 20)
  const nestedPin = node('rectangle', 0, 0, 40, 20)
  nestedPin.constraints = { horizontal: 'end', vertical: 'end', frameScoped: true, referenceWidth: 200, referenceHeight: 140 }
  nestedGroup.children = [nestedPin.id]
  frameA.children = [badgeA.id, barA.id, nestedGroup.id]

  const frameB = node('frame', 250, 0, 200, 140)
  frameB.name = 'Artboard B'
  const badgeB = node('rectangle', 140, 20, 40, 30)
  badgeB.name = 'Badge B'
  badgeB.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 200, referenceHeight: 140 }
  frameB.children = [badgeB.id]

  doc.nodes = {
    [frameA.id]: frameA,
    [badgeA.id]: badgeA,
    [barA.id]: barA,
    [nestedGroup.id]: nestedGroup,
    [nestedPin.id]: nestedPin,
    [frameB.id]: frameB,
    [badgeB.id]: badgeB,
  }
  doc.pages[0].children = [frameA.id, frameB.id]
  setSketchFrameAdjustsContent(doc, frameA, resizesA)
  setSketchFrameAdjustsContent(doc, frameB, resizesB)
  return { doc, frameA, badgeA, barA, nestedPin, frameB, badgeB }
}

test('#7312 MultiSelectionInspector renders Adjust content on resize (incl. mixed state) and honors OFF on W/H edit', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, frameA, badgeA, barA, frameB, badgeB } = makeMultiFrameResizeFixture(false, false)
  const editor = editorFor(doc)
  editor.select([frameA.id, frameB.id])
  const before = editor.authoredDocument

  const host = mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[frameA.id], editor.state.doc.nodes[frameB.id]]} />
    </PendingEditContext.Provider>,
  )

  const adjustCheck = host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="调整大小时调整内容"]')
  expect(adjustCheck).not.toBeNull()
  expect(adjustCheck!.checked).toBe(false)
  expect(adjustCheck!.indeterminate).toBe(false)

  // Commit W = 260 in MultiSelectionInspector.
  const widthInput = host.querySelector<HTMLInputElement>('input[aria-label="W"]')
  expect(widthInput).not.toBeNull()
  setInputValueAndCommit(widthInput!, '260')

  const after = editor.state.doc
  expectValidDocument(editor.authoredDocument)
  expect(after.nodes[frameA.id].width).toBeCloseTo(260, 4)
  expect(after.nodes[frameB.id].width).toBeCloseTo(260, 4)
  // Pinned children stay at x=140 (NOT shifted to 200).
  expect(after.nodes[badgeA.id].transform[4]).toBeCloseTo(140, 4)
  expect(after.nodes[badgeB.id].transform[4]).toBeCloseTo(140, 4)
  // Relative bar keeps width=100 and rebases widthRatio to 100/260.
  expect(after.nodes[barA.id].width).toBeCloseTo(100, 4)
  expect(after.nodes[barA.id].sizing?.width).toBe('relative')
  expect(after.nodes[barA.id].sizing?.widthRatio).toBeCloseTo(100 / 260, 6)

  // Commit H = 190 as well to verify vertical resizesContent = OFF handling.
  const heightInput = host.querySelector<HTMLInputElement>('input[aria-label="H"]')
  expect(heightInput).not.toBeNull()
  setInputValueAndCommit(heightInput!, '190')
  expect(editor.state.doc.nodes[frameA.id].height).toBeCloseTo(190, 4)
  expect(editor.state.doc.nodes[frameB.id].height).toBeCloseTo(190, 4)
  expect(editor.state.doc.nodes[badgeA.id].transform[4]).toBeCloseTo(140, 4)
  expect(editor.state.doc.nodes[badgeB.id].transform[4]).toBeCloseTo(140, 4)

  // Undo twice restores both frames and children.
  act(() => { editor.undo(); editor.undo() })
  expect(editor.authoredDocument).toEqual(before)

  // Mixed state: FrameA = false, FrameB = true.
  const mixed = makeMultiFrameResizeFixture(false, true)
  const mixedEditor = editorFor(mixed.doc)
  mixedEditor.select([mixed.frameA.id, mixed.frameB.id])
  const mixedHost = mount(
    <PendingEditContext.Provider value={mixedEditor}>
      <MultiSelectionInspector
        editor={mixedEditor}
        nodes={[mixedEditor.state.doc.nodes[mixed.frameA.id], mixedEditor.state.doc.nodes[mixed.frameB.id]]}
      />
    </PendingEditContext.Provider>,
  )
  const mixedCheck = mixedHost.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="调整大小时调整内容"]')
  expect(mixedCheck).not.toBeNull()
  expect(mixedCheck!.indeterminate).toBe(true)
  expect(mixedCheck!.getAttribute('aria-checked')).toBe('mixed')

  // Resizing mixed selection keeps FrameA's children fixed while adjusting FrameB's badge.
  const mixedWidth = mixedHost.querySelector<HTMLInputElement>('input[aria-label="W"]')!
  setInputValueAndCommit(mixedWidth, '260')
  expect(mixedEditor.state.doc.nodes[mixed.badgeA.id].transform[4]).toBeCloseTo(140, 4)
  expect(mixedEditor.state.doc.nodes[mixed.barA.id].width).toBeCloseTo(100, 4)
  expect(mixedEditor.state.doc.nodes[mixed.badgeB.id].transform[4]).toBeCloseTo(200, 4)

  // Clicking the mixed checkbox turns both frames ON in one undoable transaction.
  act(() => { mixedCheck!.click() })
  expect(sketchFrameAdjustsContent(mixedEditor.state.doc, mixedEditor.state.doc.nodes[mixed.frameA.id])).toBe(true)
  expect(sketchFrameAdjustsContent(mixedEditor.state.doc, mixedEditor.state.doc.nodes[mixed.frameB.id])).toBe(true)
  act(() => { mixedEditor.undo() })
  expect(sketchFrameAdjustsContent(mixedEditor.state.doc, mixedEditor.state.doc.nodes[mixed.frameA.id])).toBe(false)
  expect(sketchFrameAdjustsContent(mixedEditor.state.doc, mixedEditor.state.doc.nodes[mixed.frameB.id])).toBe(true)

  // Figma mode negative control: Sketch-only checkbox is not rendered.
  act(() => { interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }) })
  const figmaHost = mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[frameA.id], editor.state.doc.nodes[frameB.id]]} />
    </PendingEditContext.Provider>,
  )
  expect(figmaHost.querySelector('input[aria-label="调整大小时调整内容"]')).toBeNull()
})

test('#7312 keyboard Cmd+Arrow multi-frame resize honors resizesContent=false per frame (including mixed and nested constraints)', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, frameA, badgeA, barA, nestedPin, frameB, badgeB } = makeMultiFrameResizeFixture(false, false)
  const editor = editorFor(doc)
  editor.select([frameA.id, frameB.id])
  const before = editor.authoredDocument

  nudgeSelectionDimensions(editor, 'resize-width-increase-large')
  expectValidDocument(editor.authoredDocument)
  expect(editor.state.doc.nodes[frameA.id].width).toBeCloseTo(210, 4)
  expect(editor.state.doc.nodes[frameB.id].width).toBeCloseTo(210, 4)
  expect(editor.state.doc.nodes[badgeA.id].transform[4]).toBeCloseTo(140, 4)
  expect(editor.state.doc.nodes[badgeB.id].transform[4]).toBeCloseTo(140, 4)
  expect(editor.state.doc.nodes[barA.id].width).toBeCloseTo(100, 4)
  expect(editor.state.doc.nodes[barA.id].sizing?.widthRatio).toBeCloseTo(100 / 210, 6)
  expect(editor.state.doc.nodes[nestedPin.id].constraints?.referenceWidth).toBeCloseTo(210, 4)
  expect(editor.state.doc.nodes[nestedPin.id].transform[4]).toBeCloseTo(0, 4)

  editor.undo()
  expect(editor.authoredDocument).toEqual(before)

  // Mixed: FrameA = false, FrameB = true.
  const mixed = makeMultiFrameResizeFixture(false, true)
  const mixedEditor = editorFor(mixed.doc)
  mixedEditor.select([mixed.frameA.id, mixed.frameB.id])
  nudgeSelectionDimensions(mixedEditor, 'resize-width-increase-large')
  expect(mixedEditor.state.doc.nodes[mixed.badgeA.id].transform[4]).toBeCloseTo(140, 4)
  expect(mixedEditor.state.doc.nodes[mixed.barA.id].width).toBeCloseTo(100, 4)
  expect(mixedEditor.state.doc.nodes[mixed.badgeB.id].transform[4]).toBeCloseTo(150, 4)
})

test('#7312 canvas drag multi-frame resize honors resizesContent=false without detaching repositioned frame children', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, frameA, badgeA, barA, frameB, badgeB } = makeMultiFrameResizeFixture(false, false)
  const editor = editorFor(doc)
  const ids = [frameA.id, frameB.id]
  editor.select(ids)

  const sourceDoc = editor.state.doc
  const parents = editor.parentMap(sourceDoc)
  const matrices = Object.fromEntries(ids.map(id => [id, worldMatrix(sourceDoc, id, parents)]))
  const parentMatrices = Object.fromEntries(ids.map(id => [id, [1, 0, 0, 1, 0, 0] as Matrix]))
  // Right-edge multi-selection box scale by 1.2x anchored at x = 0:
  // FrameA: x 0->0, w 200->240; FrameB: x 250->300, w 200->240.
  const scaleX: Matrix = [1.2, 0, 0, 1, 0, 0]
  const basePatches = selectionGesturePatches(
    { kind: 'resize', ids, matrices, parentMatrices, sourceDocument: sourceDoc, sourceParents: parents, handle: 5 },
    scaleX,
    sourceDoc,
    parents,
    { ctrlKey: false, shiftKey: false },
  )
  const patches = resolveFrameResizePatches(
    sourceDoc,
    { kind: 'resize', ids, commandCropFrames: ids },
    basePatches,
    'sketch',
    { metaKey: false, ctrlKey: false },
    'mac',
  )
  expect(patches).toEqual(applySketchFrameResizePatches(sourceDoc, ids, basePatches))

  editor.begin('缩放图层')
  editor.preview(patches)
  expect(editor.commit()?.status).toBe('committed')

  const after = editor.state.doc
  expectValidDocument(editor.authoredDocument)
  expect(after.nodes[frameA.id].width).toBeCloseTo(240, 4)
  expect(after.nodes[frameB.id].width).toBeCloseTo(240, 4)
  expect(after.nodes[frameB.id].transform[4]).toBeCloseTo(300, 4)
  // Both badges stay anchored at local x = 140 inside their frames (never shifted by +40 nor pulled back by -50).
  expect(after.nodes[badgeA.id].transform[4]).toBeCloseTo(140, 4)
  expect(after.nodes[badgeB.id].transform[4]).toBeCloseTo(140, 4)
  // Relative bar keeps width = 100 and rebases ratio to 100/240.
  expect(after.nodes[barA.id].width).toBeCloseTo(100, 4)
  expect(after.nodes[barA.id].sizing?.widthRatio).toBeCloseTo(100 / 240, 6)

  // Single-frame left-edge drag still preserves world position (shifts local child x by +40).
  const single = makeMultiFrameResizeFixture(false, false)
  const singleEditor = editorFor(single.doc)
  const singleDoc = singleEditor.state.doc
  const singleParents = singleEditor.parentMap(singleDoc)
  const singleBase: Record<string, Partial<typeof single.frameA>> = {
    [single.frameA.id]: { transform: [1, 0, 0, 1, -40, 0], width: 240, height: 140 },
  }
  const singlePatches = applySketchFrameResizePatches(singleDoc, [single.frameA.id], singleBase)
  singleEditor.begin('缩放图层')
  singleEditor.preview(singlePatches)
  expect(singleEditor.commit()?.status).toBe('committed')
  expect(singleEditor.state.doc.nodes[single.badgeA.id].transform[4]).toBeCloseTo(180, 4)
})

// ---------------------------------------------------------------------------
// Issue #7311: Sketch Stack stacking order preserving sibling mask chains
// ---------------------------------------------------------------------------

function makeMaskedStackFixture() {
  const doc = blank('stack-mask-7311')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 240, 200)
  stack.name = 'Masked Stack'
  stack.fills = []
  stack.layout = {
    ...defaultLayout(),
    mode: 'horizontal',
    gap: 0,
    padding: [0, 0, 0, 0],
    stackingOrder: 'last-on-top',
  }
  const maskCircle = node('ellipse', 0, 0, 120, 120)
  maskCircle.name = 'Mask Circle'
  maskCircle.fills = [paint('#0f172a')]
  maskCircle.mask = true
  maskCircle.maskType = 'shape'
  const redContent = node('rectangle', 0, 0, 220, 180)
  redContent.name = 'Masked Red Content'
  redContent.fills = [paint('#ef4444')]
  redContent.sizing = { ...defaultSizing(), absolute: true }
  stack.children = [maskCircle.id, redContent.id]
  doc.nodes = { [stack.id]: stack, [maskCircle.id]: maskCircle, [redContent.id]: redContent }
  doc.pages[0].children = [stack.id]
  return { doc, stack, maskCircle, redContent }
}

test('#7311 switching Sketch Stack stacking order via command keeps mask below masked content with exact pixels', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, stack, maskCircle, redContent } = makeMaskedStackFixture()
  const editor = editorFor(doc)
  editor.select([stack.id])

  // Baseline pixels before switching: inside circle = red, outside circle (in red rect) = transparent.
  const beforeRgba = renderRgba(editor.authoredDocument, 240, 200)
  expect(pixelAt(beforeRgba, 60, 60, 240)).toEqual([239, 68, 68, 255])
  expect(pixelAt(beforeRgba, 150, 90, 240)).toEqual([0, 0, 0, 0])
  expect(owningSiblingMask(editor.authoredDocument, stack.id, redContent.id)?.mask.id).toBe(maskCircle.id)

  const beforeDoc = editor.authoredDocument
  editSketchStack(editor, 'sketch-stack-layering-first')

  const afterDoc = editor.authoredDocument
  expectValidDocument(afterDoc)
  expect(afterDoc.nodes[stack.id].layout?.stackingOrder).toBe('first-on-top')
  expect(afterDoc.nodes[stack.id].children).toEqual([maskCircle.id, redContent.id])
  expect(owningSiblingMask(afterDoc, stack.id, redContent.id)?.mask.id).toBe(maskCircle.id)

  // Real Rust WASM pixel check (direct and tiled): mask never turns black on top, red never leaks out.
  const direct = renderRgba(afterDoc, 240, 200, false)
  const tiled = renderRgba(afterDoc, 240, 200, true)
  expect(Buffer.compare(direct, tiled)).toBe(0)
  expect(pixelAt(direct, 60, 60, 240)).toEqual([239, 68, 68, 255])
  expect(pixelAt(direct, 150, 90, 240)).toEqual([0, 0, 0, 0])

  // Switching back preserves mask chain and pixels.
  editSketchStack(editor, 'sketch-stack-layering-last')
  expect(editor.authoredDocument.nodes[stack.id].layout?.stackingOrder).toBe('last-on-top')
  expect(editor.authoredDocument.nodes[stack.id].children).toEqual([maskCircle.id, redContent.id])
  expect(Buffer.compare(renderRgba(editor.authoredDocument, 240, 200), direct)).toBe(0)

  // Undo twice restores original snapshot.
  editor.undo()
  editor.undo()
  expect(editor.authoredDocument).toEqual(beforeDoc)
})

test('#7311 LayoutPanel Sketch Stack Settings and Figma stacking-order controls preserve mask chains', () => {
  // 1. Sketch mode embedded LayoutPanel -> SketchStackControls select
  {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const { doc, stack, maskCircle, redContent } = makeMaskedStackFixture()
    const editor = editorFor(doc)
    editor.select([stack.id])
    const host = mount(
      <PendingEditContext.Provider value={editor}>
        <LayoutPanel editor={editor} node={editor.state.doc.nodes[stack.id]} ids={[stack.id]} uiMode="sketch" embedded />
      </PendingEditContext.Provider>,
    )
    const settingsBtn = host.querySelector<HTMLButtonElement>('button[aria-label="层叠设置"]')
    expect(settingsBtn).not.toBeNull()
    act(() => { settingsBtn!.click() })
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="重叠顺序"]')
    expect(trigger).not.toBeNull()
    act(() => { trigger!.click() })
    const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="重叠顺序"] [data-value="first-on-top"]')
    expect(option).not.toBeNull()
    act(() => { option!.click() })
    const afterDoc = editor.authoredDocument
    expectValidDocument(afterDoc)
    expect(afterDoc.nodes[stack.id].layout?.stackingOrder).toBe('first-on-top')
    expect(afterDoc.nodes[stack.id].children).toEqual([maskCircle.id, redContent.id])
    const rgba = renderRgba(afterDoc, 240, 200)
    expect(pixelAt(rgba, 60, 60, 240)).toEqual([239, 68, 68, 255])
    expect(pixelAt(rgba, 150, 90, 240)).toEqual([0, 0, 0, 0])
  }

  // 2. Figma mode LayoutPanel -> MenuSelect for stacking order
  {
    act(() => { interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }) })
    const { doc, stack, maskCircle, redContent } = makeMaskedStackFixture()
    const editor = editorFor(doc)
    editor.select([stack.id])
    const host = mount(
      <PendingEditContext.Provider value={editor}>
        <LayoutPanel editor={editor} node={editor.state.doc.nodes[stack.id]} ids={[stack.id]} uiMode="figma" />
      </PendingEditContext.Provider>,
    )
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="重叠顺序"]')
    expect(trigger).not.toBeNull()
    act(() => { trigger!.click() })
    const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="重叠顺序"] [data-value="first-on-top"]')
    expect(option).not.toBeNull()
    act(() => { option!.click() })
    const afterDoc = editor.authoredDocument
    expectValidDocument(afterDoc)
    expect(afterDoc.nodes[stack.id].layout?.stackingOrder).toBe('first-on-top')
    expect(afterDoc.nodes[stack.id].children).toEqual([maskCircle.id, redContent.id])
    expect(owningSiblingMask(afterDoc, stack.id, redContent.id)?.mask.id).toBe(maskCircle.id)
  }
})

test('#7311 reorderStackChildrenForOrderChange preserves every child mask owner and is an exact involution across topologies', () => {
  const mkDoc = () => {
    const doc = blank('topologies')
    const parent = node('frame', 0, 0, 300, 200)
    doc.nodes[parent.id] = parent
    doc.pages[0].children = [parent.id]
    return { doc, parent }
  }
  const add = (doc: DesignDocument, name: string, opts: { mask?: boolean; maskType?: 'shape' | 'alpha'; visible?: boolean; maskChain?: 'start' | 'break' } = {}) => {
    const item = node('rectangle', 0, 0, 40, 40)
    item.name = name
    if (opts.mask) item.mask = true
    if (opts.maskType) item.maskType = opts.maskType
    if (opts.visible !== undefined) item.visible = opts.visible
    if (opts.maskChain) item.maskChain = opts.maskChain
    doc.nodes[item.id] = item
    return item.id
  }
  const verifyPreservesOwnersAndInvolves = (doc: DesignDocument, parentId: string, initial: string[], expected: string[]) => {
    doc.nodes[parentId].children = [...initial]
    const ownersBefore = new Map(initial.map(id => [id, owningSiblingMask(doc, parentId, id)?.mask.id]))
    const once = reorderStackChildrenForOrderChange(doc, initial)
    expect(once).toEqual(expected)
    doc.nodes[parentId].children = [...once]
    const ownersAfter = new Map(once.map(id => [id, owningSiblingMask(doc, parentId, id)?.mask.id]))
    expect(ownersAfter).toEqual(ownersBefore)
    const twice = reorderStackChildrenForOrderChange(doc, once)
    expect(twice).toEqual(initial)
  }

  // 1. Single mask with multiple masked siblings -> mask anchored, masked siblings mirror.
  {
    const { doc, parent } = mkDoc()
    const m = add(doc, 'm', { mask: true, maskType: 'shape' })
    const a = add(doc, 'a')
    const b = add(doc, 'b')
    verifyPreservesOwnersAndInvolves(doc, parent.id, [m, a, b], [m, b, a])
  }

  // 2. Two consecutive mask scopes -> scopes mirror while each mask stays below its own content.
  {
    const { doc, parent } = mkDoc()
    const m1 = add(doc, 'm1', { mask: true, maskType: 'shape' })
    const a1 = add(doc, 'a1')
    const a2 = add(doc, 'a2')
    const m2 = add(doc, 'm2', { mask: true, maskType: 'shape' })
    const b1 = add(doc, 'b1')
    const b2 = add(doc, 'b2')
    verifyPreservesOwnersAndInvolves(doc, parent.id, [m1, a1, a2, m2, b1, b2], [m2, b2, b1, m1, a2, a1])
  }

  // 3. Mask scope + break-terminated unmasked run -> unmasked run moves below mask cleanly and reverses back.
  {
    const { doc, parent } = mkDoc()
    const m1 = add(doc, 'm1', { mask: true, maskType: 'shape' })
    const c1 = add(doc, 'c1')
    const brk = add(doc, 'brk', { maskChain: 'break' })
    const u1 = add(doc, 'u1')
    verifyPreservesOwnersAndInvolves(doc, parent.id, [m1, c1, brk, u1], [u1, brk, m1, c1])
  }

  // 4. Leading unmasked items without break + mask scope -> leading items stay unmasked (never swept into mask).
  {
    const { doc, parent } = mkDoc()
    const u1 = add(doc, 'u1')
    const u2 = add(doc, 'u2')
    const m1 = add(doc, 'm1', { mask: true, maskType: 'shape' })
    const c1 = add(doc, 'c1')
    const c2 = add(doc, 'c2')
    verifyPreservesOwnersAndInvolves(doc, parent.id, [u1, u2, m1, c1, c2], [u2, u1, m1, c2, c1])
  }

  // 5. Hidden alpha mask -> stays below its content so unhiding later remains valid.
  {
    const { doc, parent } = mkDoc()
    const hiddenAlpha = add(doc, 'hiddenAlpha', { mask: true, maskType: 'alpha', visible: false })
    const content = add(doc, 'content')
    expect(reorderStackChildrenForOrderChange(doc, [hiddenAlpha, content])).toEqual([hiddenAlpha, content])
  }

  // 6. Plain stack without masks -> reverses all slots identically to historical behavior.
  {
    const { doc, parent } = mkDoc()
    const a = add(doc, 'a')
    const b = add(doc, 'b')
    const c = add(doc, 'c')
    expect(reorderStackChildrenForOrderChange(doc, [a, b, c])).toEqual([c, b, a])
  }
})
