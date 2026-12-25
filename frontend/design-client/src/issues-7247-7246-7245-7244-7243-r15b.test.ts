import { afterEach, describe, expect, test } from 'vitest'
import { createClip } from './animation'
import { assignSlot, declareSlot, releaseSlotRoot, removeSlot } from './component-slots'
import { SelectionCommandError } from './commands/selection-command'
import { resetInstance } from './components'
import { Editor } from './engine'
import { allParents, apply, worldMatrix } from './geometry'
import { applyNodeSizing } from './layout-sizing'
import { applyLayoutSuggestion, previewLayoutSuggestion } from './layout-suggestions'
import {
  blank,
  defaultLayout,
  defaultSizing,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { isValidPatternSourceInDoc } from './pattern-source-picker'
import { defaultRepeat } from './repeat-transforms'
import {
  linkedTextPathSourceId,
  linkTextPathToSource,
  resolveLinkedTextPath,
} from './text-path-link'
import {
  addVariableMode,
  createVariable,
  createVariableCollection,
  setVariableCell,
} from './variable-editing'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function twoPageDoc(title: string) {
  const doc = blank(title)
  doc.schemaVersion = 42
  const page2 = { id: uid(), name: '页面 2', children: [] as string[], background: '#f5f5f5' }
  doc.pages.push(page2)
  return { doc, page1: doc.pages[0], page2 }
}

function attachLinkedPathText(doc: DesignDocument, source: DesignNode, parentId?: string) {
  const parents = allParents(doc)
  const resolved = resolveLinkedTextPath(doc, source, parents, parentId)
  if (!resolved) throw new Error('Expected resolvable text path')
  const tp = node('text', 0, 0, resolved.width, resolved.height)
  tp.text = 'Follow path'
  tp.transform = resolved.transform
  tp.textPath = { network: resolved.network, offset: 0, normal: 0, reverse: false }
  linkTextPathToSource(tp, source.id)
  doc.nodes[tp.id] = tp
  if (parentId && doc.nodes[parentId]) doc.nodes[parentId].children.push(tp.id)
  else doc.pages[0].children.push(tp.id)
  return tp
}

function networkMaxX(n: DesignNode | undefined): number {
  const verts = n?.textPath?.network?.vertices ?? []
  return verts.reduce((max, v) => Math.max(max, v.x), -Infinity)
}

function worldOrigin(doc: DesignDocument, id: string) {
  const m = worldMatrix(doc, id, allParents(doc))
  return apply(m, { x: 0, y: 0 })
}

describe('#7247 cross-page moveLayersToPage pattern source cleanup & instance override clip remap', () => {
  test('moving pattern source or consumer across pages clears cross-page pattern.sourceNodeId (fills, strokes, overrides, keyframes) while moving both together preserves it', () => {
    const { doc, page1, page2 } = twoPageDoc('Cross-page pattern')
    const patSrc = node('rectangle', 10, 10, 40, 40)
    patSrc.fills = [paint('#e11d48')]
    const patConsumer = node('rectangle', 80, 10, 80, 80)
    patConsumer.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: patSrc.id }]
    patConsumer.strokes = [{ ...stroke('#111111', 2), paint: { ...paint('#ffffff', 'pattern'), sourceNodeId: patSrc.id } }]

    const comp = node('frame', 200, 10, 60, 60)
    comp.component = { variants: {}, properties: {} }
    const compChild = node('rectangle', 5, 5, 30, 30)
    compChild.componentKey = 'tile-box'
    comp.children = [compChild.id]
    const inst = node('frame', 300, 10, 60, 60)
    inst.instance = {
      componentId: comp.id,
      overrides: {
        'tile-box': {
          fills: [{ ...paint('#ffffff', 'pattern'), sourceNodeId: patSrc.id }],
          strokes: [{ ...stroke('#111111', 1), paint: { ...paint('#ffffff', 'pattern'), sourceNodeId: patSrc.id } }],
        },
      },
      propertyValues: {},
    }

    const animTarget = node('rectangle', 400, 10, 50, 50)
    for (const n of [patSrc, patConsumer, comp, compChild, inst, animTarget]) doc.nodes[n.id] = n
    page1.children = [patSrc.id, patConsumer.id, comp.id, inst.id, animTarget.id]

    const clip = createClip(doc, page1.id, [animTarget.id])
    clip.tracks[0].keyframes[0].value.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: patSrc.id }]
    clip.tracks[0].keyframes[1].value.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: patSrc.id }]
    doc.animations = [clip]

    expect(isValidPatternSourceInDoc(doc, patConsumer.id, patSrc.id)).toBe(true)

    // Case 1: Move patSrc alone to Page 2 -> clears cross-page sourceNodeId on Page 1 nodes, overrides, and keyframes.
    const ed1 = makeEditor(structuredClone(doc))
    expect(ed1.moveLayersToPage(page2.id, [patSrc.id])).toBe(true)
    const after1 = ed1.state.doc
    validateDocument(after1)
    expect(after1.nodes[patConsumer.id].fills[0].kind).toBe('pattern')
    expect(after1.nodes[patConsumer.id].fills[0].sourceNodeId).toBeUndefined()
    expect(after1.nodes[patConsumer.id].strokes[0].paint.sourceNodeId).toBeUndefined()
    const ov1 = after1.nodes[inst.id].instance?.overrides['tile-box'] as { fills?: Array<{ sourceNodeId?: string }>; strokes?: Array<{ paint?: { sourceNodeId?: string } }> }
    expect(ov1.fills?.[0].sourceNodeId).toBeUndefined()
    expect(ov1.strokes?.[0].paint?.sourceNodeId).toBeUndefined()
    expect(after1.animations?.[0].tracks[0].keyframes[0].value.fills[0].sourceNodeId).toBeUndefined()
    ed1.undo()
    expect(ed1.state.doc.nodes[patConsumer.id].fills[0].sourceNodeId).toBe(patSrc.id)
    expect(isValidPatternSourceInDoc(ed1.state.doc, patConsumer.id, patSrc.id)).toBe(true)

    // Case 2: Move patConsumer alone to Page 2 -> clears cross-page sourceNodeId on moved consumer.
    const ed2 = makeEditor(structuredClone(doc))
    expect(ed2.moveLayersToPage(page2.id, [patConsumer.id])).toBe(true)
    expect(ed2.state.doc.nodes[patConsumer.id].fills[0].sourceNodeId).toBeUndefined()
    expect(ed2.state.doc.nodes[patConsumer.id].strokes[0].paint.sourceNodeId).toBeUndefined()

    // Case 3: Move BOTH patSrc and patConsumer together to Page 2 -> preserves same-page sourceNodeId.
    const ed3 = makeEditor(structuredClone(doc))
    expect(ed3.moveLayersToPage(page2.id, [patSrc.id, patConsumer.id])).toBe(true)
    expect(ed3.state.doc.nodes[patConsumer.id].fills[0].sourceNodeId).toBe(patSrc.id)
    expect(ed3.state.doc.nodes[patConsumer.id].strokes[0].paint.sourceNodeId).toBe(patSrc.id)
    expect(isValidPatternSourceInDoc(ed3.state.doc, patConsumer.id, patSrc.id)).toBe(true)
  })

  test('partial animation clip split remaps component instance override prototypeInteractions (including when doc.prototype is absent)', () => {
    const { doc, page1, page2 } = twoPageDoc('Cross-page split clip instance override')
    const stayBox = node('rectangle', 10, 10, 40, 40)
    const moveBox = node('rectangle', 80, 10, 40, 40)
    const comp = node('frame', 200, 10, 80, 40)
    comp.component = { variants: {}, properties: {} }
    const compBtn = node('rectangle', 0, 0, 80, 40)
    compBtn.componentKey = 'btn'
    comp.children = [compBtn.id]

    for (const n of [stayBox, moveBox, comp, compBtn]) doc.nodes[n.id] = n
    page1.children = [stayBox.id, moveBox.id, comp.id]

    const clip = createClip(doc, page1.id, [stayBox.id, moveBox.id])
    const oldClipId = clip.id
    doc.animations = [clip]

    const movedInst = node('frame', 320, 10, 80, 40)
    movedInst.instance = {
      componentId: comp.id,
      propertyValues: {},
      overrides: {
        btn: {
          prototypeInteractions: [
            {
              trigger: 'click',
              actions: [
                { kind: 'play-animation', clipId: oldClipId },
                {
                  kind: 'if',
                  thenActions: [{ kind: 'pause-animation', clipId: oldClipId }],
                  elseActions: [{ kind: 'stop-animation', clipId: oldClipId }],
                },
              ],
              endActions: [{ kind: 'stop-animation', clipId: oldClipId }],
            },
          ],
        },
      },
    }
    const stayingInst = node('frame', 440, 10, 80, 40)
    stayingInst.instance = {
      componentId: comp.id,
      propertyValues: {},
      overrides: {
        btn: {
          prototypeInteractions: [
            { trigger: 'click', actions: [{ kind: 'play-animation', clipId: oldClipId }] },
          ],
        },
      },
    }
    doc.nodes[movedInst.id] = movedInst
    doc.nodes[stayingInst.id] = stayingInst
    page1.children.push(movedInst.id, stayingInst.id)
    // Intentionally leave doc.prototype undefined to prove remap does not short-circuit.
    expect(doc.prototype).toBeUndefined()

    const editor = makeEditor(doc)
    expect(editor.moveLayersToPage(page2.id, [moveBox.id, movedInst.id])).toBe(true)
    const after = editor.state.doc
    validateDocument(after)

    const p2Clip = after.animations?.find(c => c.pageId === page2.id)
    const p1Clip = after.animations?.find(c => c.id === oldClipId)
    expect(p2Clip).toBeDefined()
    expect(p1Clip?.pageId).toBe(page1.id)
    expect(p2Clip?.id).not.toBe(oldClipId)

    const movedEvents = after.nodes[movedInst.id].instance?.overrides.btn.prototypeInteractions as Array<{
      actions: Array<{ kind: string; clipId?: string; thenActions?: Array<{ clipId?: string }>; elseActions?: Array<{ clipId?: string }> }>
      endActions?: Array<{ clipId?: string }>
    }>
    expect(movedEvents[0].actions[0].clipId).toBe(p2Clip?.id)
    expect(movedEvents[0].actions[1].thenActions?.[0].clipId).toBe(p2Clip?.id)
    expect(movedEvents[0].actions[1].elseActions?.[0].clipId).toBe(p2Clip?.id)
    expect(movedEvents[0].endActions?.[0].clipId).toBe(p2Clip?.id)

    const stayingEvents = after.nodes[stayingInst.id].instance?.overrides.btn.prototypeInteractions as Array<{
      actions: Array<{ clipId?: string }>
    }>
    expect(stayingEvents[0].actions[0].clipId).toBe(oldClipId)
  })
})

