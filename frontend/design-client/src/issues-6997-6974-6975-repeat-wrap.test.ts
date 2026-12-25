import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint, type DesignDocument, type DesignNode } from './model'
import { apply, worldMatrix } from './geometry'
import { expandRepeats, repeatSourceId } from './repeat-transforms'
import { scaleSubtreePatches } from './selection-scale'
import { planPasteOverSelection } from './paste-over-selection'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeEditor(doc = blank('Repeat & Wrap Tests')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function worldRepeatPivot(doc: DesignDocument, id: string) {
  const n = doc.nodes[id]
  const parents = new Map<string, string>()
  for (const parent of Object.values(doc.nodes)) {
    for (const childId of parent.children) parents.set(childId, parent.id)
  }
  const parentId = parents.get(id)
  const parentWorld = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : [1, 0, 0, 1, 0, 0] as const
  if (!n.repeat) throw new Error(`missing repeat on ${id}`)
  return apply([...parentWorld], n.repeat.pivot)
}

function worldNodeOrigin(doc: DesignDocument, id: string) {
  return apply(worldMatrix(doc, id), { x: 0, y: 0 })
}

function makeRadialFlower(x: number, y: number, pivotX: number, pivotY: number, rotation = Math.PI / 3): DesignNode {
  const petal = node('rectangle', x, y, 40, 20)
  petal.name = 'RadFlower'
  petal.fills = [paint('#3b82f6')]
  petal.repeat = {
    count: 6,
    translation: { x: 0, y: 0 },
    pivot: { x: pivotX, y: pivotY },
    rotation,
    scale: { x: 1, y: 1 },
  }
  return petal
}

describe('#6997 repeat transform preservation across Scale (K), flip/rotate, and clipboard paste', () => {
  test('Scale tool (K) scales repeat.pivot around anchorWorld instead of canvas origin (0, 0)', () => {
    const doc = blank('Scale repeat')
    doc.schemaVersion = 15
    const flower = makeRadialFlower(300, 200, 330, 260)
    doc.nodes[flower.id] = flower
    doc.pages[0].children = [flower.id]

    const patches = scaleSubtreePatches(doc, [flower.id], 2, { x: 300, y: 200 })
    const scaled = patches[flower.id]
    expect(scaled.width).toBeCloseTo(80, 6)
    expect(scaled.height).toBeCloseTo(40, 6)
    expect(scaled.transform?.[4]).toBeCloseTo(300, 6)
    expect(scaled.transform?.[5]).toBeCloseTo(200, 6)
    expect(scaled.repeat?.pivot.x).toBeCloseTo(360, 6)
    expect(scaled.repeat?.pivot.y).toBeCloseTo(320, 6)

    // Nested child inside a scaled parent still scales in parent-local coordinates around (0, 0).
    const docNested = blank('Nested scale repeat')
    docNested.schemaVersion = 15
    const groupNode = node('frame', 200, 100, 200, 200)
    const child = makeRadialFlower(20, 30, 50, 70)
    groupNode.children = [child.id]
    docNested.nodes = { [groupNode.id]: groupNode, [child.id]: child }
    docNested.pages[0].children = [groupNode.id]

    const nestedPatches = scaleSubtreePatches(docNested, [groupNode.id], 2, { x: 200, y: 100 })
    expect(nestedPatches[child.id].repeat?.pivot.x).toBeCloseTo(100, 6)
    expect(nestedPatches[child.id].repeat?.pivot.y).toBeCloseTo(140, 6)

    // Direct child selected inside a translated frame scales around anchorInParent.
    const directChildPatches = scaleSubtreePatches(docNested, [child.id], 2, { x: 220, y: 130 })
    expect(directChildPatches[child.id].repeat?.pivot.x).toBeCloseTo(80, 6)
    expect(directChildPatches[child.id].repeat?.pivot.y).toBeCloseTo(110, 6)
  })

  test('flip-horizontal, flip-vertical, rotate-90-right, rotate-90-left, and rotate-180 transform repeat translation and reflection rotation', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Linear & Radial transforms')
    doc.schemaVersion = 15
    const lin = node('rectangle', 100, 100, 32, 16)
    lin.name = 'LinRot'
    lin.repeat = {
      count: 4,
      translation: { x: 48, y: 0 },
      pivot: { x: 100, y: 100 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    const fan = makeRadialFlower(400, 300, 440, 330, (40 * Math.PI) / 180)
    fan.name = 'RadFlip'
    doc.nodes = { [lin.id]: lin, [fan.id]: fan }
    doc.pages[0].children = [lin.id, fan.id]
    const editor = makeEditor(doc)

    // Rotate 90° CW -> linear translation (48, 0) becomes (0, 48).
    editor.select([lin.id])
    await dispatchEditorCommand(editor, 'rotate-90-right')
    const afterCw = editor.state.doc.nodes[lin.id].repeat
    expect(afterCw?.translation.x).toBeCloseTo(0, 6)
    expect(afterCw?.translation.y).toBeCloseTo(48, 6)
    expect(afterCw?.rotation).toBeCloseTo(0, 6)
    editor.undo()

    // Rotate 90° CCW -> linear translation (48, 0) becomes (0, -48).
    await dispatchEditorCommand(editor, 'rotate-90-left')
    const afterCcw = editor.state.doc.nodes[lin.id].repeat
    expect(afterCcw?.translation.x).toBeCloseTo(0, 6)
    expect(afterCcw?.translation.y).toBeCloseTo(-48, 6)
    editor.undo()

    // Rotate 180° -> linear translation (48, 0) becomes (-48, 0).
    await dispatchEditorCommand(editor, 'rotate-180')
    const after180 = editor.state.doc.nodes[lin.id].repeat
    expect(after180?.translation.x).toBeCloseTo(-48, 6)
    expect(after180?.translation.y).toBeCloseTo(0, 6)
    editor.undo()

    // Flip horizontal -> linear translation (48, 0) becomes (-48, 0).
    await dispatchEditorCommand(editor, 'flip-horizontal')
    const afterFlipLin = editor.state.doc.nodes[lin.id].repeat
    expect(afterFlipLin?.translation.x).toBeCloseTo(-48, 6)
    expect(afterFlipLin?.translation.y).toBeCloseTo(0, 6)
    editor.undo()

    // Flip horizontal on radial fan -> pivot mirrors AND rotation negates +40° -> -40°.
    editor.select([fan.id])
    const beforeExpanded = expandRepeats(editor.state.doc)
    const beforeCopies = beforeExpanded.pages[0].children
      .filter(id => repeatSourceId(beforeExpanded, id) === fan.id)
      .map(id => beforeExpanded.nodes[id])
    await dispatchEditorCommand(editor, 'flip-horizontal')
    const afterFlipFan = editor.state.doc.nodes[fan.id]
    expect(afterFlipFan.repeat?.rotation).toBeCloseTo((-40 * Math.PI) / 180, 6)
    // Center of fan (x=400, w=40) is 420 -> pivot x=440 mirrors to 400.
    expect(afterFlipFan.repeat?.pivot.x).toBeCloseTo(400, 6)
    expect(afterFlipFan.repeat?.pivot.y).toBeCloseTo(330, 6)
    // Verify expanded copy 1 center mirrored identically around x = 420.
    const afterExpanded = expandRepeats(editor.state.doc)
    const afterCopies = afterExpanded.pages[0].children
      .filter(id => repeatSourceId(afterExpanded, id) === fan.id)
      .map(id => afterExpanded.nodes[id])
    expect(afterCopies.length).toBe(beforeCopies.length)
    const beforeCopy1 = apply(beforeCopies[1].transform, { x: 20, y: 10 })
    const afterCopy1 = apply(afterCopies[1].transform, { x: 20, y: 10 })
    expect(afterCopy1.x).toBeCloseTo(2 * 420 - beforeCopy1.x, 4)
    expect(afterCopy1.y).toBeCloseTo(beforeCopy1.y, 4)
    editor.undo()
    expect(editor.state.doc.nodes[fan.id].repeat?.rotation).toBeCloseTo((40 * Math.PI) / 180, 6)

    // Flip vertical on radial fan -> rotation also negates to -40°.
    await dispatchEditorCommand(editor, 'flip-vertical')
    expect(editor.state.doc.nodes[fan.id].repeat?.rotation).toBeCloseTo((-40 * Math.PI) / 180, 6)
  })

  test('paste, paste here, paste into container, paste over selection, and paste to replace preserve repeat.pivot offset', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Paste repeat paths')
    doc.schemaVersion = 15
    const flower = makeRadialFlower(300, 200, 330, 260)
    const hostFrm = node('frame', 700, 100, 200, 200)
    hostFrm.name = 'HostFrm'
    const replaceHost = node('frame', 500, 200, 200, 200)
    replaceHost.name = 'ReplaceHost'
    const victim = node('rectangle', 40, 40, 40, 20)
    victim.name = 'Victim'
    replaceHost.children = [victim.id]
    doc.nodes = {
      [flower.id]: flower,
      [hostFrm.id]: hostFrm,
      [replaceHost.id]: replaceHost,
      [victim.id]: victim,
    }
    doc.pages[0].children = [flower.id, hostFrm.id, replaceHost.id]

    const editor = makeEditor(doc)
    editor.select([flower.id])
    editor.copy(false)
    const packet = editor.exportClipboard()
    expect(packet).toBeTruthy()

    const expectOffsetPreserved = (id: string) => {
      const origin = worldNodeOrigin(editor.state.doc, id)
      const pivot = worldRepeatPivot(editor.state.doc, id)
      expect(pivot.x - origin.x).toBeCloseTo(30, 5)
      expect(pivot.y - origin.y).toBeCloseTo(60, 5)
    }

    // 1. Ordinary Paste (⌘V) -> shifted by (+10, +10).
    editor.select([])
    editor.paste()
    const pastedId = editor.state.selection[0]
    expect(worldNodeOrigin(editor.state.doc, pastedId)).toEqual({ x: 310, y: 210 })
    expectOffsetPreserved(pastedId)

    // 2. Paste Here at (50, 50).
    editor.paste(false, { x: 50, y: 50 }, false)
    const hereId = editor.state.selection[0]
    expect(worldNodeOrigin(editor.state.doc, hereId)).toEqual({ x: 50, y: 50 })
    expectOffsetPreserved(hereId)

    // 3. Paste into HostFrm (700, 100) via pasteToSelection.
    editor.select([hostFrm.id])
    editor.pasteToSelection(false, false)
    const inHostId = editor.state.selection[0]
    expect(editor.state.doc.nodes[hostFrm.id].children).toContain(inHostId)
    expectOffsetPreserved(inHostId)

    // 4. Paste Over Selection (⇧⌘V) onto HostFrm (700, 100).
    const plannedOver = planPasteOverSelection(doc, doc.pages[0].id, [hostFrm.id], packet ?? '', 'figma-like')
    const overId = plannedOver.selection[0]
    const overOrigin = worldNodeOrigin(plannedOver.document, overId)
    const overPivot = worldRepeatPivot(plannedOver.document, overId)
    expect(overOrigin).toEqual({ x: 700, y: 100 })
    expect(overPivot.x).toBeCloseTo(730, 5)
    expect(overPivot.y).toBeCloseTo(160, 5)

    // 5. Paste to Replace (⇧⌘R) replacing Victim (40, 40) inside ReplaceHost (500, 200).
    editor.select([victim.id])
    editor.pasteToSelection(true, false)
    const replacedId = editor.state.selection[0]
    expect(editor.state.doc.nodes[replaceHost.id].children).toContain(replacedId)
    expectOffsetPreserved(replacedId)

    // 6. Copy a child inside a translated parent frame and paste onto page.
    editor.select([replacedId])
    editor.copy(false)
    editor.select([])
    editor.paste(false, { x: 20, y: 30 }, false)
    const fromFrameId = editor.state.selection[0]
    expectOffsetPreserved(fromFrameId)
  })
})

describe('#6974 repeat.pivot rebasing across Create Component and inferred Auto Layout', () => {
  function setupPetal(uiMode: 'figma' | 'sketch') {
    interfacePreference.set({ uiMode })
    const doc = blank('Repeat wrap')
    doc.schemaVersion = 15
    const petal = makeRadialFlower(220, 120, 250, 200)
    const sibling = node('rectangle', 320, 120, 40, 20)
    doc.nodes = { [petal.id]: petal, [sibling.id]: sibling }
    doc.pages[0].children = [petal.id, sibling.id]
    return { doc, petal, sibling }
  }

  test('Figma Shift+A inferred autoLayout rebases repeat.pivot and undoes cleanly', () => {
    const { doc, petal } = setupPetal('figma')
    const editor = makeEditor(doc)
    editor.select([petal.id])
    const before = structuredClone(editor.state.doc)
    editor.autoLayout()
    const pivot = worldRepeatPivot(editor.state.doc, petal.id)
    expect(pivot.x).toBeCloseTo(250, 6)
    expect(pivot.y).toBeCloseTo(200, 6)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('Sketch multi-select ^L inferred autoLayout (with 16px outset) rebases repeat.pivot', () => {
    const { doc, petal, sibling } = setupPetal('sketch')
    const editor = makeEditor(doc)
    editor.select([petal.id, sibling.id])
    const before = structuredClone(editor.state.doc)
    editor.autoLayout()
    const pivot = worldRepeatPivot(editor.state.doc, petal.id)
    expect(pivot.x).toBeCloseTo(250, 6)
    expect(pivot.y).toBeCloseTo(200, 6)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test.each(['figma', 'sketch'] as const)('%s createComponent rebases repeat.pivot and undoes cleanly', (uiMode) => {
    const { doc, petal } = setupPetal(uiMode)
    const editor = makeEditor(doc)
    editor.select([petal.id])
    const before = structuredClone(editor.state.doc)
    editor.createComponent()
    const pivot = worldRepeatPivot(editor.state.doc, petal.id)
    expect(pivot.x).toBeCloseTo(250, 6)
    expect(pivot.y).toBeCloseTo(200, 6)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('createSelectedComponents(false) and createSelectedComponents(true) rebase repeat.pivot', () => {
    for (const combine of [false, true]) {
      const { doc, petal, sibling } = setupPetal('figma')
      const editor = makeEditor(doc)
      editor.select([petal.id, sibling.id])
      const before = structuredClone(editor.state.doc)
      editor.createSelectedComponents(combine)
      const pivot = worldRepeatPivot(editor.state.doc, petal.id)
      expect(pivot.x).toBeCloseTo(250, 6)
      expect(pivot.y).toBeCloseTo(200, 6)
      editor.undo()
      expect(editor.state.doc).toEqual(before)
    }
  })
})

describe('#6975 container wrap sizing/grid/absolute contracts and Sketch Group Tint protection', () => {
  function autoLayoutCardFixture() {
    const doc = blank('AL wrap contract')
    const card = node('frame', 40, 40, 300, 120)
    card.name = 'ALCard'
    card.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [12, 12, 12, 12] }
    card.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const fillItem = node('rectangle', 0, 0, 100, 60)
    fillItem.name = 'FillItem'
    fillItem.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    const absBadge = node('rectangle', 250, 8, 32, 24)
    absBadge.name = 'AbsBadge'
    absBadge.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    absBadge.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 300, referenceHeight: 120 }
    card.children = [fillItem.id, absBadge.id]
    doc.nodes = { [card.id]: card, [fillItem.id]: fillItem, [absBadge.id]: absBadge }
    doc.pages[0].children = [card.id]
    return { doc, card, fillItem, absBadge }
  }

  function gridSpanFixture() {
    const doc = blank('Grid wrap contract')
    doc.schemaVersion = 38
    const grid = node('frame', 20, 20, 300, 200)
    grid.name = 'GridBox'
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 3, fillRows: true, gap: 0, lineGap: 0, padding: [0, 0, 0, 0] }
    const spanBox = node('rectangle', 0, 0, 100, 100)
    spanBox.name = 'SpanBox'
    spanBox.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'fill',
      columnSpan: 2,
      rowSpan: 2,
      columnStart: 1,
      rowStart: 1,
      alignSelf: 'center',
      justifySelf: 'stretch',
    }
    const cell3 = node('rectangle', 0, 0, 100, 100)
    cell3.name = 'Cell3'
    cell3.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    grid.children = [spanBox.id, cell3.id]
    doc.nodes = { [grid.id]: grid, [spanBox.id]: spanBox, [cell3.id]: cell3 }
    doc.pages[0].children = [grid.id]
    return { doc, grid, spanBox, cell3 }
  }

  test('wrapping absolute child via Shift+A, autoLayout(horizontal), and createComponent lifts absolute & constraints and clears child absolute', () => {
    interfacePreference.set({ uiMode: 'figma' })
    for (const action of ['inferred', 'horizontal', 'component'] as const) {
      const { doc, fillItem, absBadge } = autoLayoutCardFixture()
      const editor = makeEditor(doc)
      const fillWidthBefore = editor.state.doc.nodes[fillItem.id].width
      const before = structuredClone(editor.state.doc)
      editor.select([absBadge.id])
      if (action === 'inferred') editor.autoLayout()
      else if (action === 'horizontal') editor.autoLayout('horizontal')
      else editor.createComponent()

      const wrapperId = editor.state.selection[0]
      const wrapper = editor.state.doc.nodes[wrapperId]
      const wrappedChild = editor.state.doc.nodes[absBadge.id]
      expect(wrapper.id).not.toBe(absBadge.id)
      expect(wrapper.sizing?.absolute).toBe(true)
      expect(wrapper.constraints?.horizontal).toBe('end')
      expect(wrapper.constraints?.vertical).toBe('start')
      expect(wrappedChild.sizing?.absolute).toBe(false)
      expect(editor.state.doc.nodes[fillItem.id].width).toBeCloseTo(fillWidthBefore, 4)
      editor.undo()
      expect(editor.state.doc).toEqual(before)
    }
  })

  test('createComponent on Fill child lifts fill sizing to wrapper and clears zombie fill inside non-AL component', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const { doc, fillItem } = autoLayoutCardFixture()
    const editor = makeEditor(doc)
    const before = structuredClone(editor.state.doc)
    editor.select([fillItem.id])
    editor.createComponent()
    const wrapperId = editor.state.selection[0]
    const wrapper = editor.state.doc.nodes[wrapperId]
    const child = editor.state.doc.nodes[fillItem.id]
    expect(wrapper.component).toBeDefined()
    expect(wrapper.sizing?.width).toBe('fill')
    expect(wrapper.sizing?.height).toBe('fill')
    expect(child.sizing?.width).toBe('fixed')
    expect(child.sizing?.height).toBe('fixed')
    expect(child.sizing?.absolute).toBe(false)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('wrapping Grid 2x2 SpanBox via Shift+A, horizontal, grid, createComponent, group, and frameSelection lifts span & fill and clears child grid placement', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    for (const action of ['inferred', 'horizontal', 'grid', 'component', 'group', 'frame'] as const) {
      const { doc, spanBox } = gridSpanFixture()
      const editor = makeEditor(doc)
      const before = structuredClone(editor.state.doc)
      editor.select([spanBox.id])
      if (action === 'inferred') editor.autoLayout()
      else if (action === 'horizontal') editor.autoLayout('horizontal')
      else if (action === 'grid') editor.autoLayout('grid')
      else if (action === 'component') editor.createComponent()
      else if (action === 'group') editor.group()
      else await dispatchEditorCommand(editor, 'frame-selection')

      const wrapperId = editor.state.selection[0]
      const wrapper = editor.state.doc.nodes[wrapperId]
      const child = editor.state.doc.nodes[spanBox.id]
      expect(wrapper.id).not.toBe(spanBox.id)
      expect(wrapper.sizing?.columnSpan).toBe(2)
      expect(wrapper.sizing?.rowSpan).toBe(2)
      expect(wrapper.sizing?.columnStart).toBe(1)
      expect(wrapper.sizing?.rowStart).toBe(1)
      expect(wrapper.sizing?.width).toBe('fill')
      expect(wrapper.sizing?.height).toBe('fill')
      expect(wrapper.sizing?.alignSelf).toBe('center')
      expect(wrapper.sizing?.justifySelf).toBe('stretch')

      expect(child.sizing?.columnSpan).toBe(1)
      expect(child.sizing?.rowSpan).toBe(1)
      expect(child.sizing?.columnStart).toBeUndefined()
      expect(child.sizing?.rowStart).toBeUndefined()
      expect(child.sizing?.justifySelf).toBeUndefined()
      if (action === 'component' || action === 'group' || action === 'frame') {
        expect(child.sizing?.width).toBe('fixed')
        expect(child.sizing?.height).toBe('fixed')
      }
      editor.undo()
      expect(editor.state.doc).toEqual(before)
    }
  })

  test.each(['figma', 'sketch'] as const)('createComponent protects single-selected Sketch Group Tint group in %s mode', (uiMode) => {
    interfacePreference.set({ uiMode })
    const doc = blank('Group Tint component')
    const tintGroup = node('group', 80, 60, 120, 120)
    tintGroup.name = 'RedTintGrp'
    tintGroup.fills = [paint('#ef4444')]
    const circle = node('ellipse', 10, 10, 100, 100)
    circle.name = 'ChildCircle'
    circle.fills = [paint('#3b82f6')]
    tintGroup.children = [circle.id]
    doc.nodes = { [tintGroup.id]: tintGroup, [circle.id]: circle }
    doc.pages[0].children = [tintGroup.id]

    const editor = makeEditor(doc)
    const before = structuredClone(editor.state.doc)
    editor.select([tintGroup.id])
    editor.createComponent()

    const compId = editor.state.selection[0]
    const comp = editor.state.doc.nodes[compId]
    const innerTint = editor.state.doc.nodes[tintGroup.id]
    expect(comp.id).not.toBe(tintGroup.id)
    expect(comp.kind).toBe('frame')
    expect(comp.component).toBeDefined()
    expect(comp.fills).toEqual([])
    expect(comp.children).toEqual([tintGroup.id])
    expect(innerTint.kind).toBe('group')
    expect(innerTint.fills.map(f => f.color)).toEqual(['#ef4444'])
    expect(innerTint.children).toEqual([circle.id])
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })
})
