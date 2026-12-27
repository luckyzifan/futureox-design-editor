import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import {
  alignOffsets,
  arrangePatches,
  distributeEdgeOffsets,
  distributeOffsets,
  packOffsets,
  spacingSnap,
  tidyOffsets,
  type ArrangeCommand,
} from './align-engine'
import * as Components from './components'
import { componentFixture } from './component-fixtures'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  adjustListIndent,
  adjustTextIndentation,
  adjustTextNode,
  applyFigmaTextShortcut,
  applySelectionTextIndentation,
  commitFigmaTextCommand,
  commitListIndent,
  commitTextIndentation,
  exitListOnEmptyParagraph,
  figmaTextCommands,
  levelAt,
  listKindAt,
} from './figma-text-shortcuts'
import {
  defaultBrush,
  defaultMarker,
  defaultPencil,
  defaultTape,
  freehandNode,
  normalizeFreehandColor,
  type PencilSettings,
} from './freehand'
import { interfacePreference } from './interface-preference'
import { initializePicking, kernelLayout, kernelTextLayout } from './kernel/picking'
import {
  blank,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type Bounds,
  type DesignDocument,
  type DesignNode,
  type Network,
  type VectorCornerSource,
} from './model'
import {
  bindSketchDetachPrompt,
  canDetachSketchSymbols,
  deleteSketchPages,
  deleteSketchSelection,
  detachSketchSymbols,
  type SketchDetachPrompt,
} from './sketch-detach'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import {
  createSketchTextStyle,
  detachSketchTextStyle,
  editSketchSharedStyle,
  renameSketchSharedStyle,
  resetSketchTextStyle,
  selectLayersUsingSharedStyle,
  sketchSharedStyleMenuState,
  updateSketchTextStyle,
} from './sketch-text-style'
import { editVectorCornerRadii } from './vector-point-corners'

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function addProtectedLibraryPage(doc: DesignDocument) {
  const libPageId = uid()
  const libId = 'ext-lib-test'
  doc.schemaVersion = Math.max(doc.schemaVersion, 4) as DesignDocument['schemaVersion']
  doc.designSystem ??= emptySystem()
  doc.designSystem.libraries[libId] = {
    name: 'External Kit',
    version: 1,
    digest: 'external-kit-digest',
    pageId: libPageId,
    componentIds: [],
    nodeMap: {},
  }
  doc.pages.push({ id: libPageId, name: 'External Kit', background: '#f5f5f5', children: [] })
  return { libPageId, libId }
}

function closedPolyNetwork(points: readonly [number, number][]): Network {
  return {
    vertices: points.map(([x, y], index) => ({ id: `v${index}`, x, y })),
    edges: points.map((_, index) => ({
      id: `e${index}`,
      from: `v${index}`,
      to: `v${(index + 1) % points.length}`,
    })),
    fillRule: 'nonzero',
  }
}