describe('#7246 Paste to Replace (⇧⌘R) outbound prototypes, doc.reviews, and sketchTextPathSource', () => {
  test('replaces button with outbound prototype link, migrates outbound interactions without clobbering replacement own triggers, and supports undo/redo', () => {
    const doc = blank('Paste replace outbound proto')
    doc.schemaVersion = 42
    const screen = node('frame', 300, 0, 200, 200)
    const screen2 = node('frame', 560, 0, 200, 200)
    const oldBtn = node('rectangle', 20, 20, 120, 44)
    const newBtn = node('rectangle', 20, 100, 120, 44)
    const newBtnWithClick = node('rectangle', 20, 180, 120, 44)
    for (const n of [screen, screen2, oldBtn, newBtn, newBtnWithClick]) doc.nodes[n.id] = n
    doc.pages[0].children = [screen.id, screen2.id, oldBtn.id, newBtn.id, newBtnWithClick.id]
    doc.prototype = {
      interactions: {
        [oldBtn.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: screen.id, transitionStyle: 'none' }] },
          { trigger: 'hover', actions: [{ kind: 'set-visibility', target: screen2.id, value: true }] },
        ],
        [newBtnWithClick.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: screen2.id, transitionStyle: 'none' }] },
        ],
      },
    }

    // 1. Replacement without own interactions inherits all outbound interactions from oldBtn.
    const ed1 = makeEditor(structuredClone(doc))
    ed1.select([newBtn.id])
    ed1.copy()
    ed1.select([oldBtn.id])
    ed1.pasteToSelection(true)
    const after1 = ed1.state.doc
    validateDocument(after1)
    expect(after1.nodes[oldBtn.id]).toBeUndefined()
    const [rep1] = ed1.state.selection
    expect(rep1).toBeTruthy()
    expect(rep1).not.toBe(oldBtn.id)
    expect(after1.prototype?.interactions[oldBtn.id]).toBeUndefined()
    expect(after1.prototype?.interactions[rep1]).toHaveLength(2)
    expect(after1.prototype?.interactions[rep1]?.[0].actions[0]).toMatchObject({ kind: 'navigate', target: screen.id })
    expect(after1.prototype?.interactions[rep1]?.[1].trigger).toBe('hover')
    ed1.undo()
    expect(ed1.state.doc.nodes[oldBtn.id]).toBeDefined()
    expect(ed1.state.doc.prototype?.interactions[oldBtn.id]?.[0].actions[0]).toMatchObject({ target: screen.id })

    // 2. Replacement that already has its own click keeps its click and inherits non-conflicting hover trigger.
    const ed2 = makeEditor(structuredClone(doc))
    ed2.select([newBtnWithClick.id])
    ed2.copy()
    ed2.select([oldBtn.id])
    ed2.pasteToSelection(true)
    const after2 = ed2.state.doc
    validateDocument(after2)
    const [rep2] = ed2.state.selection
    expect(after2.nodes[oldBtn.id]).toBeUndefined()
    const clickEvent = after2.prototype?.interactions[rep2]?.find(e => e.trigger === 'click')
    const hoverEvent = after2.prototype?.interactions[rep2]?.find(e => e.trigger === 'hover')
    expect(clickEvent?.actions[0]).toMatchObject({ kind: 'navigate', target: screen2.id })
    expect(hoverEvent?.actions[0]).toMatchObject({ kind: 'set-visibility', target: screen2.id })
  })

  test('preserves attached doc.reviews annotations and node-pinned comments across paste-to-replace', () => {
    const doc = blank('Paste replace reviews')
    doc.schemaVersion = 42
    const oldRect = node('rectangle', 20, 20, 100, 60)
    const newRect = node('rectangle', 200, 20, 120, 80)
    doc.nodes[oldRect.id] = oldRect
    doc.nodes[newRect.id] = newRect
    doc.pages[0].children = [oldRect.id, newRect.id]
    doc.reviews = [
      {
        id: 'rev-ann',
        pageId: doc.pages[0].id,
        nodeId: oldRect.id,
        kind: 'annotation',
        resolved: false,
        position: { x: 10, y: 12 },
        messages: [{ id: 'm1', author: 'Designer', text: 'Use 8px radius', createdAt: 1 }],
      },
      {
        id: 'rev-com',
        pageId: doc.pages[0].id,
        nodeId: oldRect.id,
        kind: 'comment',
        resolved: false,
        position: { x: 30, y: 20 },
        messages: [{ id: 'm2', author: 'Engineer', text: 'Looks good', createdAt: 2 }],
      },
    ]

    const editor = makeEditor(doc)
    editor.select([newRect.id])
    editor.copy()
    editor.select([oldRect.id])
    editor.pasteToSelection(true)

    const after = editor.state.doc
    validateDocument(after)
    const [repId] = editor.state.selection
    expect(after.nodes[oldRect.id]).toBeUndefined()
    expect(after.reviews).toHaveLength(2)
    expect(after.reviews?.find(r => r.id === 'rev-ann')?.nodeId).toBe(repId)
    expect(after.reviews?.find(r => r.id === 'rev-com')?.nodeId).toBe(repId)

    editor.undo()
    expect(editor.state.doc.reviews?.find(r => r.id === 'rev-ann')?.nodeId).toBe(oldRect.id)
    editor.redo()
    expect(editor.state.doc.reviews?.find(r => r.id === 'rev-ann')?.nodeId).toBe(repId)
  })

  test('remaps sketchTextPathSource to valid replacement path shape and fails closed for non-path replacements', () => {
    const doc = blank('Paste replace text path')
    doc.schemaVersion = 42
    const oldPath = node('ellipse', 20, 20, 120, 120)
    const newPath = node('ellipse', 260, 20, 200, 160)
    const nonPathFrame = node('frame', 520, 20, 140, 140)
    for (const n of [oldPath, newPath, nonPathFrame]) doc.nodes[n.id] = n
    doc.pages[0].children = [oldPath.id, newPath.id, nonPathFrame.id]
    const tp = attachLinkedPathText(doc, oldPath)

    // 1. Valid path replacement remaps link, immediately syncs path geometry, and keeps following subsequent edits.
    const ed1 = makeEditor(structuredClone(doc))
    ed1.select([newPath.id])
    ed1.copy()
    ed1.select([oldPath.id])
    ed1.pasteToSelection(true)
    const after1 = ed1.state.doc
    validateDocument(after1)
    const [repPathId] = ed1.state.selection
    expect(after1.nodes[oldPath.id]).toBeUndefined()
    expect(linkedTextPathSourceId(after1.nodes[tp.id])).toBe(repPathId)
    expect(after1.nodes[tp.id].width).toBeCloseTo(200, 4)
    expect(networkMaxX(after1.nodes[tp.id])).toBeCloseTo(200, 3)

    // Further resize of the replacement path continues driving linked path text.
    ed1.change('Resize replacement path', d => {
      d.nodes[repPathId].width = 260
    })
    expect(ed1.state.doc.nodes[tp.id].width).toBeCloseTo(260, 4)
    expect(networkMaxX(ed1.state.doc.nodes[tp.id])).toBeCloseTo(260, 3)

    // 2. Non-path replacement (frame) fails closed: detaches source binding while preserving last valid textPath snapshot.
    const ed2 = makeEditor(structuredClone(doc))
    ed2.select([nonPathFrame.id])
    ed2.copy()
    ed2.select([oldPath.id])
    ed2.pasteToSelection(true)
    const after2 = ed2.state.doc
    validateDocument(after2)
    expect(linkedTextPathSourceId(after2.nodes[tp.id])).toBeUndefined()
    expect(after2.nodes[tp.id].textPath?.network.vertices.length).toBeGreaterThan(0)
  })
})

