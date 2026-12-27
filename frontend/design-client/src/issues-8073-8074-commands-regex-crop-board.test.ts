import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  boardObjects,
  boardToolLabel,
  codeBlockHeightForText,
  resizeBoardObjects,
  resizeTable,
} from './board-tools'
import {
  evaluateBooleanContainer,
  flattenEditableNetworks,
  flattenMixedOperands,
} from './commands/flatten-command'
import {
  applyOutlinePlan,
  runOutlineCommand,
  type OutlineHost,
} from './commands/outline-command'
import {
  assertUnlocked,
  containerContentBounds,
  directChildInParent,
  indexSelection,
  lowestCommonParent,
  prepareSelectionArrangement,
  SelectionCommandError,
  selectionCommandAdmission,
} from './commands/selection-command'
import { slotCommandReason } from './component-slot-commands'
import { insertInstance, stampKeys } from './components'
import { emptySystem, publishLibrary } from './design-system'
import { Editor } from './engine'
import { allParents, contoursToNetwork } from './geometry'
import {
  closeImageCrop,
  previewImageCrop,
  requestImageCrop,
  resizeCropBounds,
} from './image-editing'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultSizing,
  node,
  paint,
  stroke,
  type DesignDocument,
  type DesignNode,
} from './model'
import { safeRegex } from './safe-regex'
import {
  applySketchLibraryUpdatePackage,
  sketchLibraryChanges,
} from './sketch-library-updates'
import {
  editSketchStack,
  sketchStackArrowPlan,
} from './sketch-stack-commands'

function makeComponent(doc: DesignDocument, comp: DesignNode, name: string) {
  comp.name = name
  comp.component = { variants: {}, properties: {}, description: '' }
  stampKeys(doc, comp.id)
}