// ============================================================================
// #8051 — sketch-detach.ts
// ============================================================================
describe('#8051 Sketch detach and delete guards', () => {
  test('8051-1: detachSketchSymbols localizes undo history titles in en and zh-CN', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, ids } = componentFixture()
    const editor = trackEditor(doc)
    const unbind = bindSketchDetachPrompt(editor, prompt => prompt.remove())
    try {
      editor.select([ids.a])
      detachSketchSymbols(editor, 'instance')
      expect(editor.state.message).toBe('Detach Instance')
      expect(editor.undoLabel).toBe('Detach Instance')
      editor.undo()

      detachSketchSymbols(editor, 'contents')
      expect(editor.state.message).toBe('Detach All Contents')
      expect(editor.undoLabel).toBe('Detach All Contents')
      editor.undo()

      editor.select([ids.button])
      detachSketchSymbols(editor, 'instance')
      expect(editor.state.message).toBe('Detach Component')
      expect(editor.undoLabel).toBe('Detach Component')
      editor.undo()

      interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
      editor.select([ids.a])
      detachSketchSymbols(editor, 'instance')
      expect(editor.state.message).toBe('分离实例')
      editor.undo()

      detachSketchSymbols(editor, 'contents')
      expect(editor.state.message).toBe('分离全部内容')
      editor.undo()

      editor.select([ids.button])
      detachSketchSymbols(editor, 'instance')
      expect(editor.state.message).toBe('分离组件')
    } finally {
      unbind()
    }
  })

  test('8051-2: selectedRoots and canDetachSketchSymbols block hidden nodes and instances in hidden groups', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('HiddenDetach8051')
    const master = node('frame', 0, 0, 100, 40)
    master.name = 'ButtonMaster'
    master.component = { variants: {}, properties: {} }
    doc.nodes[master.id] = master
    doc.pages[0].children.push(master.id)

    const visInstId = Components.insertInstance(doc, master.id, doc.pages[0].id, { x: 140, y: 0 })
    const hidInstId = Components.insertInstance(doc, master.id, doc.pages[0].id, { x: 280, y: 0 })
    const directHiddenId = Components.insertInstance(doc, master.id, doc.pages[0].id, { x: 420, y: 0 })
    doc.nodes[directHiddenId].visible = false

    const hiddenGroup = node('group', 260, 0, 140, 80)
    hiddenGroup.name = 'HiddenGroup'
    hiddenGroup.visible = false
    hiddenGroup.children = [hidInstId]
    doc.nodes[hiddenGroup.id] = hiddenGroup
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== hidInstId)
    doc.pages[0].children.push(hiddenGroup.id)

    const editor = trackEditor(doc)
    // Negative control: visible instance can detach.
    expect(canDetachSketchSymbols(editor, [visInstId])).toBe(true)

    // Hidden parent group instance and directly hidden instance are blocked.
    expect(canDetachSketchSymbols(editor, [hidInstId])).toBe(false)
    expect(canDetachSketchSymbols(editor, [directHiddenId])).toBe(false)
    expect(canDetachSketchSymbols(editor, [visInstId, hidInstId])).toBe(false)

    const versionBefore = editor.state.version
    detachSketchSymbols(editor, 'instance', [hidInstId])
    detachSketchSymbols(editor, 'instance', [directHiddenId])
    detachSketchSymbols(editor, 'instance', [visInstId, hidInstId])
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[hidInstId].instance?.componentId).toBe(master.id)
    expect(editor.state.doc.nodes[directHiddenId].instance?.componentId).toBe(master.id)
    expect(editor.state.doc.nodes[visInstId].instance?.componentId).toBe(master.id)
  })

  test('8051-3: detaching a component source without a bound prompt notifies the user instead of failing silently', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, ids } = componentFixture()
    const editor = trackEditor(doc)
    const versionBefore = editor.state.version

    detachSketchSymbols(editor, 'instance', [ids.button])
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[ids.button].component).toBeDefined()
    expect(editor.state.message).toBe('The detach confirmation could not be shown. Select the source again.')
    expect(editor.state.messagePresentation?.status).toEqual({ key: 'sketchDetachConfirmationUnavailable' })

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    detachSketchSymbols(editor, 'instance', [ids.button])
    expect(editor.state.message).toBe('无法显示分离确认，请重新选择组件来源。')
    expect(editor.state.messagePresentation?.status).toEqual({ key: 'sketchDetachConfirmationUnavailable' })
  })

  test('8051-4: deleteSketchSelection and deleteSketchPages guard busy, interactionActive, and protected pages', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, ids } = componentFixture()
    const { libPageId } = addProtectedLibraryPage(doc)
    const normalRect = node('rectangle', 400, 0, 40, 40)
    doc.nodes[normalRect.id] = normalRect
    doc.pages[0].children.push(normalRect.id)
    const libRect = node('rectangle', 0, 0, 40, 40)
    doc.nodes[libRect.id] = libRect
    doc.pages.find(p => p.id === libPageId)?.children.push(libRect.id)

    const editor = trackEditor(doc)
    let shownPrompt: SketchDetachPrompt | undefined
    const unbind = bindSketchDetachPrompt(editor, p => { shownPrompt = p })
    try {
      const removeSpy = vi.fn()

      // Protected external library page rejected alone and in mixed batches.
      deleteSketchPages(editor, [libPageId], removeSpy)
      deleteSketchPages(editor, [doc.pages[0].id, libPageId], removeSpy)
      expect(removeSpy).not.toHaveBeenCalled()
      expect(shownPrompt).toBeUndefined()

      // Active drag transaction blocks both deleteSketchPages and deleteSketchSelection.
      editor.begin('drag')
      deleteSketchPages(editor, [doc.pages[0].id], removeSpy)
      expect(removeSpy).not.toHaveBeenCalled()

      editor.select([normalRect.id])
      deleteSketchSelection(editor)
      expect(editor.state.doc.nodes[normalRect.id]).toBeDefined()
      editor.cancel()

      // Busy state blocks both deleteSketchPages and deleteSketchSelection.
      editor.set({ busy: true })
      deleteSketchPages(editor, [doc.pages[0].id], removeSpy)
      expect(removeSpy).not.toHaveBeenCalled()
      editor.select([normalRect.id])
      deleteSketchSelection(editor)
      expect(editor.state.doc.nodes[normalRect.id]).toBeDefined()
      editor.set({ busy: false })

      // Confirmation callback also refuses to execute if an interaction starts before confirm.
      editor.select([ids.button])
      deleteSketchSelection(editor)
      expect(shownPrompt).toBeDefined()
      editor.begin('drag')
      shownPrompt?.remove()
      expect(editor.state.doc.nodes[ids.button]).toBeDefined()
      editor.cancel()

      // Positive control: once idle on a non-protected page, deletion proceeds.
      editor.select([normalRect.id])
      deleteSketchSelection(editor)
      expect(editor.state.doc.nodes[normalRect.id]).toBeUndefined()
    } finally {
      unbind()
    }
  })
})