describe('#7245 post-layout text-on-path synchronization for variables and Auto Layout', () => {
  test('variable mode switch and variable cell edit immediately sync linked path text bounds and network', () => {
    const doc = blank('Text path variable sync')
    doc.schemaVersion = 42
    const colId = createVariableCollection(doc, 'Sizes', false, 'en')
    const compactMode = doc.designSystem!.collections[colId].modes[0]
    addVariableMode(doc, colId, 'Wide')
    const wideMode = doc.designSystem!.collections[colId].modes[1]
    const widthVar = createVariable(doc, colId, 'number', false, 'en')
    setVariableCell(doc, widthVar, compactMode, 120)
    setVariableCell(doc, widthVar, wideMode, 320)

    const circle = node('ellipse', 40, 40, 120, 120)
    circle.bindings = { width: widthVar }
    doc.nodes[circle.id] = circle
    doc.pages[0].children = [circle.id]
    doc.pages[0].variableModes = { [colId]: compactMode }
    const tp = attachLinkedPathText(doc, circle)

    const editor = makeEditor(doc)
    expect(editor.state.doc.nodes[circle.id].width).toBeCloseTo(120, 4)
    expect(editor.state.doc.nodes[tp.id].width).toBeCloseTo(120, 4)
    expect(networkMaxX(editor.state.doc.nodes[tp.id])).toBeCloseTo(120, 3)

    // 1. Switch variable mode Compact (120) -> Wide (320).
    editor.change('Switch mode to Wide', d => {
      d.pages[0].variableModes = { [colId]: wideMode }
    })
    expect(editor.state.doc.nodes[circle.id].width).toBeCloseTo(320, 4)
    expect(editor.state.doc.nodes[tp.id].width).toBeCloseTo(320, 4)
    expect(networkMaxX(editor.state.doc.nodes[tp.id])).toBeCloseTo(320, 3)

    // Undo restores both source and path text atomically.
    editor.undo()
    expect(editor.state.doc.nodes[circle.id].width).toBeCloseTo(120, 4)
    expect(editor.state.doc.nodes[tp.id].width).toBeCloseTo(120, 4)
    expect(networkMaxX(editor.state.doc.nodes[tp.id])).toBeCloseTo(120, 3)

    // 2. Edit variable cell value directly in current mode (120 -> 280).
    editor.change('Edit width variable cell', d => {
      setVariableCell(d, widthVar, compactMode, 280)
    })
    expect(editor.state.doc.nodes[circle.id].width).toBeCloseTo(280, 4)
    expect(editor.state.doc.nodes[tp.id].width).toBeCloseTo(280, 4)
    expect(networkMaxX(editor.state.doc.nodes[tp.id])).toBeCloseTo(280, 3)
  })

  test('Auto Layout container resize and sibling resize driving a width:fill source shape sync linked path text position and width', () => {
    const doc = blank('Text path auto layout sync')
    doc.schemaVersion = 42
    const frame = node('frame', 0, 0, 200, 120)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [16, 16, 16, 16] }
    const sibling = node('rectangle', 0, 0, 40, 60)
    const source = node('ellipse', 0, 0, 100, 60)
    source.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    frame.children = [sibling.id, source.id]
    for (const n of [frame, sibling, source]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    // Verify initial Auto Layout placement: x = 16 + 40 + 12 = 68, w = 200 - 16 - 40 - 12 - 16 = 116.
    expect(editor.state.doc.nodes[source.id].transform[4]).toBeCloseTo(68, 4)
    expect(editor.state.doc.nodes[source.id].width).toBeCloseTo(116, 4)

    // Attach two linked path text layers: one page-level and one absolute child inside the Auto Layout frame.
    let tpPageId = ''
    let tpAbsId = ''
    editor.change('Attach linked path texts', d => {
      const tpPage = attachLinkedPathText(d, d.nodes[source.id])
      tpPageId = tpPage.id
      const tpAbs = attachLinkedPathText(d, d.nodes[source.id], frame.id)
      tpAbs.sizing = { ...defaultSizing(), absolute: true }
      tpAbsId = tpAbs.id
    })

    // Resize Auto Layout frame 200 -> 420 and widen fixed sibling 40 -> 100 -> source becomes { x: 128, w: 276 }.
    editor.change('Resize Auto Layout container and sibling', d => {
      d.nodes[frame.id].width = 420
      d.nodes[sibling.id].width = 100
    })
    const after = editor.state.doc
    validateDocument(after)
    expect(after.nodes[source.id].transform[4]).toBeCloseTo(128, 4)
    expect(after.nodes[source.id].width).toBeCloseTo(276, 4)

    for (const tpId of [tpPageId, tpAbsId]) {
      expect(after.nodes[tpId].transform[4]).toBeCloseTo(128, 4)
      expect(after.nodes[tpId].width).toBeCloseTo(276, 4)
      expect(networkMaxX(after.nodes[tpId])).toBeCloseTo(276, 3)
    }
  })

  test('variable-driven path text inside a main component propagates synced network to component instances', () => {
    const doc = blank('Component path text variable sync')
    doc.schemaVersion = 42
    const colId = createVariableCollection(doc, 'Radius', false, 'en')
    const modeA = doc.designSystem!.collections[colId].modes[0]
    addVariableMode(doc, colId, 'Large')
    const modeB = doc.designSystem!.collections[colId].modes[1]
    const wVar = createVariable(doc, colId, 'number', false, 'en')
    setVariableCell(doc, wVar, modeA, 100)
    setVariableCell(doc, wVar, modeB, 220)

    const master = node('frame', 0, 0, 300, 200)
    master.component = { variants: {}, properties: {} }
    const shape = node('ellipse', 10, 10, 100, 100)
    shape.componentKey = 'arc'
    shape.bindings = { width: wVar }
    master.children = [shape.id]
    doc.nodes[master.id] = master
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [master.id]
    doc.pages[0].variableModes = { [colId]: modeA }
    const tp = attachLinkedPathText(doc, shape, master.id)
    tp.componentKey = 'arc-text'

    const inst = node('frame', 340, 0, 300, 200)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    doc.nodes[inst.id] = inst
    doc.pages[0].children.push(inst.id)

    const editor = makeEditor(doc)
    editor.change('Switch mode to Large', d => {
      d.pages[0].variableModes = { [colId]: modeB }
    })
    const after = editor.state.doc
    expect(after.nodes[tp.id].width).toBeCloseTo(220, 4)
    const instText = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === inst.id && n.instanceOrigin.key === 'arc-text',
    )
    expect(instText).toBeDefined()
    expect(instText?.width).toBeCloseTo(220, 4)
    expect(networkMaxX(instText)).toBeCloseTo(220, 3)
  })
})