afterEach(() => {
  closeImageCrop()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

describe('#8073 safeRegex, outline-command, sketch-stack-commands, selection-command, and component-slot-commands', () => {
  it('safeRegex rejects literal-bridged polynomial ReDoS and handles repeated braces linearly while keeping linear patterns', () => {
    const bridgedBypassPatterns = [
      'a+aa+aa+aa+aa+aa+b',
      '.*a.*a.*a.*a.*a.*a!',
      '.*ab.*ab.*ab.*!',
      'a+(aa+)',
      '(a+a)a+',
      '.*(foo.*)bar',
      'a+(?:a|b)a+',
      '[^a]+b[^a]+',
      'a+a{1}a+',
      '(a+)+b',
    ]
    for (const pattern of bridgedBypassPatterns) {
      expect(safeRegex(pattern), pattern).toBe(false)
    }

    // Repeated `{` must not exhibit quadratic slice overhead or exceed length cap.
    const started = performance.now()
    expect(safeRegex('{'.repeat(900))).toBe(true)
    expect(safeRegex('{'.repeat(5000))).toBe(false)
    expect(performance.now() - started).toBeLessThan(200)

    // Deep nesting fails closed.
    expect(safeRegex('('.repeat(40) + 'a' + ')'.repeat(40))).toBe(false)

    // Linear-time controls stay accepted.
    for (const safe of [
      '^([a-z]+)(\\d+)$',
      '^([a-z]+)-([a-z]+)$',
      '^Layer\\s+\\d+$',
      'a+A+a+A+X',
      '(card|btn)?',
      '((icon)_)?16',
      'a+(?:b|c)a+',
      '[^-]+-[^-]+',
    ]) {
      expect(safeRegex(safe), safe).toBe(true)
    }
    expect(safeRegex('[^a]+A+', { ignoreCase: true })).toBe(true)
  })

  it('outline-command protects live instance leaf shapes/text, guards cycles, and localizes in English', async () => {
    const doc = blank('Outline instance guard')
    doc.schemaVersion = 38
    const comp = node('frame', 0, 0, 120, 80)
    const rect = node('rectangle', 10, 10, 60, 40)
    rect.strokes = [stroke('#111111', 2)]
    const txt = node('text', 10, 52, 60, 20)
    txt.text = 'Label'
    txt.strokes = [stroke('#111111', 1)]
    comp.children = [rect.id, txt.id]
    doc.nodes[comp.id] = comp
    doc.nodes[rect.id] = rect
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [comp.id]

    makeComponent(doc, comp, 'Card')
    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 180, y: 0 })
    const ed = new Editor(doc)
    const projectedDoc = structuredClone(ed.state.doc)
    ed.dispose()
    const inst = projectedDoc.nodes[instId]
    const instRectId = inst.children.find(cid => projectedDoc.nodes[cid]?.kind === 'rectangle')!
    const instTextId = inst.children.find(cid => projectedDoc.nodes[cid]?.kind === 'text')!
    expect(projectedDoc.nodes[instRectId].instanceOrigin).toBeTruthy()
    expect(projectedDoc.nodes[instTextId].instanceOrigin).toBeTruthy()

    interfacePreference.set({ locale: 'en' })
    const notifications: string[] = []
    const commits: string[] = []
    const runGeometry = vi.fn(async () => [[[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]]])
    const makeHost = (selection: string[]): OutlineHost => ({
      doc: () => projectedDoc,
      selection: () => selection,
      page: () => projectedDoc.pages[0].id,
      disposed: () => false,
      epoch: () => 1,
      busy: () => {},
      idle: () => {},
      notify: msg => notifications.push(msg),
      runGeometry,
      commit: (label, mutate) => {
        commits.push(label)
        mutate(projectedDoc)
      },
    })

    // Live instance leaf rectangle + text must NOT be outlined or deleted.
    await runOutlineCommand(makeHost([instRectId, instTextId]))
    expect(runGeometry).not.toHaveBeenCalled()
    expect(commits).toEqual([])
    expect(projectedDoc.nodes[instRectId]).toBeDefined()
    expect(projectedDoc.nodes[instTextId]).toBeDefined()
    expect(notifications[0]).toBe('Selected layers have no strokes to outline')

    // Standalone stroked rectangle commits with localized English undo label.
    const freeRect = node('rectangle', 360, 0, 50, 50)
    freeRect.strokes = [stroke('#222222', 2)]
    projectedDoc.nodes[freeRect.id] = freeRect
    projectedDoc.pages[0].children.push(freeRect.id)
    await runOutlineCommand(makeHost([freeRect.id]))
    expect(commits).toEqual(['Outline Stroke'])

    // Protected page notification is localized in English.
    projectedDoc.designSystem = emptySystem()
    projectedDoc.designSystem.sketchContainers = { figDocument: { source: 'figma', internalPages: [projectedDoc.pages[0].id] } }
    notifications.length = 0
    await runOutlineCommand(makeHost([rect.id]))
    expect(notifications[0]).toBe('Protected pages or external library layers cannot be modified')

    // Cyclic removeTree in applyOutlinePlan terminates cleanly without RangeError.
    const cycDoc = blank('Cyclic outline')
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('rectangle', 0, 0, 20, 20)
    a.children = [b.id]
    b.children = [a.id]
    cycDoc.nodes[a.id] = a
    cycDoc.nodes[b.id] = b
    cycDoc.pages[0].children = [a.id]
    expect(() => applyOutlinePlan(cycDoc, {
      mutations: [{ kind: 'replace', sourceId: a.id, roots: [] }],
      additions: [],
      textPlans: new Map(),
      selection: [],
    })).not.toThrow()
    expect(cycDoc.nodes[a.id]).toBeUndefined()
    expect(cycDoc.nodes[b.id]).toBeUndefined()
  })

  it('sketch-stack-commands returns undefined on empty selection, tolerates non-integer spans, and localizes all 6 undo labels', () => {
    const doc = blank('Sketch stack tests')
    doc.schemaVersion = 38
    const stack = node('frame', 0, 0, 300, 200)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const childA = node('rectangle', 0, 0, 50, 50)
    const childB = node('rectangle', 60, 0, 50, 50)
    stack.children = [childA.id, childB.id]

    doc.nodes[stack.id] = stack
    doc.nodes[childA.id] = childA
    doc.nodes[childB.id] = childB
    doc.pages[0].children = [stack.id]

    const editor = new Editor(doc)
    try {
      // Empty selection returns undefined so normal arrow movement handles it.
      editor.select([])
      expect(sketchStackArrowPlan(editor, 'ArrowRight', false)).toBeUndefined()

      // Non-integer columnSpan / rowSpan / columns in runtime grid state never throws BigInt RangeError.
      const gridDoc = blank('Non-integer grid spans')
      gridDoc.schemaVersion = 38
      const grid = node('frame', 0, 0, 300, 200)
      grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2.5 }
      const gridA = node('rectangle', 0, 0, 80, 40)
      gridA.sizing = { ...defaultSizing(), columnSpan: 1.5, rowSpan: 1.7, columnStart: 1.4, rowStart: 1.2 }
      const gridB = node('rectangle', 90, 0, 80, 40)
      grid.children = [gridA.id, gridB.id]
      gridDoc.nodes[grid.id] = grid
      gridDoc.nodes[gridA.id] = gridA
      gridDoc.nodes[gridB.id] = gridB
      gridDoc.pages[0].children = [grid.id]
      const fakeEditor = {
        state: { doc: gridDoc, busy: false, page: gridDoc.pages[0].id, selection: [gridA.id] },
        readOnly: false,
        interactionActive: false,
        parentMap: () => allParents(gridDoc),
        topSelection: () => [gridA.id],
      } as unknown as Editor
      expect(() => sketchStackArrowPlan(fakeEditor, 'ArrowRight', false)).not.toThrow()

      // English undo titles across all 6 editSketchStack command branches.
      interfacePreference.set({ locale: 'en' })
      editor.select([stack.id])
      editSketchStack(editor, 'sketch-stack-vertical')
      expect(editor.undoLabel).toBe('Edit Stack Layout')
      editSketchStack(editor, 'sketch-stack-wrap')
      expect(editor.undoLabel).toBe('Toggle Stack Wrap')
      editSketchStack(editor, 'sketch-stack-wrap-center')
      expect(editor.undoLabel).toBe('Change Wrap Alignment')
      editSketchStack(editor, 'sketch-stack-include-borders')
      expect(editor.undoLabel).toBe('Toggle Include Borders in Layout')
      editSketchStack(editor, 'sketch-stack-layering-first')
      expect(editor.undoLabel).toBe('Change Stack Layering')
      editor.select([childA.id])
      editSketchStack(editor, 'sketch-ignore-stack')
      expect(editor.undoLabel).toBe('Toggle Ignore Stack')
    } finally {
      editor.dispose()
    }
  })

  it('selection-command unifies 3-node distribute, rejects invalid targets fail-closed, measures locked frames, and guards parent cycles', () => {
    const doc = blank('Selection command tests')
    const frame = node('frame', 10, 20, 200, 120)
    frame.locked = true
    const inner = node('rectangle', 15, 25, 150, 60)
    frame.children = [inner.id]
    const a = node('rectangle', 0, 0, 20, 20)
    const b = node('rectangle', 100, 0, 20, 20)
    doc.nodes[frame.id] = frame
    doc.nodes[inner.id] = inner
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [frame.id, a.id, b.id]

    // 2-node distribute agrees between admission and executor.
    expect(selectionCommandAdmission(doc, [a.id, b.id], 'distribute')).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(() => prepareSelectionArrangement(doc, [a.id, b.id], 'x', 'distribute', { fresh: true })).toThrow(SelectionCommandError)

    // Nonexistent explicit layer target fails closed with invalid_params.
    try {
      prepareSelectionArrangement(doc, [a.id, b.id], 'x', 'start', { fresh: true }, { kind: 'layer', id: 'nonexistent-target-id' })
      expect.unreachable('should reject invalid alignment target')
    } catch (error) {
      expect(error).toBeInstanceOf(SelectionCommandError)
      expect((error as SelectionCommandError).code).toBe('invalid_params')
    }

    // Read-only containerContentBounds works on locked frames.
    const box = containerContentBounds(doc, frame.id, allParents(doc))
    expect(box).toEqual({ x: 15, y: 25, width: 150, height: 60 })

    // Cyclic parents map throws SelectionCommandError('invalid_structure') instead of hanging.
    const cyclicParents = new Map<string, string>([
      [a.id, b.id],
      [b.id, a.id],
    ])
    for (const fn of [
      () => assertUnlocked(doc, a.id, cyclicParents),
      () => indexSelection(doc, [a.id], false, cyclicParents),
      () => lowestCommonParent(doc, [a.id], cyclicParents, doc.pages[0].id),
      () => directChildInParent(a.id, doc.pages[0].id, cyclicParents),
      () => containerContentBounds(doc, a.id, cyclicParents),
    ]) {
      try {
        fn()
        expect.unreachable('should reject cyclic parents')
      } catch (error) {
        expect(error).toBeInstanceOf(SelectionCommandError)
        expect((error as SelectionCommandError).code).toBe('invalid_structure')
      }
    }
  })

  it('component-slot-commands never returns undefined for regional locales like en-US when blocked', () => {
    const doc = blank('Slot locale fallback')
    doc.schemaVersion = 38
    const comp = node('frame', 0, 0, 200, 120)
    const box = node('frame', 10, 10, 100, 60)
    comp.children = [box.id]
    doc.nodes[comp.id] = comp
    doc.nodes[box.id] = box
    doc.pages[0].children = [comp.id]
    makeComponent(doc, comp, 'Panel')

    const editor = new Editor(doc)
    try {
      editor.select([box.id])
      // Permitted when editable & unlocked.
      expect(slotCommandReason('convert-to-slot', editor, 'en-US')).toBeUndefined()

      // Read-only returns English string, never undefined.
      editor.setMutationRestriction('Read only')
      const roReason = slotCommandReason('convert-to-slot', editor, 'en-US')
      expect(typeof roReason).toBe('string')
      expect(roReason).toContain('read-only')
      editor.setMutationRestriction(undefined)

      // Locked target returns English string under en-US.
      editor.change('lock', draft => { draft.nodes[box.id].locked = true })
      const lockedReason = slotCommandReason('convert-to-slot', editor, 'en-US')
      expect(typeof lockedReason).toBe('string')
      expect(lockedReason).toContain('locked')
    } finally {
      editor.dispose()
    }
  })
})