// ============================================================================
// #8052 — sketch-pixel-alignment.ts
// ============================================================================
describe('#8052 Sketch pixel alignment and rounding', () => {
  test('8052-1: fitSelectionToPixelBounds snaps vector vertices to exact integers idempotently while keeping rect fit intact', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('FitVector8052')
    const subRect = node('rectangle', 10.3, 20.7, 100.4, 50.6)
    const vec = node('vector', 10.2, 10.2, 120.4, 68.4)
    vec.network = closedPolyNetwork([
      [0, 0],
      [33.3, 0],
      [120.4, 68.4],
      [0, 68.4],
    ])
    const rotatedVec = node('vector', 200.4, 30.6, 60.4, 40.6)
    const angle = Math.PI / 6
    rotatedVec.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 200.4, 30.6]
    rotatedVec.network = closedPolyNetwork([
      [0, 0],
      [25.3, 0],
      [60.4, 40.6],
      [0, 40.6],
    ])
    doc.nodes = { [subRect.id]: subRect, [vec.id]: vec, [rotatedVec.id]: rotatedVec }
    doc.pages[0].children = [subRect.id, vec.id, rotatedVec.id]
    const editor = trackEditor(validateDocument(doc))

    // Negative control: subpixel rectangle fits [10.3..110.7] -> x=10, width=101.
    editor.select([subRect.id])
    fitSelectionToPixelBounds(editor)
    expect(editor.state.message).toBe('Fit Selection to Pixel Bounds')
    expect(editor.state.doc.nodes[subRect.id].transform[4]).toBe(10)
    expect(editor.state.doc.nodes[subRect.id].width).toBe(101)

    // Axis-aligned vector fits pixel bounds AND snaps every interior vertex to an exact integer.
    editor.select([vec.id])
    fitSelectionToPixelBounds(editor)
    const fitted = editor.state.doc.nodes[vec.id]
    expect(fitted.transform[4]).toBe(10)
    expect(fitted.transform[5]).toBe(10)
    expect(fitted.width).toBe(121)
    expect(fitted.height).toBe(69)
    const verts = fitted.network?.vertices ?? []
    expect(verts.length).toBe(4)
    for (const v of verts) {
      expect(Number.isInteger(v.x)).toBe(true)
      expect(Number.isInteger(v.y)).toBe(true)
    }
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    // Idempotent on second call.
    const versionAfterFit = editor.state.version
    fitSelectionToPixelBounds(editor)
    expect(editor.state.version).toBe(versionAfterFit)

    // Rotated vector keeps orthogonal basis (no shear), integer local vertices, and converges idempotently.
    editor.select([rotatedVec.id])
    fitSelectionToPixelBounds(editor)
    const rotAfter = editor.state.doc.nodes[rotatedVec.id]
    const [a, b, c, d] = rotAfter.transform
    expect(Math.abs(a * c + b * d)).toBeLessThan(1e-6)
    expect(rotAfter.network?.vertices.every(v => Number.isInteger(v.x) && Number.isInteger(v.y))).toBe(true)
    const rotVer = editor.state.version
    fitSelectionToPixelBounds(editor)
    expect(editor.state.version).toBe(rotVer)
  })

  test('8052-2: roundSelectionToPixels and fitSelectionToPixelBounds update widthRatio/heightRatio for relative-sized vectors', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('RelativeVector8052')
    doc.schemaVersion = 40
    const parent = node('frame', 0, 0, 200, 100)
    const relVec = node('vector', 10.4, 20.6, 100.4, 50.4)
    relVec.sizing = {
      ...defaultSizing(),
      width: 'relative',
      widthRatio: 100.4 / 200,
      height: 'relative',
      heightRatio: 50.4 / 100,
    }
    relVec.network = closedPolyNetwork([
      [0, 0],
      [33.3, 0],
      [100.4, 50.4],
      [0, 50.4],
    ])
    parent.children = [relVec.id]
    doc.nodes = { [parent.id]: parent, [relVec.id]: relVec }
    doc.pages[0].children = [parent.id]

    const editor = trackEditor(validateDocument(doc))
    editor.select([relVec.id])
    roundSelectionToPixels(editor)
    expect(editor.state.message).toBe('Round to Pixel')

    const rounded = editor.state.doc.nodes[relVec.id]
    expect(rounded.sizing?.width).toBe('relative')
    expect(rounded.sizing?.height).toBe('relative')
    expect(rounded.sizing?.widthRatio).toBeCloseTo(100 / 200, 6)
    expect(rounded.sizing?.heightRatio).toBeCloseTo(50 / 100, 6)
    expect(rounded.width).toBe(100)
    expect(rounded.height).toBe(50)
    expect(rounded.network?.vertices.every(v => Number.isInteger(v.x) && Number.isInteger(v.y))).toBe(true)

    // Rust kernelLayout preserves the rounded integer size and integer vertices.
    const laidOut = kernelLayout(editor.authoredDocument).nodes[relVec.id]
    expect(laidOut.width).toBe(100)
    expect(laidOut.height).toBe(50)
    expect(laidOut.network?.vertices.every(v => Number.isInteger(v.x) && Number.isInteger(v.y))).toBe(true)

    // Undo and verify fitSelectionToPixelBounds also updates relative ratios cleanly.
    editor.undo()
    fitSelectionToPixelBounds(editor)
    const fitted = editor.state.doc.nodes[relVec.id]
    expect(fitted.sizing?.width).toBe('relative')
    expect(fitted.sizing?.height).toBe('relative')
    expect(fitted.width).toBe(101)
    expect(fitted.height).toBe(51)
    expect(fitted.sizing?.widthRatio).toBeCloseTo(101 / 200, 6)
    expect(fitted.sizing?.heightRatio).toBeCloseTo(51 / 100, 6)
    expect(fitted.network?.vertices.every(v => Number.isInteger(v.x) && Number.isInteger(v.y))).toBe(true)
  })

  test('8052-3: snappedVectorGeometry strips stale cornerSource if corner rebuild throws on fallback', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('CornerFallback8052')
    doc.schemaVersion = 40
    // Two vertices (0.1, 0) and (0.4, 0) collapse onto the same integer pixel (0, 0)
    // when snapped, making editVectorCornerRadii throw and enter the fallback branch.
    const degenerateCornerSource: VectorCornerSource = {
      network: closedPolyNetwork([
        [0.1, 0.2],
        [0.4, 0.2],
        [40.4, 0.2],
        [40.4, 30.6],
        [0.1, 30.6],
      ]),
      radii: [4, 4, 4, 4, 4],
      smoothing: 0,
      scale: [1, 1],
    }
    const validCornerSource: VectorCornerSource = {
      network: closedPolyNetwork([
        [0.3, 0.3],
        [40.7, 0.3],
        [40.7, 30.7],
        [0.3, 30.7],
      ]),
      radii: [6, 6, 6, 6],
      smoothing: 0,
      scale: [1, 1],
    }
    const validGeom = editVectorCornerRadii(
      { fillRule: 'nonzero', fill: [], cornerSource: validCornerSource },
      validCornerSource.radii,
    )
    const fallbackVec = node('vector', 10.4, 20.6, 40.4, 30.4)
    fallbackVec.vectorGeometry = {
      ...validGeom,
      cornerSource: degenerateCornerSource,
    }
    doc.nodes[fallbackVec.id] = fallbackVec
    doc.pages[0].children = [fallbackVec.id]

    const editor = trackEditor(doc)
    editor.select([fallbackVec.id])
    roundSelectionToPixels(editor)
    const after = editor.state.doc.nodes[fallbackVec.id]
    expect(after.vectorGeometry?.cornerSource).toBeUndefined()
    for (const cmd of after.vectorGeometry?.fill ?? []) {
      if (cmd === 'close') continue
      const coords = 'move' in cmd ? cmd.move : 'line' in cmd ? cmd.line : 'quad' in cmd ? cmd.quad : cmd.cubic
      expect(coords.every(value => Number.isInteger(value))).toBe(true)
    }
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })
})