describe('#7244 Suggest Auto Layout (slice exclusion, cleared alignSelf, group content bounds)', () => {
  test('excludes slice children from flow layout so preserve-geometry never collapses siblings onto slices', () => {
    const doc = blank('Suggest layout slice')
    doc.schemaVersion = 42
    const frame = node('frame', 0, 0, 300, 100)
    const rect1 = node('rectangle', 20, 20, 60, 60)
    const slice = node('slice', 100, 20, 60, 60)
    const rect2 = node('rectangle', 180, 20, 60, 60)
    frame.children = [rect1.id, slice.id, rect2.id]
    for (const n of [frame, rect1, slice, rect2]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    const preview = editor.previewSuggestedLayout(frame.id)
    expect(preview.suggestions).toHaveLength(1)
    expect(preview.suggestions[0].changes[0].order).toEqual([rect1.id, rect2.id])
    expect(preview.suggestions[0].changes[0].layout.gap).toBe(100)

    editor.applySuggestedLayout(preview, 'preserve-geometry')
    const after = editor.state.doc
    validateDocument(after)
    expect(after.nodes[rect1.id].transform[4]).toBeCloseTo(20, 6)
    expect(after.nodes[slice.id].transform[4]).toBeCloseTo(100, 6)
    expect(after.nodes[rect2.id].transform[4]).toBeCloseTo(180, 6)
    expect(after.nodes[frame.id].children).toEqual([rect1.id, slice.id, rect2.id])

    // When a slice creates an irregular gap among 3+ flow rects, suggest declines rather than collapsing.
    const doc2 = blank('Suggest layout slice irregular')
    const frame2 = node('frame', 0, 0, 400, 100)
    const a = node('rectangle', 20, 20, 60, 60)
    const s = node('slice', 100, 20, 60, 60)
    const b = node('rectangle', 180, 20, 60, 60)
    const c = node('rectangle', 260, 20, 60, 60)
    frame2.children = [a.id, s.id, b.id, c.id]
    for (const n of [frame2, a, s, b, c]) doc2.nodes[n.id] = n
    doc2.pages[0].children = [frame2.id]
    expect(previewLayoutSuggestion(doc2, frame2.id).suggestions).toEqual([])
  })

  test('accepts fixed children after alignSelf is cleared via applyNodeSizing while still rejecting active alignSelf or grid spans', () => {
    const doc = blank('Suggest layout cleared alignSelf')
    const frame = node('frame', 0, 0, 240, 100)
    const c1 = node('rectangle', 20, 20, 80, 60)
    const c2 = node('rectangle', 120, 20, 80, 60)
    frame.children = [c1.id, c2.id]
    for (const n of [frame, c1, c2]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id]

    // Active alignSelf still requires explicit layout editing.
    applyNodeSizing(doc, c1, { alignSelf: 'center' })
    expect(previewLayoutSuggestion(doc, frame.id).suggestions).toEqual([])

    // Clearing alignSelf deletes the key (alignSelf === undefined); preview must accept it.
    applyNodeSizing(doc, c1, { alignSelf: undefined })
    expect(c1.sizing?.alignSelf).toBeUndefined()
    const editor = makeEditor(doc)
    const preview = editor.previewSuggestedLayout(frame.id)
    expect(preview.suggestions).toHaveLength(1)
    editor.applySuggestedLayout(preview, 'preserve-geometry')
    expect(editor.state.doc.nodes[c1.id].transform[4]).toBeCloseTo(20, 6)
    expect(editor.state.doc.nodes[c2.id].transform[4]).toBeCloseTo(120, 6)

    // Non-default columnSpan or columnStart is still rejected.
    const docSpan = structuredClone(doc)
    applyNodeSizing(docSpan, docSpan.nodes[c1.id], { columnSpan: 2 })
    expect(previewLayoutSuggestion(docSpan, frame.id).suggestions).toEqual([])
  })

  test('materializes group content bounds and normalizes pass-through blend for both wide (>160px) and compact groups', () => {
    // Case A: Group with stale 160x120 default bounds and children spanning x=20..220 + animation & repeat.
    const docWide = blank('Wide group suggest')
    docWide.schemaVersion = 42
    const wideGroup = node('group', 100, 50, 160, 120)
    wideGroup.blend = 'pass-through'
    const r1 = node('rectangle', 20, 10, 80, 40)
    r1.repeat = { ...defaultRepeat(r1), pivot: { x: 20, y: 10 } }
    const r2 = node('rectangle', 140, 10, 80, 40)
    wideGroup.children = [r1.id, r2.id]
    for (const n of [wideGroup, r1, r2]) docWide.nodes[n.id] = n
    docWide.pages[0].children = [wideGroup.id]
    const clip = createClip(docWide, docWide.pages[0].id, [r1.id])
    docWide.animations = [clip]

    const edWide = makeEditor(docWide)
    const r1WorldBefore = worldOrigin(edWide.state.doc, r1.id)
    const r2WorldBefore = worldOrigin(edWide.state.doc, r2.id)
    const widePreview = edWide.previewSuggestedLayout(wideGroup.id)
    expect(widePreview.suggestions).toHaveLength(1)
    expect(widePreview.suggestions[0].changes[0].layout).toMatchObject({
      mode: 'horizontal',
      gap: 40,
      padding: [0, 0, 0, 0],
    })
    edWide.applySuggestedLayout(widePreview, 'preserve-geometry')
    const afterWide = edWide.state.doc
    validateDocument(afterWide)
    expect(afterWide.nodes[wideGroup.id].kind).toBe('frame')
    expect(afterWide.nodes[wideGroup.id].blend).toBe('normal')
    expect(afterWide.nodes[wideGroup.id].width).toBeCloseTo(200, 6)
    expect(afterWide.nodes[wideGroup.id].height).toBeCloseTo(40, 6)
    expect(afterWide.nodes[wideGroup.id].layout?.padding).toEqual([0, 0, 0, 0])
    expect(worldOrigin(afterWide, r1.id)).toEqual(r1WorldBefore)
    expect(worldOrigin(afterWide, r2.id)).toEqual(r2WorldBefore)
    expect(afterWide.nodes[r1.id].repeat?.pivot).toEqual({ x: 0, y: 0 })
    expect(afterWide.animations?.[0].tracks[0].keyframes[0].value.transform.slice(4)).toEqual([0, 0])

    // Case B: Compact group inside stale 160x120 bounds writes zero phantom padding and resets pass-through blend.
    const docCompact = blank('Compact group suggest')
    docCompact.schemaVersion = 42
    const compactGroup = node('group', 0, 0, 160, 120)
    compactGroup.blend = 'pass-through'
    const c1 = node('rectangle', 10, 10, 40, 40)
    const c2 = node('rectangle', 70, 10, 40, 40)
    compactGroup.children = [c1.id, c2.id]
    for (const n of [compactGroup, c1, c2]) docCompact.nodes[n.id] = n
    docCompact.pages[0].children = [compactGroup.id]

    const edCompact = makeEditor(docCompact)
    const c1Before = worldOrigin(edCompact.state.doc, c1.id)
    const c2Before = worldOrigin(edCompact.state.doc, c2.id)
    const compactPreview = edCompact.previewSuggestedLayout(compactGroup.id)
    expect(compactPreview.suggestions).toHaveLength(1)
    edCompact.applySuggestedLayout(compactPreview, 'preserve-geometry')
    const afterCompact = edCompact.state.doc
    validateDocument(afterCompact)
    expect(afterCompact.nodes[compactGroup.id].kind).toBe('frame')
    expect(afterCompact.nodes[compactGroup.id].blend).toBe('normal')
    expect(afterCompact.nodes[compactGroup.id].width).toBeCloseTo(100, 6)
    expect(afterCompact.nodes[compactGroup.id].height).toBeCloseTo(40, 6)
    expect(afterCompact.nodes[compactGroup.id].layout?.padding).toEqual([0, 0, 0, 0])
    expect(worldOrigin(afterCompact, c1.id)).toEqual(c1Before)
    expect(worldOrigin(afterCompact, c2.id)).toEqual(c2Before)

    // Direct applyLayoutSuggestion preserves explicit non-pass-through blend (e.g. multiply).
    const docBlend = structuredClone(docCompact)
    docBlend.nodes[compactGroup.id].blend = 'multiply'
    const pBlend = previewLayoutSuggestion(docBlend, compactGroup.id)
    applyLayoutSuggestion(docBlend, compactGroup.id, pBlend.fingerprint, 'preserve-geometry')
    expect(docBlend.nodes[compactGroup.id].blend).toBe('multiply')
  })
})

describe('#7243 component slots repeat/animation rebase, sizing cleanup, and cross-page fail-closed', () => {
  function slotGridFixture() {
    const { doc, page1, page2 } = twoPageDoc('Slot rebase & cross-page')
    const master = node('frame', 0, 0, 260, 200)
    master.component = { variants: {}, properties: {} }
    const slotHost = node('frame', 0, 0, 260, 200)
    slotHost.componentKey = 'body'
    slotHost.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 8, lineGap: 8, padding: [8, 8, 8, 8] }
    const fallback = node('text', 8, 8, 80, 24)
    slotHost.children = [fallback.id]
    master.children = [slotHost.id]

    const inst = node('frame', 420, 140, 260, 200)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }

    const animItem = node('rectangle', 500, 200, 60, 40)
    animItem.repeat = {
      count: 3,
      translation: { x: 20, y: 0 },
      pivot: { x: 500, y: 200 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    const p2Item = node('rectangle', 40, 40, 60, 40)

    for (const n of [master, slotHost, fallback, inst, animItem, p2Item]) doc.nodes[n.id] = n
    page1.children = [master.id, inst.id, animItem.id]
    page2.children = [p2Item.id]
    declareSlot(doc, slotHost.id, 'Body', 'body')

    const clip1 = createClip(doc, page1.id, [animItem.id])
    const clip2 = createClip(doc, page2.id, [p2Item.id])
    doc.animations = [clip1, clip2]
    return { doc, page1, page2, inst, animItem, p2Item, clip1, clip2 }
  }

  test('assignSlot rebases repeat.pivot and animation keyframes into slot host coordinates; clear slot & resetInstance rebase back and clear non-layout sizing', () => {
    // Path A: Clear via assignComponentSlot(inst, 'body', null)
    const fxA = slotGridFixture()
    const edA = makeEditor(fxA.doc)
    const assignRes = edA.assignComponentSlot(fxA.inst.id, 'body', [fxA.animItem.id])
    expect(assignRes?.status).toBe('committed')

    const inSlot = edA.state.doc
    validateDocument(inSlot)
    // Slot host world origin is (420, 140), so (500, 200) rebases to (80, 60).
    expect(inSlot.nodes[fxA.animItem.id].repeat?.pivot).toEqual({ x: 80, y: 60 })
    const inSlotKf0 = inSlot.animations?.find(c => c.id === fxA.clip1.id)?.tracks[0].keyframes[0].value.transform
    expect(inSlotKf0?.slice(4)).toEqual([80, 60])

    // Configure Grid sizing inside the slot.
    edA.change('Set grid slot sizing', d => {
      d.nodes[fxA.animItem.id].sizing = {
        ...defaultSizing(),
        width: 'fill',
        height: 'fixed',
        columnSpan: 2,
        rowSpan: 1,
        columnStart: 1,
        justifySelf: 'center',
      }
    })

    // Clear slot back to Page 1.
    const clearRes = edA.assignComponentSlot(fxA.inst.id, 'body', null)
    expect(clearRes?.status).toBe('committed')
    const afterClear = edA.state.doc
    validateDocument(afterClear)
    expect(afterClear.pages[0].children).toContain(fxA.animItem.id)
    expect(afterClear.nodes[fxA.animItem.id].repeat?.pivot).toEqual({ x: 500, y: 200 })
    const afterClearKf0 = afterClear.animations?.find(c => c.id === fxA.clip1.id)?.tracks[0].keyframes[0].value.transform
    expect(afterClearKf0?.slice(4)).toEqual([500, 200])
    expect(afterClear.nodes[fxA.animItem.id].sizing?.width).toBe('fixed')
    expect(afterClear.nodes[fxA.animItem.id].sizing?.columnSpan).toBe(1)
    expect(afterClear.nodes[fxA.animItem.id].sizing?.columnStart).toBeUndefined()
    expect(afterClear.nodes[fxA.animItem.id].sizing?.justifySelf).toBeUndefined()

    // Path B: Release via editor.resetInstance(instId) and direct resetInstance(doc, instId).
    const fxB = slotGridFixture()
    const edB = makeEditor(fxB.doc)
    edB.assignComponentSlot(fxB.inst.id, 'body', [fxB.animItem.id])
    edB.change('Set grid slot sizing', d => {
      d.nodes[fxB.animItem.id].sizing = {
        ...defaultSizing(),
        width: 'fill',
        height: 'fixed',
        columnSpan: 2,
        rowSpan: 1,
      }
    })
    // Also verify direct resetInstance(doc, instId) on a cloned plain document.
    const plainClone = structuredClone(edB.state.doc)
    resetInstance(plainClone, fxB.inst.id)
    expect(plainClone.pages[0].children).toContain(fxB.animItem.id)
    expect(plainClone.nodes[fxB.animItem.id].repeat?.pivot).toEqual({ x: 500, y: 200 })
    expect(plainClone.animations?.find(c => c.id === fxB.clip1.id)?.tracks[0].keyframes[0].value.transform.slice(4)).toEqual([500, 200])
    expect(plainClone.nodes[fxB.animItem.id].sizing?.width).toBe('fixed')
    expect(plainClone.nodes[fxB.animItem.id].sizing?.columnSpan).toBe(1)

    edB.resetInstance(fxB.inst.id)
    const afterReset = edB.state.doc
    validateDocument(afterReset)
    expect(afterReset.pages[0].children).toContain(fxB.animItem.id)
    expect(afterReset.nodes[fxB.animItem.id].repeat?.pivot).toEqual({ x: 500, y: 200 })
    expect(afterReset.animations?.find(c => c.id === fxB.clip1.id)?.tracks[0].keyframes[0].value.transform.slice(4)).toEqual([500, 200])
    expect(afterReset.nodes[fxB.animItem.id].sizing?.width).toBe('fixed')
    expect(afterReset.nodes[fxB.animItem.id].sizing?.columnSpan).toBe(1)
  })

  test('rejects cross-page slot assignment fail-closed without mutating document or erasing Page 2 animation clips', () => {
    const fx = slotGridFixture()
    const editor = makeEditor(fx.doc)
    const before = editor.state.doc

    // Direct assignSlot rejects atomically.
    const plain = structuredClone(before)
    expect(() => assignSlot(plain, fx.inst.id, 'body', [fx.p2Item.id])).toThrow(/same page/i)
    expect(plain).toEqual(before)

    // Editor.assignComponentSlot rejects and preserves Page 2 node + clip2 intact.
    const res = editor.assignComponentSlot(fx.inst.id, 'body', [fx.p2Item.id])
    expect(res?.status).toBe('rejected')
    expect(editor.state.doc).toBe(before)
    expect(editor.state.doc.pages[1].children).toContain(fx.p2Item.id)
    const p2Clip = editor.state.doc.animations?.find(c => c.id === fx.clip2.id)
    expect(p2Clip?.pageId).toBe(fx.page2.id)
    expect(p2Clip?.tracks[0].nodeId).toBe(fx.p2Item.id)
  })
})

describe('#7254 component slots releaseSlotRoot empty-key cleanup & section/slice admission', () => {
  function basicSlotDoc() {
    const doc = blank('Slot #7254')
    doc.schemaVersion = 42
    const master = node('frame', 0, 0, 200, 140)
    master.component = { variants: {}, properties: {} }
    const slotHost = node('frame', 0, 0, 200, 140)
    slotHost.componentKey = 'body'
    const fallback = node('text', 8, 8, 80, 24)
    slotHost.children = [fallback.id]
    master.children = [slotHost.id]

    const inst = node('frame', 240, 0, 200, 140)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    const item1 = node('rectangle', 10, 180, 60, 40)
    const item2 = node('rectangle', 90, 180, 60, 40)
    const sec = node('section', 200, 180, 160, 120)
    const slc = node('slice', 400, 180, 80, 80)

    for (const n of [master, slotHost, fallback, inst, item1, item2, sec, slc]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, inst.id, item1.id, item2.id, sec.id, slc.id]
    declareSlot(doc, slotHost.id, 'Body', 'body')
    return { doc, master, slotHost, inst, item1, item2, sec, slc }
  }

  test('releaseSlotRoot removes empty slot key and empty slotContents so removeSlot is never deadlocked (and editor.remove works too)', () => {
    const { doc, master, inst, item1, item2 } = basicSlotDoc()
    const editor = makeEditor(doc)

    // Assign two items: releasing only one retains the remaining item and keeps removeSlot blocked.
    expect(editor.assignComponentSlot(inst.id, 'body', [item1.id, item2.id])?.status).toBe('committed')
    const plain = structuredClone(editor.state.doc)
    expect(releaseSlotRoot(plain, item1.id)).toBe(true)
    expect(plain.nodes[inst.id].instance?.slotContents).toEqual({ body: [item2.id] })
    expect(() => removeSlot(plain, master.id, 'body')).toThrow(/Reset or detach/i)

    // Releasing the last item deletes both slotContents.body and empty slotContents, unblocking removeSlot.
    expect(releaseSlotRoot(plain, item2.id)).toBe(true)
    expect(plain.nodes[inst.id].instance?.slotContents).toBeUndefined()
    expect(() => removeSlot(plain, master.id, 'body')).not.toThrow()
    expect(plain.nodes[master.id].component?.slots?.body).toBeUndefined()

    // Deleting assigned slot content directly via Editor.remove also cleans slotContents so removeComponentSlot succeeds.
    editor.select([item1.id, item2.id])
    editor.remove()
    expect(editor.state.doc.nodes[inst.id].instance?.slotContents).toBeUndefined()
    editor.removeComponentSlot(master.id, 'body')
    validateDocument(editor.state.doc)
    expect(editor.state.doc.nodes[master.id].component?.slots?.body).toBeUndefined()
  })

  test('assignSlot fails closed with invalid_parent for section and slice roots without mutating document', () => {
    const { doc, inst, sec, slc } = basicSlotDoc()
    const editor = makeEditor(doc)
    const before = editor.state.doc

    for (const illegalId of [sec.id, slc.id]) {
      const plain = structuredClone(before)
      let caught: unknown
      try {
        assignSlot(plain, inst.id, 'body', [illegalId])
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(SelectionCommandError)
      expect((caught as SelectionCommandError).code).toBe('invalid_parent')
      expect(plain).toEqual(before)

      const res = editor.assignComponentSlot(inst.id, 'body', [illegalId])
      expect(res?.status).toBe('rejected')
      expect(editor.state.doc).toBe(before)
    }
  })
})