describe('#8074 sketch-library-updates, flatten-command, image-editing, and board-tools', () => {
  it('sketch-library-updates detects collection renames and component nodeMetadata/textSourceLayouts/fontSources changes, and localizes en-US', async () => {
    const prev = blank('Library v1')
    prev.schemaVersion = 38
    const comp = node('frame', 0, 0, 100, 60)
    const child = node('text', 8, 8, 80, 24)
    child.text = 'Hello'
    comp.children = [child.id]
    prev.nodes[comp.id] = comp
    prev.nodes[child.id] = child
    prev.pages[0].children = [comp.id]
    makeComponent(prev, comp, 'Button')
    prev.designSystem = {
      ...emptySystem(),
      collections: {
        col1: { name: 'Brand', modes: ['Light'], defaultMode: 'Light' },
      },
      activeModes: { col1: 'Light' },
      sketchContainers: {
        nodeMetadata: { [child.id]: { sketchTag: 'v1' } },
      },
    }

    const next = structuredClone(prev)
    next.designSystem!.collections.col1.name = 'Brand Renamed'
    next.designSystem!.sketchContainers!.nodeMetadata = { [child.id]: { sketchTag: 'v2' } }

    const changes = sketchLibraryChanges(prev, next)
    expect(changes.some(c => c.kind === 'collection' && c.id === 'col1' && c.status === 'changed')).toBe(true)
    expect(changes.some(c => c.kind === 'component' && c.id === comp.id && c.status === 'changed')).toBe(true)

    // Unchanged metadata produces zero spurious diffs.
    expect(sketchLibraryChanges(prev, structuredClone(prev))).toEqual([])

    // Regional English locale commits English undo label.
    const pkg = await publishLibrary(next, 2, true)
    const hostDoc = blank('Consumer')
    hostDoc.schemaVersion = 38
    const editor = new Editor(hostDoc)
    try {
      const ok = applySketchLibraryUpdatePackage(editor, editor.authoredDocument, pkg, { locale: 'en-US' })
      expect(ok).toBe(true)
      expect(editor.undoLabel).toBe('Update Library')
    } finally {
      editor.dispose()
    }
  })

  it('flatten-command guards cyclic boolean/group graphs and preserves evenodd fillRule when all inputs are evenodd', async () => {
    // Cyclic boolean container must not throw stack overflow.
    const cycDoc = blank('Cyclic boolean')
    const boolA = node('vector', 0, 0, 50, 50)
    boolA.booleanOperation = 'union'
    const boolB = node('vector', 10, 10, 50, 50)
    boolB.booleanOperation = 'union'
    boolA.children = [boolB.id]
    boolB.children = [boolA.id]
    cycDoc.nodes[boolA.id] = boolA
    cycDoc.nodes[boolB.id] = boolB
    cycDoc.pages[0].children = [boolA.id]

    const dummyGeometry = async () => [[[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]]]
    const parents = allParents(cycDoc)
    const evalRes = await evaluateBooleanContainer(cycDoc, boolA, parents, dummyGeometry)
    expect(evalRes.rings).toEqual([])
    const mixedRes = await flattenMixedOperands(cycDoc, [boolA.id], parents, dummyGeometry)
    expect(mixedRes).toEqual([])

    // Two evenodd hollow rings flatten preserving evenodd fillRule.
    const flatDoc = blank('Evenodd flatten')
    const makeRing = (x: number): DesignNode => {
      const v = node('vector', x, 0, 40, 40)
      v.network = contoursToNetwork([
        [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }],
        [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }],
      ])
      v.network.fillRule = 'evenodd'
      return v
    }
    const r1 = makeRing(0)
    const r2 = makeRing(60)
    flatDoc.nodes[r1.id] = r1
    flatDoc.nodes[r2.id] = r2
    flatDoc.pages[0].children = [r1.id, r2.id]

    const flattened = flattenEditableNetworks(flatDoc, [r1.id, r2.id], flatDoc.pages[0].id, allParents(flatDoc), r2, r2)
    expect('vector' in flattened).toBe(true)
    if ('vector' in flattened) {
      expect(flattened.vector.network?.fillRule).toBe('evenodd')
    }

    // Cyclic ancestor opacity map on `front` in flattenEditableNetworks terminates cleanly.
    const frontA = node('group', 0, 0, 40, 40)
    const frontB = node('group', 0, 0, 40, 40)
    frontA.opacity = 0.5
    frontB.opacity = 0.5
    flatDoc.nodes[frontA.id] = frontA
    flatDoc.nodes[frontB.id] = frontB
    const cyclicOpacityParents = new Map<string, string>([
      [r1.id, flatDoc.pages[0].id],
      [frontA.id, frontB.id],
      [frontB.id, frontA.id],
    ])
    const cycFlat = flattenEditableNetworks(flatDoc, [r1.id], flatDoc.pages[0].id, cyclicOpacityParents, r1, frontA)
    expect('vector' in cycFlat).toBe(true)
    if ('vector' in cycFlat) {
      expect(cycFlat.vector.opacity).toBeCloseTo(0.25, 6)
    }
  })

  it('image-editing blocks crop on protected pages and clamps resizeCropBounds strictly within [0, nodeWidth] x [0, nodeHeight]', () => {
    const doc = blank('Protected crop')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 120, 80)
    const imageFill = { ...paint('#ffffff'), kind: 'image' as const, image: 'data:image/png;base64,AA==', fit: 'cover' as const }
    rect.fills = [imageFill]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    doc.designSystem = emptySystem()
    doc.designSystem.sketchContainers = { figDocument: { source: 'figma', internalPages: [doc.pages[0].id] } }

    const editor = new Editor(doc)
    try {
      expect(requestImageCrop(editor, rect.id, imageFill.id)).toBe(false)
      expect(previewImageCrop(editor, rect.id, imageFill.id, [0.5, 0, 0, 0.5, 0.2, 0.2])).toBe(false)
      expect(editor.interactionActive).toBe(false)
      expect(editor.state.doc.nodes[rect.id].fills[0].transform).toBeUndefined()
    } finally {
      editor.dispose()
    }

    // Narrow layer smaller than minSize stays strictly within [0, nodeWidth] x [0, nodeHeight].
    const narrow = resizeCropBounds({ x: 0, y: 0, width: 2, height: 2 }, 'e', 10, 0, 2, 2, 4)
    expect(narrow.x).toBeGreaterThanOrEqual(0)
    expect(narrow.width).toBeLessThanOrEqual(2)
    expect(narrow.y).toBeGreaterThanOrEqual(0)
    expect(narrow.height).toBeLessThanOrEqual(2)

    // Out-of-bounds start box dragging 'e' clamps untouched edges too.
    const clamped = resizeCropBounds({ x: -50, y: -20, width: 100, height: 100 }, 'e', 10, 0, 100, 100, 4)
    expect(clamped.x).toBe(0)
    expect(clamped.y).toBe(0)
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(100)
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(100)
  })

  it('board-tools sanitizes NaN/Infinity geometry, guards resizeTable when busy, and unifies en-US localization', () => {
    expect(boardToolLabel('sticky', 'en-US')).toBe('Sticky note')
    expect(codeBlockHeightForText('const a = 1', Number.NaN, Number.NaN, Number.NaN)).toBeGreaterThanOrEqual(120)

    const sticky = boardObjects('sticky', { x: Number.NaN, y: Number.POSITIVE_INFINITY, width: Number.NaN, height: Number.NEGATIVE_INFINITY }, 'en-US')
    for (const item of sticky.nodes) {
      expect(item.transform.every(Number.isFinite)).toBe(true)
      expect(Number.isFinite(item.width) && item.width > 0).toBe(true)
      expect(Number.isFinite(item.height) && item.height > 0).toBe(true)
    }

    // Zero oldWidth / oldHeight never propagates Infinity into children during resizeBoardObjects.
    const shape = boardObjects('shape-whiteboard-square', { x: 0, y: 0, width: 100, height: 100 }, 'en-US')
    const shapeRoot = shape.nodes.find(n => n.id === shape.root)!
    shapeRoot.width = 0
    shapeRoot.height = 0
    const resized = resizeBoardObjects(shape, { x: 10, y: 20, width: 200, height: 160 }, 'en-US')
    for (const item of resized.nodes) {
      expect(item.transform.every(Number.isFinite)).toBe(true)
      expect(Number.isFinite(item.width) && item.width > 0).toBe(true)
      expect(Number.isFinite(item.height) && item.height > 0).toBe(true)
      if (item.constraints) {
        if (item.constraints.referenceWidth !== null && item.constraints.referenceWidth !== undefined) {
          expect(Number.isFinite(item.constraints.referenceWidth)).toBe(true)
        }
        if (item.constraints.referenceHeight !== null && item.constraints.referenceHeight !== undefined) {
          expect(Number.isFinite(item.constraints.referenceHeight)).toBe(true)
        }
      }
    }

    // resizeTable respects busy / interactionActive and commits English undo label under en-US.
    const doc = blank('Table busy guard')
    doc.schemaVersion = 38
    const table = boardObjects('table', { x: 0, y: 0, width: 320, height: 128 }, 'en-US', { rows: 2, columns: 2 })
    for (const item of table.nodes) doc.nodes[item.id] = item
    doc.pages[0].children = [table.root]
    const editor = new Editor(doc)
    try {
      editor.set({ busy: true })
      resizeTable(editor, table.root, 3, 2, 'en-US')
      expect(editor.state.doc.nodes[table.root].board?.rows).toBe(2)

      editor.set({ busy: false })
      resizeTable(editor, table.root, 3, 2, 'en-US')
      expect(editor.state.doc.nodes[table.root].board?.rows).toBe(3)
      expect(editor.undoLabel).toBe('Resize Table')
    } finally {
      editor.dispose()
    }
  })
})