// ============================================================================
// #8053 — align-engine.ts
// ============================================================================
describe('#8053 Align engine spacingSnap, finite bounds, and hidden-selection atomicity', () => {
  const box = (x: number, y: number, width: number, height: number): Bounds => ({ x, y, width, height })

  test('8053-1: spacingSnap ignores cross-row unrelated anchors and blocked slots while keeping open same-row slots', () => {
    // Negative control: open same-row slot snaps normally.
    const rowLeft = box(0, 0, 100, 40)
    const rowRight = box(300, 0, 100, 40)
    const rowMoving = box(178, 0, 40, 40)
    expect(spacingSnap(rowMoving, [rowLeft, rowRight], 8).dx).toBe(2)

    // Repro 1a: tall moving rect spanning y=0..300 must not bracket unrelated rows at y=0..20 and y=280..300.
    const tallMoving = box(178, 0, 40, 300)
    const unrelatedLeft = box(0, 0, 100, 20)
    const unrelatedRight = box(300, 280, 100, 20)
    const crossRowSnap = spacingSnap(tallMoving, [unrelatedLeft, unrelatedRight], 8)
    expect(crossRowSnap.dx).toBe(0)
    expect(crossRowSnap.guides[0]).toBeNull()

    // Repro 1b: obstructing sibling in the middle of the slot prevents overlapping snap.
    const rowBlocker = box(150, 0, 50, 40)
    const blockedSnap = spacingSnap(rowMoving, [rowLeft, rowBlocker, rowRight], 8)
    expect(blockedSnap.dx).toBe(0)
    expect(blockedSnap.guides[0]).toBeNull()

    // Adjacent non-overlapping row card within threshold cross-gap does not falsely block Row 1 centering.
    const row2Card = box(150, 44, 100, 40)
    const twoRowSnap = spacingSnap(rowMoving, [rowLeft, rowRight, row2Card], 8)
    expect(twoRowSnap.dx).toBe(2)
  })

  test('8053-2: packOffsets, distributeEdgeOffsets, tidyOffsets, alignOffsets, distributeOffsets, and spacingSnap fail closed on non-finite/negative bounds', () => {
    const valid = box(0, 0, 20, 20)
    const valid2 = box(50, 0, 20, 20)
    const nanBox = box(Number.NaN, 0, 20, 20)
    const infBox = box(0, 0, 20, Number.POSITIVE_INFINITY)
    const negBox = box(0, 0, -10, 20)

    for (const bad of [nanBox, infBox, negBox]) {
      expect(packOffsets([valid, bad], 'x')).toBeNull()
      expect(distributeEdgeOffsets([valid, valid2, bad], 'distribute-left')).toBeNull()
      expect(tidyOffsets([valid, bad])).toBeNull()
      expect(alignOffsets([valid, bad], 'align-left')).toBeNull()
      expect(distributeOffsets([valid, valid2, bad], 'x')).toBeNull()
    }

    // spacingSnap filters Infinity/NaN siblings and rejects non-finite moving bounds.
    const infSiblingSnap = spacingSnap(
      box(178, 0, 40, 40),
      [box(0, 0, 100, Number.POSITIVE_INFINITY), box(300, 0, 100, 40)],
      8,
    )
    expect(infSiblingSnap.guides[0]).toBeNull()
    expect(infSiblingSnap.guides[1]).toBeNull()
    expect(spacingSnap(nanBox, [valid, valid2], 8)).toEqual({ dx: 0, dy: 0, guides: [null, null] })
  })

  test('8053-3: arrangePatches atomically rejects mixed selections containing unlocked hidden layers across all commands', () => {
    const doc = blank('HiddenArrange8053')
    const pageId = doc.pages[0].id
    const a = node('rectangle', 0, 0, 40, 40)
    const b = node('rectangle', 100, 0, 40, 40)
    const c = node('rectangle', 250, 0, 40, 40)
    const hidden = node('rectangle', 350, 0, 40, 40)
    hidden.visible = false
    const hiddenParent = node('group', 0, 100, 200, 80)
    hiddenParent.visible = false
    const hiddenChild = node('rectangle', 10, 10, 40, 40)
    hiddenParent.children = [hiddenChild.id]

    doc.nodes = {
      [a.id]: a,
      [b.id]: b,
      [c.id]: c,
      [hidden.id]: hidden,
      [hiddenParent.id]: hiddenParent,
      [hiddenChild.id]: hiddenChild,
    }
    doc.pages[0].children = [a.id, b.id, c.id, hidden.id, hiddenParent.id]

    const commands: ArrangeCommand[] = [
      'align-left',
      'align-top',
      'distribute-horizontal',
      'distribute-left',
      'pack-horizontal',
      'pack-vertical',
      'tidy',
    ]
    for (const cmd of commands) {
      expect(arrangePatches(doc, pageId, [a.id, b.id, hidden.id], cmd), `directHidden:${cmd}`).toBeNull()
      expect(arrangePatches(doc, pageId, [a.id, b.id, c.id, hiddenChild.id], cmd), `ancestorHidden:${cmd}`).toBeNull()
    }
    // Positive control: visible siblings pack normally.
    expect(arrangePatches(doc, pageId, [a.id, b.id], 'pack-horizontal')?.[b.id].transform[4]).toBe(40)
  })
})

// ============================================================================
// #8054 — figma-text-shortcuts.ts
// ============================================================================
describe('#8054 Figma text shortcuts, guards, i18n, list exit, and reversed ranges', () => {
  test('8054-1: all 5 commit entry points block hidden layers, hidden-group descendants, and protected library pages', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('TextGuards8054')
    doc.schemaVersion = 38
    const { libPageId } = addProtectedLibraryPage(doc)

    const hiddenGroup = node('group', 0, 0, 200, 100)
    hiddenGroup.visible = false
    const hidText = node('text', 10, 10, 140, 30)
    hidText.text = 'Hidden item'
    hidText.fontSize = 16
    hidText.textStyle = { ...defaultTextStyle(), list: 'bullet' }
    hiddenGroup.children = [hidText.id]

    const libText = node('text', 10, 10, 140, 30)
    libText.text = 'Library item'
    libText.fontSize = 16
    libText.textStyle = { ...defaultTextStyle(), list: 'bullet' }

    const visText = node('text', 0, 140, 140, 30)
    visText.text = 'Visible'
    visText.fontSize = 16
    visText.textStyle = defaultTextStyle()

    doc.nodes = { [hiddenGroup.id]: hiddenGroup, [hidText.id]: hidText, [libText.id]: libText, [visText.id]: visText }
    doc.pages[0].children = [hiddenGroup.id, visText.id]
    doc.pages.find(p => p.id === libPageId)?.children.push(libText.id)

    const editor = trackEditor(validateDocument(doc))

    // Hidden parent group descendant rejected by all 5 entry points.
    editor.select([hidText.id])
    expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(false)
    expect(commitFigmaTextCommand(editor, hidText.id, 'increase-font-size', [0, 6])).toBe(false)
    expect(commitListIndent(editor, hidText.id, [0, 6], 1)).toBe(false)
    expect(commitTextIndentation(editor, hidText.id, [0, 6], 1)).toBe(false)
    expect(applySelectionTextIndentation(editor, 1)).toBe(false)
    expect(editor.state.doc.nodes[hidText.id].fontSize).toBe(16)

    // Protected library page node rejected even when called directly while on page 0 or on libPageId.
    expect(commitFigmaTextCommand(editor, libText.id, 'increase-font-size', [0, 7])).toBe(false)
    expect(commitListIndent(editor, libText.id, [0, 7], 1)).toBe(false)
    expect(commitTextIndentation(editor, libText.id, [0, 7], 1)).toBe(false)
    editor.switchPage(libPageId)
    editor.select([libText.id])
    expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(false)
    expect(applySelectionTextIndentation(editor, 1)).toBe(false)
    expect(editor.state.doc.nodes[libText.id].fontSize).toBe(16)

    // Mixed selection containing a hidden text node rejects atomically.
    editor.switchPage(doc.pages[0].id)
    editor.select([visText.id, hidText.id])
    expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(false)
    expect(applySelectionTextIndentation(editor, 1)).toBe(false)
    expect(editor.state.doc.nodes[visText.id].fontSize).toBe(16)
  })

  test('8054-2: all 14 text command and indentation undo labels localize cleanly in en without Han leakage', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('TextLabels8054')
    const txt = node('text', 0, 0, 200, 40)
    txt.text = 'Typography'
    txt.fontSize = 16
    txt.textStyle = { ...defaultTextStyle(), weight: 400 }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const editor = trackEditor(validateDocument(doc))
    editor.select([txt.id])

    for (const command of figmaTextCommands) {
      if (command === 'text-list-none') {
        expect(applyFigmaTextShortcut(editor, 'text-bullet-list')).toBe(true)
      }
      expect(applyFigmaTextShortcut(editor, command), command).toBe(true)
      expect(editor.state.message, command).not.toMatch(/[\u4e00-\u9fff]/)
      expect(editor.undoLabel, command).not.toMatch(/[\u4e00-\u9fff]/)
    }

    expect(commitTextIndentation(editor, txt.id, 'all', 1)).toBe(true)
    expect(editor.state.message).toBe('Increase Indentation')
    expect(commitTextIndentation(editor, txt.id, 'all', -1)).toBe(true)
    expect(editor.state.message).toBe('Decrease Indentation')

    expect(applyFigmaTextShortcut(editor, 'text-bullet-list')).toBe(true)
    expect(commitListIndent(editor, txt.id, [0, 10], 1)).toBe(true)
    expect(editor.state.message).toBe('Adjust List Indentation')

    // zh-CN keeps original Chinese history labels.
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(true)
    expect(editor.state.message).toBe('调整字号')
  })

  test('8054-3: list indentation preserves textStyle.paragraphIndent variable binding while plain paragraph indent unbinds it', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('ListIndentBinding8054')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.spacing = { name: 'Spacing', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.spacing = 'Default'
    sys.variables.varIndent = { name: 'ParaIndent', collection: 'spacing', kind: 'number', values: { Default: 12 } }

    const listText = node('text', 0, 0, 200, 40)
    listText.text = 'Bullet item'
    listText.fontSize = 16
    listText.textStyle = { ...defaultTextStyle(), list: 'bullet', paragraphIndent: 12 }
    listText.bindings = { 'textStyle.paragraphIndent': 'varIndent' }

    const plainText = node('text', 0, 60, 200, 40)
    plainText.text = 'Plain paragraph'
    plainText.fontSize = 16
    plainText.textStyle = { ...defaultTextStyle(), paragraphIndent: 12 }
    plainText.bindings = { 'textStyle.paragraphIndent': 'varIndent' }

    doc.nodes = { [listText.id]: listText, [plainText.id]: plainText }
    doc.pages[0].children = [listText.id, plainText.id]
    const editor = trackEditor(validateDocument(doc))

    // List indent via commitTextIndentation & applySelectionTextIndentation must keep paragraphIndent binding.
    expect(commitTextIndentation(editor, listText.id, [0, 4], 1)).toBe(true)
    expect(editor.state.doc.nodes[listText.id].textStyle?.listLevel).toBe(1)
    expect(editor.state.doc.nodes[listText.id].bindings?.['textStyle.paragraphIndent']).toBe('varIndent')

    editor.select([listText.id])
    expect(applySelectionTextIndentation(editor, 1)).toBe(true)
    expect(editor.state.doc.nodes[listText.id].textStyle?.listLevel).toBe(2)
    expect(editor.state.doc.nodes[listText.id].bindings?.['textStyle.paragraphIndent']).toBe('varIndent')

    // Plain paragraph indent modifies paragraphIndent, so it DOES unbind the variable.
    expect(commitTextIndentation(editor, plainText.id, 'all', 1)).toBe(true)
    expect(editor.state.doc.nodes[plainText.id].textStyle?.paragraphIndent).toBe(28)
    expect(editor.state.doc.nodes[plainText.id].bindings?.['textStyle.paragraphIndent']).toBeUndefined()
  })

  test('8054-4: exitListOnEmptyParagraph exits run-level list on middle and trailing empty paragraphs cleanly', () => {
    const doc = blank('RunLevelListExit8054')
    doc.schemaVersion = 38
    const runList = node('text', 0, 0, 240, 120)
    runList.text = 'Item 1\n\nItem 2'
    runList.fontSize = 16
    runList.textStyle = defaultTextStyle()
    runList.textRuns = [
      {
        start: 0,
        end: runList.text.length,
        paragraph: {
          align: 'start',
          minimumLineHeight: 0,
          maximumLineHeight: 0,
          spacing: 0,
          indent: 0,
          list: 'bullet',
          listLevel: 1,
        },
      },
    ]
    doc.nodes[runList.id] = runList
    doc.pages[0].children = [runList.id]
    validateDocument(doc)

    // Middle empty line at offset 7 exits list while neighboring items stay bullets.
    expect(listKindAt(runList, 7)).toBe('bullet')
    expect(exitListOnEmptyParagraph(runList, 7)).toBe(true)
    expect(listKindAt(runList, 7)).toBeUndefined()
    expect(levelAt(runList, 7)).toBe(0)
    expect(listKindAt(runList, 0)).toBe('bullet')
    expect(levelAt(runList, 0)).toBe(1)
    expect(listKindAt(runList, 8)).toBe('bullet')
    expect(levelAt(runList, 8)).toBe(1)
    // Idempotent: second call returns false since line is no longer a list item.
    expect(exitListOnEmptyParagraph(runList, 7)).toBe(false)
    expect(() => validateDocument(doc)).not.toThrow()
    expect(() => kernelTextLayout(runList)).not.toThrow()

    // Trailing empty line at EOF with run-level list also exits cleanly.
    const trailingDoc = blank('RunLevelTrailingExit8054')
    trailingDoc.schemaVersion = 38
    const trailing = node('text', 0, 0, 240, 80)
    trailing.text = 'Item 1\n'
    trailing.fontSize = 16
    trailing.textStyle = defaultTextStyle()
    trailing.textRuns = [
      {
        start: 0,
        end: trailing.text.length,
        paragraph: {
          align: 'start',
          minimumLineHeight: 0,
          maximumLineHeight: 0,
          spacing: 0,
          indent: 0,
          list: 'ordered',
          listLevel: 2,
        },
      },
    ]
    trailingDoc.nodes[trailing.id] = trailing
    trailingDoc.pages[0].children = [trailing.id]
    expect(exitListOnEmptyParagraph(trailing, trailing.text.length)).toBe(true)
    expect(listKindAt(trailing, trailing.text.length)).toBeUndefined()
    expect(listKindAt(trailing, 0)).toBe('ordered')
    expect(() => validateDocument(trailingDoc)).not.toThrow()
    expect(() => kernelTextLayout(trailing)).not.toThrow()
  })

  test('8054-5: reversed ranges [8, 2] normalize cleanly and adjustLine preserves automatic (0) paragraph line-height bounds', () => {
    const t = node('text', 0, 0, 200, 40)
    t.text = 'Hello World'
    t.fontSize = 16
    t.textStyle = defaultTextStyle()

    // Reversed range toggles underline and increases font size identically to forward range [2, 8].
    expect(adjustTextNode(t, 'toggle-text-underline', [8, 2])).toBe(true)
    expect(t.textRuns?.some(r => r.start === 2 && r.end === 8 && r.underline === true)).toBe(true)
    expect(adjustTextNode(t, 'increase-font-size', [8, 2])).toBe(true)
    expect(t.textRuns?.some(r => r.start === 2 && r.end === 8 && r.fontSize === 17)).toBe(true)

    // Reversed range also works on list indent and text indentation.
    t.text = 'Alpha\nBeta'
    t.textRuns = undefined
    t.textStyle = { ...defaultTextStyle(), list: 'bullet' }
    expect(adjustListIndent(t, [10, 6], 1)).toBe(true)
    expect(levelAt(t, 6)).toBe(1)

    const indentTarget: DesignNode = node('text', 0, 0, 200, 40)
    indentTarget.text = 'Alpha\nBeta'
    indentTarget.fontSize = 16
    indentTarget.textStyle = defaultTextStyle()
    expect(adjustTextIndentation(indentTarget, [10, 6], 1)).toBe(true)
    expect(indentTarget.textRuns?.some(r => r.start === 6 && r.end === 10 && r.paragraph?.indent === 16)).toBe(true)

    // adjustLine must keep automatic (0) minimumLineHeight / maximumLineHeight instead of locking them,
    // while updating non-zero fixed bounds.
    const autoBounds = node('text', 0, 0, 200, 60)
    autoBounds.text = 'Line 1\nLine 2'
    autoBounds.fontSize = 16
    autoBounds.textStyle = { ...defaultTextStyle(), lineHeight: 1.5, lineHeightAuto: false }
    autoBounds.textRuns = [
      {
        start: 0,
        end: 6,
        lineHeight: 1.5,
        paragraph: { align: 'start', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 0, indent: 0 },
      },
      {
        start: 7,
        end: 13,
        lineHeight: 1.5,
        paragraph: { align: 'start', minimumLineHeight: 24, maximumLineHeight: 24, spacing: 0, indent: 0 },
      },
    ]
    expect(adjustTextNode(autoBounds, 'increase-line-height', 'all')).toBe(true)
    expect(autoBounds.textRuns[0].paragraph?.minimumLineHeight).toBe(0)
    expect(autoBounds.textRuns[0].paragraph?.maximumLineHeight).toBe(0)
    expect(autoBounds.textRuns[1].paragraph?.minimumLineHeight).toBeCloseTo(25, 4)
    expect(autoBounds.textRuns[1].paragraph?.maximumLineHeight).toBeCloseTo(25, 4)
  })
})

// ============================================================================
// #8060 — freehand.ts
// ============================================================================
describe('#8060 Freehand cap/join, default locale, validation, color normalization, and zero-pressure dabs', () => {
  const pathSamples = [
    { x: 0, y: 0, pressure: 0.5 },
    { x: 60, y: 20, pressure: 0.5 },
    { x: 120, y: 0, pressure: 0.5 },
  ]

  test('8060-1: brush and marker paths preserve explicit settings.cap and settings.join while keeping round defaults', () => {
    const brushCustom = freehandNode(
      uid(),
      pathSamples,
      { ...defaultBrush(), cap: 'square', join: 'bevel' },
      1,
      'brush',
      'figma',
      'en',
    )
    expect(brushCustom.strokes[0].cap).toBe('square')
    expect(brushCustom.strokes[0].join).toBe('bevel')

    const markerCustom = freehandNode(
      uid(),
      pathSamples,
      { ...defaultMarker(), cap: 'butt', join: 'miter' },
      1,
      'marker',
      'figma',
      'en',
    )
    expect(markerCustom.strokes[0].cap).toBe('butt')
    expect(markerCustom.strokes[0].join).toBe('miter')

    // Defaults remain round/round when omitted; washi-tape keeps square/bevel.
    const brushDefault = freehandNode(uid(), pathSamples, defaultBrush(), 1, 'brush', 'figma', 'en')
    expect(brushDefault.strokes[0].cap).toBe('round')
    expect(brushDefault.strokes[0].join).toBe('round')
    const tape = freehandNode(uid(), pathSamples, { ...defaultTape(), cap: 'butt', join: 'round' }, 1, 'washi-tape', 'figma', 'en')
    expect(tape.strokes[0].cap).toBe('square')
    expect(tape.strokes[0].join).toBe('bevel')
  })

  test('8060-2 & 8060-3: freehandNode defaults locale from interfacePreference and validates settings.join fail-closed', () => {
    interfacePreference.set({ locale: 'en' })
    const enPencil = freehandNode(uid(), pathSamples, defaultPencil(), 1, 'pencil', 'figma')
    expect(enPencil.name).toBe('Pencil path')
    expect(() =>
      freehandNode(uid(), pathSamples, { ...defaultPencil(), color: 'not-a-color' }, 1, 'pencil', 'figma'),
    ).toThrow('Invalid brush settings')
    expect(() =>
      freehandNode(
        uid(),
        pathSamples,
        { ...defaultBrush(), join: 'invalid-join' as PencilSettings['join'] },
        1,
        'brush',
        'figma',
      ),
    ).toThrow('Invalid brush settings')

    interfacePreference.set({ locale: 'zh-CN' })
    const zhPencil = freehandNode(uid(), pathSamples, defaultPencil(), 1, 'pencil', 'figma')
    expect(zhPencil.name).toBe('铅笔路径')
    expect(() =>
      freehandNode(
        uid(),
        pathSamples,
        { ...defaultBrush(), join: 'invalid-join' as PencilSettings['join'] },
        1,
        'brush',
        'figma',
      ),
    ).toThrow('无效的画笔设置')
  })

  test('8060-4: opaque 8-digit/4-digit hex folds to #rrggbb, and zero-pressure or square-cap single-point dabs stay visible and shaped', () => {
    expect(normalizeFreehandColor('#ff0000ff')).toBe('#ff0000')
    expect(normalizeFreehandColor('#f00f')).toBe('#ff0000')
    expect(normalizeFreehandColor('rgba(255, 0, 0, 1)')).toBe('#ff0000')
    expect(normalizeFreehandColor('#ff000080')).toBe('color(srgb 1 0 0 / 0.50196078)')

    const zeroDot = freehandNode(
      uid(),
      [{ x: 40, y: 40, pressure: 0 }],
      { ...defaultBrush(), pressure: true, width: 12, opacity: 1 },
      1,
      'brush',
      'figma',
      'en',
    )
    expect(zeroDot.opacity).toBeGreaterThan(0)
    expect(zeroDot.width).toBeGreaterThanOrEqual(0.5)

    const squareDot = freehandNode(
      uid(),
      [{ x: 40, y: 40, pressure: 0 }],
      { ...defaultBrush(), pressure: true, width: 12, cap: 'square' },
      1,
      'brush',
      'figma',
      'en',
    )
    expect(squareDot.kind).toBe('rectangle')
    expect(squareDot.opacity).toBeGreaterThan(0)

    const doc = blank('FreehandDots8060')
    doc.nodes = { [zeroDot.id]: zeroDot, [squareDot.id]: squareDot }
    doc.pages[0].children = [zeroDot.id, squareDot.id]
    expect(() => validateDocument(doc)).not.toThrow()
  })
})

// ============================================================================
// #8061 — sketch-text-style.ts
// ============================================================================
describe('#8061 Sketch text and shared style isolation, i18n, hidden guards, validation, and style ref matching', () => {
  test('8061-1: editSketchSharedStyle enforces uiMode === sketch isolation', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('FigmaIsolation8061')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const txt = node('text', 0, 0, 160, 32)
    txt.name = 'Heading'
    txt.text = 'Hello'
    txt.textStyle = defaultTextStyle()
    const box = node('rectangle', 0, 60, 80, 40)
    box.name = 'Card'
    doc.nodes = { [txt.id]: txt, [box.id]: box }
    doc.pages[0].children = [txt.id, box.id]

    const editor = trackEditor(validateDocument(doc))
    editor.select([txt.id])
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)
    expect(editor.state.doc.nodes[txt.id].styleRefs?.textStyle).toBeUndefined()

    editor.select([box.id])
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)
    expect(editor.state.doc.nodes[box.id].styleRefs?.fills).toBeUndefined()
    expect(Object.keys(editor.state.doc.designSystem?.styles ?? {})).toHaveLength(0)

    // Switching to Sketch mode enables the commands cleanly.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    editor.select([txt.id])
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(true)
    expect(editor.state.doc.nodes[txt.id].styleRefs?.textStyle).toBeTruthy()
  })

  test('8061-2: all 7 undo history labels localize in en and preserve zh-CN labels', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('StyleUndoLabels8061')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const txt = node('text', 0, 0, 160, 32)
    txt.name = 'Heading'
    txt.text = 'Hello'
    txt.fontSize = 18
    txt.textStyle = defaultTextStyle()
    const rect = node('rectangle', 0, 60, 80, 40)
    rect.name = 'Box'
    rect.fills = [paint('#336699')]
    doc.nodes = { [txt.id]: txt, [rect.id]: rect }
    doc.pages[0].children = [txt.id, rect.id]

    const editor = trackEditor(validateDocument(doc))

    editor.select([txt.id])
    const textStyleId = createSketchTextStyle(editor, 'Heading / H1')
    expect(textStyleId).toBeTruthy()
    expect(editor.state.message).toBe('Save Text Style')

    editor.update([txt.id], n => { n.fontSize = 24 })
    expect(resetSketchTextStyle(editor)).toBe(true)
    expect(editor.state.message).toBe('Reset Text Style')

    editor.update([txt.id], n => { n.fontSize = 26 })
    expect(updateSketchTextStyle(editor)).toBe(true)
    expect(editor.state.message).toBe('Update Text Style')

    expect(renameSketchSharedStyle(editor, textStyleId ?? '', 'Heading / Display')).toBe(true)
    expect(editor.state.message).toBe('Rename Shared Style')

    expect(detachSketchTextStyle(editor)).toBe(true)
    expect(editor.state.message).toBe('Detach Text Style')

    editor.select([rect.id])
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(true)
    expect(editor.state.message).toBe('Save Shared Style')

    expect(editSketchSharedStyle(editor, 'sketch-style-detach')).toBe(true)
    expect(editor.state.message).toBe('Detach Layer Style')

    // zh-CN keeps Chinese history labels.
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    editor.select([txt.id])
    const zhStyleId = createSketchTextStyle(editor, '正文')
    expect(zhStyleId).toBeTruthy()
    expect(editor.state.message).toBe('保存字符样式')
  })

  test('8061-3: mutableSingleSelection blocks hidden-group layers and createSketchTextStyle rejects control chars and overlong names', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('StyleGuards8061')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const hiddenGroup = node('group', 0, 0, 200, 100)
    hiddenGroup.visible = false
    const hidText = node('text', 10, 10, 120, 30)
    hidText.text = 'Hidden'
    hidText.textStyle = defaultTextStyle()
    hiddenGroup.children = [hidText.id]

    const visText = node('text', 0, 140, 120, 30)
    visText.text = 'Visible'
    visText.textStyle = defaultTextStyle()

    doc.nodes = { [hiddenGroup.id]: hiddenGroup, [hidText.id]: hidText, [visText.id]: visText }
    doc.pages[0].children = [hiddenGroup.id, visText.id]

    const editor = trackEditor(validateDocument(doc))
    editor.select([hidText.id])
    expect(sketchSharedStyleMenuState(editor).kind).toBe('none')
    expect(createSketchTextStyle(editor, 'HiddenStyle')).toBeNull()
    expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(false)

    editor.select([visText.id])
    expect(createSketchTextStyle(editor, 'Bad\u0007ControlName')).toBeNull()
    expect(createSketchTextStyle(editor, 'A'.repeat(513))).toBeNull()
    expect(createSketchTextStyle(editor, 'Valid Name')).toBeTruthy()
  })

  test('8061-4: selectLayersUsingSharedStyle skips hidden layers and matches fills, strokes, and effects layer style refs', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('SelectStyleLayers8061')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.styles.txtStyle = { name: 'Heading', kind: 'text', value: { fontSize: 18, color: '#111111' } }
    sys.styles.strokeStyle = { name: 'Border', kind: 'paint', value: [], strokes: [stroke('#ff0000', 2)], effects: [] }
    sys.styles.effectStyle = { name: 'Glow', kind: 'effect', value: [] }

    const hiddenGroup = node('group', 0, 0, 200, 100)
    hiddenGroup.visible = false
    const hidText = node('text', 0, 0, 120, 30)
    hidText.text = 'Hidden Heading'
    hidText.textStyle = defaultTextStyle()
    hidText.styleRefs = { textStyle: 'txtStyle' }
    hiddenGroup.children = [hidText.id]

    const visText = node('text', 0, 120, 120, 30)
    visText.text = 'Visible Heading'
    visText.textStyle = defaultTextStyle()
    visText.styleRefs = { textStyle: 'txtStyle' }

    const strokeBox = node('rectangle', 200, 0, 80, 40)
    strokeBox.strokes = [stroke('#ff0000', 2)]
    strokeBox.styleRefs = { strokes: 'strokeStyle' }

    const hiddenStrokeBox = node('rectangle', 200, 60, 80, 40)
    hiddenStrokeBox.visible = false
    hiddenStrokeBox.styleRefs = { strokes: 'strokeStyle' }

    const effectBox = node('rectangle', 320, 0, 80, 40)
    effectBox.styleRefs = { effects: 'effectStyle' }

    doc.nodes = {
      [hiddenGroup.id]: hiddenGroup,
      [hidText.id]: hidText,
      [visText.id]: visText,
      [strokeBox.id]: strokeBox,
      [hiddenStrokeBox.id]: hiddenStrokeBox,
      [effectBox.id]: effectBox,
    }
    doc.pages[0].children = [hiddenGroup.id, visText.id, strokeBox.id, hiddenStrokeBox.id, effectBox.id]

    const editor = trackEditor(validateDocument(doc))

    // Hidden parent group text is excluded; visible text is selected.
    const textMatches = selectLayersUsingSharedStyle(editor, { category: 'text', styleId: 'txtStyle' })
    expect(textMatches).toEqual([visText.id])
    expect(editor.state.selection).toEqual([visText.id])

    // Explicit layer style scan finds styleRefs.strokes and styleRefs.effects while skipping hidden nodes.
    const strokeMatches = selectLayersUsingSharedStyle(editor, { category: 'layer', styleId: 'strokeStyle' })
    expect(strokeMatches).toEqual([strokeBox.id])
    expect(editor.state.selection).toEqual([strokeBox.id])

    const effectMatches = selectLayersUsingSharedStyle(editor, { category: 'layer', styleId: 'effectStyle' })
    expect(effectMatches).toEqual([effectBox.id])
    expect(editor.state.selection).toEqual([effectBox.id])

    // Implicit selection inference from a stroke-only styled layer also works.
    editor.select([strokeBox.id])
    expect(selectLayersUsingSharedStyle(editor)).toEqual([strokeBox.id])
  })
})
