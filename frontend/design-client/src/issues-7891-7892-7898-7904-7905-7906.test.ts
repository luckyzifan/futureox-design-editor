import { afterEach, describe, expect, test, vi } from 'vitest'
import { arrangePatches, spacingSnap, type ArrangeCommand } from './align-engine'
import {
  anchorPlacementBox,
  measureBounds,
  spacingDiagram,
  textMeasurementBounds,
} from './canvas-measurements'
import { clippedEntryBounds, localMeasurementSpace } from './canvas-measurement-space'
import {
  layoutGridSnapTargets,
  pageHasVisibleSketchLayoutFrame,
  placedSmartGuides,
  smartGuidesSnapWorld,
  smartGuideTargets,
} from './canvas-smart-guides'
import { applyVisualTokenEdits } from './design-ai/local-codebase'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { allParents, scene } from './geometry'
import { freezeOwnedDocument } from './immutable-document'
import { interfacePreference } from './interface-preference'
import { KERNEL_ERROR_CODES } from './kernel/error-codes'
import { Graph } from './kernel/graph'
import { createGraphHistoryState, type EditingGraph } from './kernel/graph-history-state'
import { augmentedDocumentJson } from './kernel/op-sync'
import { bindNavigationInput, NavigationInputTrace, recordNavigationInput } from './kernel/navigation-input'
import { NavigationJournal, type NavigationJournalClock } from './kernel/navigation-journal'
import { NavigationRefinementScheduler, type NavigationRefinementGoal } from './kernel/navigation-refinement'
import { kernelLayout } from './kernel/picking'
import { RenderMailbox } from './kernel/render-mailbox'
import {
  blank,
  defaultLayout,
  defaultLayoutGrid,
  defaultSizing,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type Bounds,
  type DesignDocument,
  type Matrix,
} from './model'
import { pathNetwork } from './path-network'
import { registerPendingEdit } from './pending-edits'
import { expandRepeats } from './repeat-transforms'
import { selectResourceLimits } from './resource-budget'
import { initialSketchGrids, writeSketchGrid } from './sketch-canvas-grids'
import { applySketchLayerStyle, captureLayerStyle } from './sketch-layer-style'
import {
  selectedPaintSwap,
  swapSelectionPaints,
  toggleSketchPaintVisibility,
} from './sketch-paint-commands'
import {
  linkedTextPathSourceId,
  linkTextPathToSource,
  reconcilePostLayoutTextPaths,
  remapLinkedTextPathSource,
  resolveLinkedTextPath,
  syncLinkedTextPaths,
} from './text-path-link'

const editors: Editor[] = []
function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(ed => ed.dispose())
  interfacePreference.reset()
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7891 — Linked text-on-path convergence, cross-page cleanup, live
// boolean remap, repeat.pivot rebasing, and read-only library page guard
// ═══════════════════════════════════════════════════════════════════════════
describe('#7891 text-path-link sync, convergence, boolean remap, repeat pivot, and library guard', () => {
  test('reconcilePostLayoutTextPaths runs controlled convergence layout for flow linked path text without sibling overlap or Hug lag', () => {
    const doc = blank('7891-flow-converge')
    doc.schemaVersion = 42
    const pageId = doc.pages[0].id

    const source = node('ellipse', 0, 300, 100, 40)
    const flowFrame = node('frame', 0, 0, 188, 64)
    flowFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [12, 12, 12, 12] }
    flowFrame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }

    const linkedText = node('text', 12, 12, 100, 40)
    linkedText.text = 'Banner Arc'
    linkedText.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    linkedText.textPath = { network: pathNetwork('M0 0L100 0L100 40L0 40Z'), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(linkedText, source.id)

    const badge = node('rectangle', 128, 12, 48, 40)
    badge.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }

    flowFrame.children = [linkedText.id, badge.id]
    doc.nodes = {
      [source.id]: source,
      [flowFrame.id]: flowFrame,
      [linkedText.id]: linkedText,
      [badge.id]: badge,
    }
    doc.pages[0].children = [source.id, flowFrame.id]

    const beforeLaid = kernelLayout(doc, undefined, false, false, pageId)
    expect(beforeLaid.nodes[badge.id].transform[4]).toBeCloseTo(128, 4)
    expect(beforeLaid.nodes[flowFrame.id].width).toBeCloseTo(188, 4)

    // External source widens from 100 -> 260 before post-layout textPath sync.
    const edited = structuredClone(beforeLaid)
    edited.nodes[source.id].width = 260
    const afterFirstLayout = kernelLayout(edited, beforeLaid, false, false, pageId)
    const reconciled = reconcilePostLayoutTextPaths(
      beforeLaid,
      afterFirstLayout,
      next => kernelLayout(next, beforeLaid, false, false, pageId),
    )

    expect(reconciled.nodes[linkedText.id].width).toBeCloseTo(260, 4)
    expect(reconciled.nodes[linkedText.id].transform[4]).toBeCloseTo(12, 4)
    expect(reconciled.nodes[badge.id].transform[4]).toBeCloseTo(288, 4)
    expect(reconciled.nodes[flowFrame.id].width).toBeCloseTo(348, 4)

    // Re-entrancy guard prevents cycles even if runLayout tries to re-enter.
    let calls = 0
    const guarded = reconcilePostLayoutTextPaths(beforeLaid, afterFirstLayout, next => {
      calls++
      return reconcilePostLayoutTextPaths(beforeLaid, next, inner => {
        calls++
        return inner
      })
    })
    expect(calls).toBe(1)
    expect(guarded.nodes[linkedText.id].width).toBeCloseTo(260, 4)
  })

  test('syncLinkedTextPaths clears sketchTextPathSource when source moves to another page while preserving last network', () => {
    const doc = blank('7891-cross-page')
    doc.schemaVersion = 38
    const page2 = { id: uid(), name: 'Page 2', background: '#ffffff', children: [] as string[] }
    doc.pages.push(page2)

    const src = node('rectangle', 20, 20, 120, 40)
    const txt = node('text', 20, 20, 120, 40)
    txt.text = 'Cross page'
    const initialNet = pathNetwork('M0 0L120 0L120 40L0 40Z')
    txt.textPath = { network: initialNet, offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(txt, src.id)

    doc.nodes = { [src.id]: src, [txt.id]: txt }
    doc.pages[0].children = [src.id, txt.id]

    // Negative control: deleting source clears binding and keeps last snapshot.
    const deleted = structuredClone(doc)
    delete deleted.nodes[src.id]
    deleted.pages[0].children = [txt.id]
    syncLinkedTextPaths(doc, deleted)
    expect(linkedTextPathSourceId(deleted.nodes[txt.id])).toBeUndefined()
    expect(deleted.nodes[txt.id].textPath?.network).toEqual(initialNet)

    // Cross-page move: moving source to Page 2 clears binding and keeps last snapshot.
    const moved = structuredClone(doc)
    moved.pages[0].children = [txt.id]
    moved.pages[1].children = [src.id]
    syncLinkedTextPaths(doc, moved)
    expect(linkedTextPathSourceId(moved.nodes[txt.id])).toBeUndefined()
    expect(moved.nodes[txt.id].textPath?.network).toEqual(initialNet)
  })

  test('remapLinkedTextPathSource resolves live boolean sources via Rust instead of falling back to a 4-vertex box', () => {
    const doc = blank('7891-boolean-remap')
    doc.schemaVersion = 38

    const oldSrc = node('rectangle', 10, 10, 100, 40)
    const txt = node('text', 10, 10, 100, 40)
    txt.text = 'Boolean L-Shape'
    txt.textPath = { network: pathNetwork('M0 0L100 0L100 40L0 40Z'), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(txt, oldSrc.id)

    // Live L-shaped union (100x40 + 40x100) with NO pre-materialized vectorGeometry.
    const barH = node('rectangle', 0, 0, 100, 40)
    const barV = node('rectangle', 0, 0, 40, 100)
    const boolUnion = node('vector', 10, 10, 100, 100)
    boolUnion.booleanOperation = 'union'
    boolUnion.children = [barH.id, barV.id]

    doc.nodes = {
      [oldSrc.id]: oldSrc,
      [txt.id]: txt,
      [boolUnion.id]: boolUnion,
      [barH.id]: barH,
      [barV.id]: barV,
    }
    doc.pages[0].children = [oldSrc.id, boolUnion.id, txt.id]

    remapLinkedTextPathSource(doc, oldSrc.id, boolUnion.id)

    expect(linkedTextPathSourceId(doc.nodes[txt.id])).toBe(boolUnion.id)
    const net = doc.nodes[txt.id].textPath?.network
    expect(net).toBeDefined()
    expect(net?.vertices.length).toBeGreaterThan(4)
    expect(
      net?.vertices.some(v => Math.abs(v.x - 40) < 0.5 && Math.abs(v.y - 40) < 0.5),
    ).toBe(true)
  })

  test('syncLinkedTextPaths rebases repeat.pivot on translation and protects read-only external library pages', () => {
    const doc = blank('7891-repeat-and-library')
    doc.schemaVersion = 38
    const libPage = { id: uid(), name: 'External Library', background: '#ffffff', children: [] as string[] }
    doc.pages.push(libPage)
    doc.designSystem = emptySystem()
    doc.designSystem.libraries = {
      extLib: {
        name: 'Shared Kit',
        version: 1,
        digest: 'sha256-test',
        componentIds: [],
        nodeMap: {},
        pageId: libPage.id,
      },
    }

    const src = node('ellipse', 0, 0, 100, 100)
    const repTxt = node('text', 0, 0, 100, 100)
    repTxt.text = 'Orbit'
    const resolved = resolveLinkedTextPath(doc, src, allParents(doc), undefined)
    expect(resolved).toBeDefined()
    repTxt.textPath = { network: resolved!.network, offset: 0, normal: 0, reverse: false }
    repTxt.repeat = {
      count: 3,
      translation: { x: 0, y: 0 },
      pivot: { x: 50, y: 50 },
      rotation: Math.PI / 2,
      scale: { x: 1, y: 1 },
    }
    linkTextPathToSource(repTxt, src.id)

    const libSrc = node('rectangle', 0, 0, 100, 40)
    const libTxt = node('text', 0, 0, 100, 40)
    libTxt.text = 'ReadOnly Library Text'
    libTxt.textPath = { network: pathNetwork('M0 0L100 0L100 40L0 40Z'), offset: 0, normal: 0, reverse: false }
    linkTextPathToSource(libTxt, libSrc.id)

    doc.nodes = {
      [src.id]: src,
      [repTxt.id]: repTxt,
      [libSrc.id]: libSrc,
      [libTxt.id]: libTxt,
    }
    doc.pages[0].children = [src.id, repTxt.id]
    libPage.children = [libSrc.id, libTxt.id]

    const moved = structuredClone(doc)
    moved.nodes[src.id].transform = [1, 0, 0, 1, 200, 150]
    moved.nodes[libSrc.id].transform = [1, 0, 0, 1, 120, 80]
    syncLinkedTextPaths(doc, moved)

    // Repeat pivot travels rigidly with the synced text node.
    expect(moved.nodes[repTxt.id].transform).toEqual([1, 0, 0, 1, 200, 150])
    expect(moved.nodes[repTxt.id].repeat?.pivot).toEqual({ x: 250, y: 200 })
    const expanded = expandRepeats(moved)
    const copies = Object.values(expanded.nodes).filter(n => n.kind === 'text' && n.text === 'Orbit')
    expect(copies).toHaveLength(3)
    for (const copy of copies) {
      expect(copy.transform[4]).toBeGreaterThanOrEqual(199)
      expect(copy.transform[5]).toBeGreaterThanOrEqual(149)
    }

    // External read-only library page text is never mutated.
    expect(moved.nodes[libTxt.id].transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(linkedTextPathSourceId(moved.nodes[libTxt.id])).toBe(libSrc.id)

    // Remapping on an external read-only library page is also blocked.
    const libReplacement = node('rectangle', 50, 50, 160, 60)
    moved.nodes[libReplacement.id] = libReplacement
    moved.pages[1].children.push(libReplacement.id)
    remapLinkedTextPathSource(moved, libSrc.id, libReplacement.id)
    expect(linkedTextPathSourceId(moved.nodes[libTxt.id])).toBe(libSrc.id)
    expect(moved.nodes[libTxt.id].transform).toEqual([1, 0, 0, 1, 0, 0])
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7892 — Rotated text vertical bounds, corner-touching & diagonal
// spacing diagrams, rotated clipped bounds, and anchorPlacementBox pill anchors
// ═══════════════════════════════════════════════════════════════════════════
describe('#7892 canvas measurements and rotated clipped measurement bounds', () => {
  test('textMeasurementBounds clips both axes accurately across 0°, 90°, 180°, 270°, and 45° rotations', () => {
    const metrics = { capY: 8, baselineY: 30, lineCount: 1 }

    // 0° negative control
    const m0: Matrix = [1, 0, 0, 1, 100, 50]
    expect(textMeasurementBounds({ x: 100, y: 50, width: 120, height: 40 }, 120, m0, metrics))
      .toEqual({ x: 100, y: 58, width: 120, height: 22 })

    // 90° rotated text: local Y maps to world -X, so x spans [70, 92] (width 22).
    const m90: Matrix = [0, 1, -1, 0, 100, 50]
    const b90 = textMeasurementBounds({ x: 60, y: 50, width: 40, height: 120 }, 120, m90, metrics)
    expect(b90.x).toBeCloseTo(70, 6)
    expect(b90.y).toBeCloseTo(50, 6)
    expect(b90.width).toBeCloseTo(22, 6)
    expect(b90.height).toBeCloseTo(120, 6)

    // 270° rotated text: local Y maps to world +X, so x spans [108, 130] (width 22).
    const m270: Matrix = [0, -1, 1, 0, 100, 170]
    const b270 = textMeasurementBounds({ x: 100, y: 50, width: 40, height: 120 }, 120, m270, metrics)
    expect(b270.x).toBeCloseTo(108, 6)
    expect(b270.y).toBeCloseTo(50, 6)
    expect(b270.width).toBeCloseTo(22, 6)
    expect(b270.height).toBeCloseTo(120, 6)

    // 180° rotated text
    const m180: Matrix = [-1, 0, 0, -1, 220, 90]
    const b180 = textMeasurementBounds({ x: 100, y: 50, width: 120, height: 40 }, 120, m180, metrics)
    expect(b180.x).toBeCloseTo(100, 6)
    expect(b180.y).toBeCloseTo(60, 6)
    expect(b180.width).toBeCloseTo(120, 6)
    expect(b180.height).toBeCloseTo(22, 6)

    // 45° rotated text (width 100, capY 8, baselineY 30 -> span = 122 * sqrt(2)/2 = 86.267)
    const c = Math.SQRT1_2
    const m45: Matrix = [c, c, -c, c, 100, 100]
    const b45 = textMeasurementBounds({ x: 71.715, y: 100, width: 98.995, height: 98.995 }, 100, m45, metrics)
    expect(b45.width).toBeCloseTo(122 * c, 4)
    expect(b45.height).toBeCloseTo(122 * c, 4)
  })

  test('spacingDiagram avoids duplicate pills on corner-touching/zero-overlap gaps and emits dashed guides on diagonal pairs', () => {
    // Corner-touching boxes: must NOT stack 2 duplicate "0" pills at the same anchor.
    const cornerTouch = spacingDiagram({ x: 0, y: 0, width: 100, height: 50 }, { x: 100, y: 50, width: 100, height: 50 }, 1)
    expect(measureBounds({ x: 0, y: 0, width: 100, height: 50 }, { x: 100, y: 50, width: 100, height: 50 })).toEqual([])
    expect(cornerTouch.pills).toHaveLength(1)

    // Corner-aligned 10px gap: single "10" pill, never 2 stacked pills at { x: 105, y: 50 }.
    const cornerGap = spacingDiagram({ x: 0, y: 0, width: 100, height: 50 }, { x: 110, y: 50, width: 100, height: 50 }, 1)
    expect(cornerGap.pills).toHaveLength(1)
    expect(cornerGap.pills[0].text).toBe('10')

    // Diagonal separation in all 4 quadrants emits dashed projection guides (dash: true).
    const sel: Bounds = { x: 0, y: 0, width: 100, height: 100 }
    for (const target of [
      { x: 150, y: 150, width: 100, height: 100 },
      { x: 150, y: -150, width: 100, height: 100 },
      { x: -150, y: 150, width: 100, height: 100 },
      { x: -150, y: -150, width: 100, height: 100 },
    ]) {
      const diag = spacingDiagram(sel, target, 1)
      const gapLines = diag.lines.filter(l => l.role === 'gap')
      const dashedGuides = diag.lines.filter(l => l.dash === true)
      expect(gapLines).toHaveLength(2)
      expect(dashedGuides).toHaveLength(2)
      expect(dashedGuides.every(l => l.tick === false && l.role === 'box' && l.distance > 0)).toBe(true)
    }

    // Specific coordinates for bottom-right diagonal target:
    const br = spacingDiagram({ x: 0, y: 0, width: 100, height: 100 }, { x: 150, y: 150, width: 100, height: 100 }, 1)
    const dashed = br.lines.filter(l => l.dash)
    expect(dashed).toContainEqual(expect.objectContaining({
      from: { x: 150, y: 100 },
      to: { x: 150, y: 150 },
      axis: 'vertical',
      dash: true,
    }))
    expect(dashed).toContainEqual(expect.objectContaining({
      from: { x: 100, y: 150 },
      to: { x: 150, y: 150 },
      axis: 'horizontal',
      dash: true,
    }))
  })

  test('clippedEntryBounds clips rotated clip:true frame descendants to exact oriented polygon bounds', () => {
    const doc = blank('7892-rotated-clip')
    const pageId = doc.pages[0].id
    const c = Math.SQRT1_2
    const rotFrame = node('frame', 0, 0, 100, 100)
    rotFrame.clip = true
    rotFrame.transform = [c, c, -c, c, 200, 200]

    const partial = node('rectangle', -30, 10, 160, 80)
    const ghost = node('rectangle', -45, 70, 35, 35)
    const sibling = node('rectangle', 420, 200, 60, 60)
    rotFrame.children = [partial.id, ghost.id]
    doc.nodes = {
      [rotFrame.id]: rotFrame,
      [partial.id]: partial,
      [ghost.id]: ghost,
      [sibling.id]: sibling,
    }
    doc.pages[0].children = [rotFrame.id, sibling.id]

    const parents = allParents(doc)
    // Cross-parent measurement falls back from localMeasurementSpace to clippedEntryBounds.
    expect(localMeasurementSpace(doc, parents, [partial.id], sibling.id)).toBeNull()

    const entries = scene(doc, pageId)
    const byId = new Map(entries.map(e => [e.id, e]))
    const partialClipped = clippedEntryBounds(doc, byId.get(partial.id), id => byId.get(id))
    expect(partialClipped).not.toBeNull()
    expect(partialClipped!.width).toBeCloseTo(90 * Math.SQRT2, 4) // 127.279, not inflated 141.421
    expect(partialClipped!.height).toBeCloseTo(90 * Math.SQRT2, 4)

    // Completely clipped-out child returns null instead of leaking a world AABB intersection.
    expect(clippedEntryBounds(doc, byId.get(ghost.id), id => byId.get(id))).toBeNull()
  })

  test('anchorPlacementBox places width and height pills on distinct edge midpoints instead of overlapping center', () => {
    const placed = anchorPlacementBox({ x: 0, y: 0 }, { x: 200, y: 120 })
    const widthPill = placed.pills.find(p => p.text === '200')
    const heightPill = placed.pills.find(p => p.text === '120')
    expect(widthPill).toEqual({ text: '200', anchor: { x: 100, y: 0 }, offset: { x: 0, y: -14 } })
    expect(heightPill).toEqual({ text: '120', anchor: { x: 200, y: 60 }, offset: { x: 14, y: 0 } })
    expect(widthPill?.anchor).not.toEqual(heightPill?.anchor)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7898 — CSS protocol-relative url(//...), NavigationRefinementScheduler
// PREVIEW_CANCELLED credit refund, graph-history amend sync rollback,
// NavigationInputTrace generation check, and disk-capped Sketch library save
// ═══════════════════════════════════════════════════════════════════════════
describe('#7898 local-codebase, refinement credit, amend rollback, input generation, and resource budget', () => {
  test('applyVisualTokenEdits handles protocol-relative url(//...) in CSS/SCSS/TSX without swallowing tokens', () => {
    const css = ':root { background: url(//cdn.example.com/bg.png); --accent: #ff0000; }'
    for (const filePath of ['theme.css', 'theme.scss', 'theme.tsx']) {
      const result = applyVisualTokenEdits(
        [{ path: filePath, content: css }],
        [{ kind: 'token', tokenName: '--accent', value: '#00ff00' }],
      )
      expect(result.ok, filePath).toBe(true)
      if (!result.ok) continue
      expect(result.applied).toBe(1)
      expect(result.files[0].content).toBe(':root { background: url(//cdn.example.com/bg.png); --accent: #00ff00; }')
    }

    // Negative control: genuine JS/SCSS // line comments are still skipped in .scss/.tsx.
    const commented = '// --accent: #ff0000;\n:root { background: URL( //cdn.example.com/b.png ); --accent: #112233; }'
    const scssResult = applyVisualTokenEdits(
      [{ path: 'tokens.scss', content: commented }],
      [{ kind: 'token', tokenName: '--accent', value: '#445566' }],
    )
    expect(scssResult.ok).toBe(true)
    if (scssResult.ok) {
      expect(scssResult.applied).toBe(1)
      expect(scssResult.files[0].content).toBe('// --accent: #ff0000;\n:root { background: URL( //cdn.example.com/b.png ); --accent: #445566; }')
    }
  })

  test('NavigationRefinementScheduler refunds credit when goal.run throws PREVIEW_CANCELLED', async () => {
    const scheduler = new NavigationRefinementScheduler(new RenderMailbox())
    let calls = 0
    const failed = vi.fn()
    const goal: NavigationRefinementGoal = {
      scope: 's1',
      sequence: 42,
      current: () => true,
      run: async () => {
        calls++
        if (calls === 1) throw new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      },
      failed,
    }
    scheduler.update(goal)
    expect(await scheduler.request()).toBe(false)
    expect(calls).toBe(1)
    expect(failed).not.toHaveBeenCalled()

    // Same { scope, sequence } retries after PREVIEW_CANCELLED instead of deadlocking.
    expect(await scheduler.request()).toBe(true)
    expect(calls).toBe(2)

    // Once completed, the same sequence credit stays spent.
    expect(await scheduler.request()).toBe(false)
    expect(calls).toBe(2)
  })

  test('createGraphHistoryState amend rollback on syncFrames.onFrame failure restores previous doc on both TS and real Rust Graph', () => {
    const base = blank('7898-amend-sync')
    const r0 = node('rectangle', 0, 0, 100, 50)
    base.nodes[r0.id] = r0
    base.pages[0].children = [r0.id]
    expect(freezeOwnedDocument(base)).toBe(true)

    const doc1: DesignDocument = {
      ...base,
      nodes: { ...base.nodes, [r0.id]: { ...r0, width: 150 } },
    }
    expect(freezeOwnedDocument(doc1)).toBe(true)

    const doc2: DesignDocument = {
      ...base,
      nodes: { ...base.nodes, [r0.id]: { ...r0, width: 222 } },
    }
    expect(freezeOwnedDocument(doc2)).toBe(true)

    // 1. Real Rust Graph verification
    const graph = Graph.open(augmentedDocumentJson(base))
    const history = createGraphHistoryState(base, graph)
    try {
      history.apply(0, doc1)
      expect(history.document.nodes[r0.id].width).toBe(150)

      history.setSyncFrameConsumer({
        onFrame() {
          throw new Error('sync transport failed')
        },
      })
      expect(() => history.amend(1, doc2)).toThrow('sync transport failed')

      // TS and Rust kernel both remain cleanly at doc1 (width 150), NOT failed doc2 (width 222).
      expect(history.document.nodes[r0.id].width).toBe(150)
      expect(history.revision).toBe(1)
      expect(graph.undoDepth()).toBe(1)
      expect(graph.redoDepth()).toBe(0)
      const kernelAfterFail = JSON.parse(graph.documentJson()) as DesignDocument
      expect(kernelAfterFail.nodes[r0.id].width).toBe(150)

      // Subsequent undo -> base (100) and redo -> doc1 (150), never failed 222.
      history.undo()
      expect((JSON.parse(graph.documentJson()) as DesignDocument).nodes[r0.id].width).toBe(100)
      history.redo()
      expect(history.document.nodes[r0.id].width).toBe(150)
      expect((JSON.parse(graph.documentJson()) as DesignDocument).nodes[r0.id].width).toBe(150)
    } finally {
      history.free()
    }

    // 2. Mock EditingGraph verifying graph.redo() is NOT called when commitMutatedKernel is true.
    let redoCalls = 0
    let past = 0
    let future = 0
    const mockGraph: EditingGraph = {
      free() {},
      replaceDocument() { past++; future = 0; return past + 1 },
      undo() { if (!past) return false; past--; future++; return true },
      redo() { redoCalls++; if (!future) return false; future--; past++; return true },
      undoDepth() { return past },
      redoDepth() { return future },
      opsFrame(_ops, rev) { return new Uint8Array([rev]) },
      decodeOpsFrame(frame) { return { revision: frame[0], ops: [] } },
      applyOps() { past++; future = 0 },
    }
    const mockHistory = createGraphHistoryState(base, mockGraph)
    try {
      mockHistory.apply(0, doc1)
      mockHistory.setSyncFrameConsumer({
        onFrame() { throw new Error('sync transport failed') },
      })
      expect(() => mockHistory.amend(1, doc2)).toThrow('sync transport failed')
      expect(redoCalls).toBe(0)
      expect(mockGraph.undoDepth()).toBe(1)
      expect(mockGraph.redoDepth()).toBe(0)
    } finally {
      mockHistory.free()
    }
  })

  test('NavigationInputTrace.correlation enforces journal.generation even when only terminal diagnostics are enabled', () => {
    let at = 10
    const clock: NavigationJournalClock = { now: () => at, timeOrigin: 1000, schedule: () => 1, cancel() {} }
    const journal = new NavigationJournal(clock)
    const terminal = { enabled: true, record: vi.fn() }
    const trace = new NavigationInputTrace(journal, terminal, () => at, () => 1000)
    const owner = {}
    const unbind = bindNavigationInput(owner, trace)
    const camera = { x: 10, y: 20, zoom: 1 }
    try {
      expect(journal.recording).toBe(false)
      recordNavigationInput(owner, { deltaX: 0, deltaY: -4, deltaMode: 0 }, { width: 800, height: 600 }, camera, false)
      expect(trace.correlation(camera).inputSequence).toBe(1)

      // Advance generation via start() + stop(); journal.recording is false again while terminal stays enabled.
      journal.start({ capacity: 16 })
      journal.stop()
      expect(journal.recording).toBe(false)
      expect(trace.correlation(camera)).toEqual({})
    } finally {
      unbind()
    }
  })

  test('selectResourceLimits caps maxSketchLibrarySaveBytes by diskAvailableBytes (including 0 disk)', () => {
    const MiB = 1024 * 1024
    const GiB = 1024 * MiB
    const zeroDisk = selectResourceLimits({
      memoryBytes: 512 * MiB,
      diskAvailableBytes: 0,
      diskTotalBytes: 10 * GiB,
    })
    expect(zeroDisk.maxExportFileBytes).toBe(0)
    expect(zeroDisk.maxSketchLibrarySaveBytes).toBe(0)

    const lowDisk = selectResourceLimits({
      memoryBytes: 512 * MiB,
      diskAvailableBytes: 8 * MiB,
      diskTotalBytes: 10 * GiB,
    })
    expect(lowDisk.maxSketchLibrarySaveBytes).toBeLessThanOrEqual(8 * MiB)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7904 — Figma gradient opacity preservation, case-insensitive hex text
// run swaps, Sketch B on shared styles, multi-select F preservation, i18n labels
// ═══════════════════════════════════════════════════════════════════════════
describe('#7904 sketch-paint-commands Figma isolation, case normalization, F/B, and i18n', () => {
  test('Figma Shift+X preserves translucent gradient opacity and opacity variable binding while Sketch forces opaque', () => {
    const makeGradDoc = () => {
      const doc = blank('7904-grad')
      doc.schemaVersion = 8
      const sys = (doc.designSystem = emptySystem())
      sys.collections.c = { name: 'C', modes: ['M'], defaultMode: 'M' }
      sys.activeModes.c = 'M'
      sys.variables['var-op-1'] = { name: 'Op', kind: 'number', collection: 'c', values: { M: 0.4 } }
      const rect = node('rectangle', 0, 0, 120, 80)
      rect.fills = [{
        ...paint('#ff0000', 'linear'),
        opacity: 0.4,
        stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      }]
      rect.strokes = []
      rect.bindings = { 'fills.0.opacity': 'var-op-1' }
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      return { doc, rectId: rect.id }
    }

    // Figma mode preserves opacity (0.4) and remaps fills.0.opacity -> strokes.0.paint.opacity.
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const figma = makeGradDoc()
    const figEd = trackEditor(figma.doc)
    figEd.select([figma.rectId])
    swapSelectionPaints(figEd, 'rejected')
    const figAfter = figEd.state.doc.nodes[figma.rectId]
    expect(figAfter.strokes).toHaveLength(1)
    expect(figAfter.strokes[0].paint.opacity).toBeCloseTo(0.4, 6)
    expect(figAfter.bindings?.['strokes.0.paint.opacity']).toBe('var-op-1')
    expect(() => validateDocument(figEd.authoredDocument)).not.toThrow()

    // Sketch mode keeps Sketch opaque gradient border normalization and drops opacity binding.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const sketch = makeGradDoc()
    const skEd = trackEditor(sketch.doc)
    skEd.select([sketch.rectId])
    swapSelectionPaints(skEd, 'rejected')
    const skAfter = skEd.state.doc.nodes[sketch.rectId]
    expect(skAfter.strokes[0].paint.opacity).toBe(1)
    expect(skAfter.bindings?.['strokes.0.paint.opacity']).toBeUndefined()
  })

  test('uniformTextRunPaint normalizes hex color case so #ff0000 and #FF0000 swap cleanly', () => {
    const doc = blank('7904-case')
    const txt = node('text', 0, 0, 160, 40)
    txt.text = 'Hello World'
    txt.fills = [paint('#ff0000')]
    txt.strokes = []
    txt.textRuns = [{ start: 0, end: 5, color: '#FF0000' }]

    const mixedTxt = node('text', 0, 60, 160, 40)
    mixedTxt.text = 'Hello World'
    mixedTxt.fills = [paint('#ff0000')]
    mixedTxt.strokes = []
    mixedTxt.textRuns = [{ start: 0, end: 5, color: '#0000FF' }]

    doc.nodes = { [txt.id]: txt, [mixedTxt.id]: mixedTxt }
    doc.pages[0].children = [txt.id, mixedTxt.id]

    const ed = trackEditor(doc)
    ed.select([txt.id])
    expect(selectedPaintSwap(ed)).toHaveLength(1)
    swapSelectionPaints(ed, 'rejected')
    expect(ed.state.doc.nodes[txt.id].strokes).toHaveLength(1)
    expect(ed.state.doc.nodes[txt.id].strokes[0].paint.color.toLowerCase()).toBe('#ff0000')

    // Negative control: truly mismatched colors remain rejected.
    ed.select([mixedTxt.id])
    expect(selectedPaintSwap(ed)).toBeNull()
  })

  test('Sketch B toggles borders on shared-style layers and multi-select F preserves pre-hidden fills', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('7904-fb')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())

    const styled = node('rectangle', 0, 0, 100, 80)
    styled.fills = [paint('#2563eb')]
    styled.strokes = [stroke('#dc2626', 2)]
    const layerStyle = captureLayerStyle(styled, 'Shared / Card')
    sys.styles.sharedCard = layerStyle
    sys.styles.strokeStyle = { kind: 'paint', name: 'Border / Red', value: [paint('#dc2626')], strokes: [stroke('#dc2626', 2)] }
    applySketchLayerStyle(styled, 'sharedCard', layerStyle, doc)
    styled.styleRefs = { ...styled.styleRefs, strokes: 'strokeStyle' }

    const layerVis = node('rectangle', 140, 0, 80, 60)
    layerVis.fills = [{ ...paint('#22c55e'), visible: true }]
    const layerPreHidden = node('rectangle', 240, 0, 80, 60)
    layerPreHidden.fills = [{ ...paint('#f59e0b'), visible: false }]

    doc.nodes = { [styled.id]: styled, [layerVis.id]: layerVis, [layerPreHidden.id]: layerPreHidden }
    doc.pages[0].children = [styled.id, layerVis.id, layerPreHidden.id]

    const ed = trackEditor(doc)

    // 1. Sketch B toggles border even with styleRefs.strokes + shared layer style.
    ed.select([styled.id])
    toggleSketchPaintVisibility(ed, 'strokes')
    expect(ed.state.doc.nodes[styled.id].strokes[0].visible).toBe(false)
    expect(ed.state.doc.nodes[styled.id].sketchLayerStyleOverridden).toBe(true)
    expect(ed.state.doc.nodes[styled.id].styleRefs?.fills).toBe('sharedCard')
    toggleSketchPaintVisibility(ed, 'strokes')
    expect(ed.state.doc.nodes[styled.id].strokes[0].visible).toBe(true)

    // 2. Multi-select F hides layerVis, then 2nd F restores ONLY layerVis while keeping layerPreHidden hidden.
    ed.select([layerVis.id, layerPreHidden.id])
    toggleSketchPaintVisibility(ed, 'fills')
    expect(ed.state.doc.nodes[layerVis.id].fills[0].visible).toBe(false)
    expect(ed.state.doc.nodes[layerPreHidden.id].fills[0].visible).toBe(false)

    toggleSketchPaintVisibility(ed, 'fills')
    expect(ed.state.doc.nodes[layerVis.id].fills[0].visible).toBe(true)
    expect(ed.state.doc.nodes[layerPreHidden.id].fills[0].visible).toBe(false)

    // Selecting only layerPreHidden and pressing F still enables its fill.
    ed.select([layerPreHidden.id])
    toggleSketchPaintVisibility(ed, 'fills')
    expect(ed.state.doc.nodes[layerPreHidden.id].fills[0].visible).toBe(true)
  })

  test('swapSelectionPaints and toggleSketchPaintVisibility localize undo labels in en and flush pending edits first', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('7904-i18n-pending')
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.fills = [paint('#111111')]
    rect.strokes = [stroke('#222222', 2)]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const ed = trackEditor(doc)
    ed.select([rect.id])

    // Pending edit that refuses commit aborts swapSelectionPaints before mutating.
    let allowCommit = false
    const commitSpy = vi.fn(() => allowCommit)
    const unregister = registerPendingEdit(ed, { dirty: () => true, commit: commitSpy })
    swapSelectionPaints(ed, 'rejected')
    expect(commitSpy).toHaveBeenCalledTimes(1)
    expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#111111')

    // Once commit succeeds, swap executes with localized English undo label.
    allowCommit = true
    swapSelectionPaints(ed, 'rejected')
    unregister()
    expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#222222')
    expect(ed.undoLabel).toBe('Swap Fill and Stroke')

    toggleSketchPaintVisibility(ed, 'fills')
    expect(ed.undoLabel).toBe('Hide Fills')
    toggleSketchPaintVisibility(ed, 'fills')
    expect(ed.undoLabel).toBe('Restore Fills')
    toggleSketchPaintVisibility(ed, 'strokes')
    expect(ed.undoLabel).toBe('Hide Borders')
    toggleSketchPaintVisibility(ed, 'strokes')
    expect(ed.undoLabel).toBe('Restore Borders')
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7905 — Rotated clip ghost exclusion, disabled Sketch layout fallback,
// 90°/270° rotated Sketch grids, infinite page guides, and peerOnly isolation
// ═══════════════════════════════════════════════════════════════════════════
describe('#7905 canvas-smart-guides rotated clipping, layout grids, and Sketch peerOnly isolation', () => {
  test('smartGuideTargets excludes rotated clip:true ghost children, tightens partial children, and clips parent by outer clip', () => {
    const doc = blank('7905-rot-clip')
    const pageId = doc.pages[0].id
    const c = Math.SQRT1_2

    const rotFrame = node('frame', 0, 0, 100, 100)
    rotFrame.clip = true
    rotFrame.transform = [c, c, -c, c, 200, 200]
    const ghost = node('rectangle', -45, 70, 35, 35)
    const partial = node('rectangle', -30, 10, 160, 80)
    rotFrame.children = [ghost.id, partial.id]

    const moving = node('rectangle', 500, 200, 40, 40)

    // Outer axis-aligned clip frame clipping an inner parent frame.
    const outerClip = node('frame', 0, 500, 100, 100)
    outerClip.clip = true
    const innerParent = node('frame', 50, 0, 200, 100)
    const innerChild = node('rectangle', 10, 10, 20, 20)
    innerParent.children = [innerChild.id]
    outerClip.children = [innerParent.id]

    doc.nodes = {
      [rotFrame.id]: rotFrame,
      [ghost.id]: ghost,
      [partial.id]: partial,
      [moving.id]: moving,
      [outerClip.id]: outerClip,
      [innerParent.id]: innerParent,
      [innerChild.id]: innerChild,
    }
    doc.pages[0].children = [rotFrame.id, moving.id, outerClip.id]

    const entries = scene(doc, pageId)
    const targets = smartGuideTargets(entries, [moving.id], [moving.id], false, false, doc)
    // Only rotFrame, partial, outerClip, innerParent, innerChild — never ghost!
    const rotFrameEntry = entries.find(e => e.id === rotFrame.id)!
    const ghostEntry = entries.find(e => e.id === ghost.id)!
    expect(targets.siblings.some(b => Math.abs(b.x - ghostEntry.bounds.x) < 1e-3 && Math.abs(b.y - ghostEntry.bounds.y) < 1e-3)).toBe(false)
    expect(targets.siblings.some(b => Math.abs(b.width - 90 * Math.SQRT2) < 1e-3)).toBe(true)
    expect(targets.siblings.some(b => Math.abs(b.width - rotFrameEntry.bounds.width) < 1e-3)).toBe(true)

    // Parent inside outer clip:true is clipped to [50, 100] (width 50, not 200).
    const innerTargets = smartGuideTargets(entries, [innerChild.id], [innerChild.id], false, true, doc)
    expect(innerTargets.parent).toEqual({ x: 50, y: 500, width: 50, height: 100 })
  })

  test('disabled Sketch grids fall through to Figma layoutGrids, 90°/270° rotated Sketch grids snap, and page grids emit infinite guides', () => {
    const doc = blank('7905-grids')
    const page = doc.pages[0]

    const frame = node('frame', 40, 30, 320, 240)
    frame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', count: 4, gutter: 16, margin: 20, visible: true }]

    // 90° rotated frame with active Sketch layout columns & rows.
    const rot90 = node('frame', 0, 0, 200, 100)
    rot90.transform = [0, 1, -1, 0, 600, 100]

    doc.nodes = { [frame.id]: frame, [rot90.id]: rot90 }
    page.children = [frame.id, rot90.id]

    writeSketchGrid(doc, frame.id, 'layout', {
      ...initialSketchGrids.layout,
      columnsEnabled: false,
      rowsEnabled: false,
    })
    writeSketchGrid(doc, rot90.id, 'layout', {
      ...initialSketchGrids.layout,
      columnsEnabled: true,
      totalWidth: 160,
      offset: 20,
      columns: 2,
      outsideGutter: false,
      gutterWidth: 20,
      rowsEnabled: true,
      rowHeight: 40,
      gutterHeight: 10,
    })

    // 1. Disabled Sketch grid falls through to visible 4-column Figma layoutGrids.
    const figmaFallback = layoutGridSnapTargets(doc, [frame.id])
    expect(figmaFallback).toHaveLength(8)
    expect(figmaFallback.every(t => t.width === 0 && t.height === 240)).toBe(true)

    // 2. Page whose only frame has a disabled Sketch layout still gets default page grid.
    const docDisabledOnly = blank('7905-disabled-only')
    const disabledFrame = node('frame', 0, 0, 320, 240)
    docDisabledOnly.nodes[disabledFrame.id] = disabledFrame
    docDisabledOnly.pages[0].children = [disabledFrame.id]
    writeSketchGrid(docDisabledOnly, disabledFrame.id, 'layout', {
      ...initialSketchGrids.layout,
      columnsEnabled: false,
      rowsEnabled: false,
    })
    expect(pageHasVisibleSketchLayoutFrame(docDisabledOnly, docDisabledOnly.pages[0].id)).toBe(false)
    const pageLines = layoutGridSnapTargets(docDisabledOnly, [docDisabledOnly.pages[0].id])
    expect(pageLines.length).toBeGreaterThan(0)

    // 3. Page-level grid lines have infinite extent (no fake height: 1) and produce no fake 499px distance pills.
    expect(pageLines.every(t => t.width === 0 && t.height === Infinity)).toBe(true)
    const firstColX = pageLines[0].x
    const pageSnap = smartGuidesSnapWorld({ x: firstColX + 2, y: 500, width: 40, height: 40 }, undefined, pageLines, 5)
    expect(pageSnap.dx).toBe(-2)
    expect(pageSnap.guides[0]).toEqual({ axis: 'x', position: firstColX, start: 500, end: 540 })
    const placed = placedSmartGuides(pageSnap, { x: firstColX, y: 500, width: 40, height: 40 }, { x: true, y: true }, true)
    expect(placed.x).toEqual({ axis: 'x', position: firstColX, start: 500, end: 540 })
    expect(placed.distances).toBeUndefined()

    // 4. 90° and 270° rotated frames map local columns to horizontal snap lines and local rows to vertical snap lines.
    const rotTargets = layoutGridSnapTargets(doc, [rot90.id])
    const horiz = rotTargets.filter(t => t.height === 0)
    const vert = rotTargets.filter(t => t.width === 0)
    expect(horiz.map(t => t.y)).toEqual([120, 190, 210, 280])
    expect(horiz.every(t => t.x === 500 && t.width === 100)).toBe(true)
    expect(vert.map(t => t.x)).toEqual([600, 560, 550, 510, 500])
    expect(vert.every(t => t.y === 100 && t.height === 200)).toBe(true)

    // 270° rotated frame ([0, -1, 1, 0, 500, 300])
    rot90.transform = [0, -1, 1, 0, 500, 300]
    const rot270Targets = layoutGridSnapTargets(doc, [rot90.id])
    expect(rot270Targets.filter(t => t.height === 0).map(t => t.y)).toEqual([280, 210, 190, 120])
    expect(rot270Targets.filter(t => t.width === 0).map(t => t.x)).toEqual([500, 540, 550, 590, 600])
  })

  test('Sketch peerOnly cross-parent multi-selection keeps peer isolation and never leaks unrelated group descendants', () => {
    const doc = blank('7905-peer-only')
    const pageId = doc.pages[0].id
    const grpA = node('group', 0, 0, 120, 120)
    const a1 = node('rectangle', 10, 10, 30, 30)
    const aPeer = node('rectangle', 60, 10, 30, 30)
    grpA.children = [a1.id, aPeer.id]

    const grpB = node('group', 200, 0, 120, 120)
    const b1 = node('rectangle', 10, 10, 30, 30)
    const bPeer = node('rectangle', 60, 10, 30, 30)
    grpB.children = [b1.id, bPeer.id]

    const unrelatedGrp = node('group', 400, 0, 120, 120)
    const deepChild = node('rectangle', 25, 25, 30, 30)
    unrelatedGrp.children = [deepChild.id]

    doc.nodes = {
      [grpA.id]: grpA, [a1.id]: a1, [aPeer.id]: aPeer,
      [grpB.id]: grpB, [b1.id]: b1, [bPeer.id]: bPeer,
      [unrelatedGrp.id]: unrelatedGrp, [deepChild.id]: deepChild,
    }
    doc.pages[0].children = [grpA.id, grpB.id, unrelatedGrp.id]
    const entries = scene(doc, pageId)

    const crossParent = smartGuideTargets(entries, [a1.id, b1.id], [a1.id, b1.id], false, true, doc)
    expect(crossParent.parent).toBeUndefined()
    // Peers aPeer (x=60) and bPeer (x=260) are included; deepChild (x=425) is strictly excluded.
    expect(crossParent.siblings.map(b => b.x).sort((x, y) => x - y)).toEqual([60, 260])
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// Issue #7906 — Non-core arrangePatches atomicity & singular parent safety,
// tight-slot bracket spacingSnap, and zero-gap exclusion
// ═══════════════════════════════════════════════════════════════════════════
describe('#7906 align-engine atomic arrangePatches and spacingSnap precision', () => {
  const nonCoreCommands: ArrangeCommand[] = [
    'tidy',
    'pack-horizontal',
    'pack-vertical',
    'distribute-left',
    'distribute-horizontal-centers',
    'distribute-right',
    'distribute-top',
    'distribute-vertical-centers',
    'distribute-bottom',
  ]

  test('non-core arrangePatches atomically reject hidden+locked layers, mixed auto-layout flow children, instanceOrigin, and singular parents', () => {
    const doc = blank('7906-atomic')
    const pageId = doc.pages[0].id
    const a = node('rectangle', 0, 0, 40, 40)
    const b = node('rectangle', 100, 0, 40, 40)
    const c = node('rectangle', 250, 0, 40, 40)
    const hiddenLocked = node('rectangle', 400, 0, 40, 40)
    hiddenLocked.visible = false
    hiddenLocked.locked = true

    const flowParent = node('frame', 0, 120, 200, 80)
    flowParent.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10 }
    const flowChild = node('rectangle', 0, 0, 40, 40)
    flowParent.children = [flowChild.id]

    const instChild = node('rectangle', 300, 120, 40, 40)
    instChild.instanceOrigin = { owner: 'inst-1', source: 'src-1', key: 'k-1' }

    const singularParent = node('frame', 0, 300, 200, 200)
    singularParent.transform = [0, 0, 0, 1, 0, 0]
    const s1 = node('rectangle', 10, 10, 40, 40)
    const s2 = node('rectangle', 10, 100, 40, 40)
    const s3 = node('rectangle', 10, 220, 40, 40)
    singularParent.children = [s1.id, s2.id, s3.id]

    doc.nodes = {
      [a.id]: a, [b.id]: b, [c.id]: c, [hiddenLocked.id]: hiddenLocked,
      [flowParent.id]: flowParent, [flowChild.id]: flowChild,
      [instChild.id]: instChild,
      [singularParent.id]: singularParent, [s1.id]: s1, [s2.id]: s2, [s3.id]: s3,
    }
    doc.pages[0].children = [a.id, b.id, c.id, hiddenLocked.id, flowParent.id, instChild.id, singularParent.id]

    // Positive control: free siblings pack normally.
    expect(arrangePatches(doc, pageId, [a.id, b.id], 'pack-horizontal')?.[b.id].transform[4]).toBe(40)

    for (const cmd of nonCoreCommands) {
      // 1. Hidden + locked layer atomically rejects the entire command.
      expect(arrangePatches(doc, pageId, [a.id, b.id, c.id, hiddenLocked.id], cmd), `hiddenLocked:${cmd}`).toBeNull()
      // 2. Mixed free + auto-layout flow child atomically rejects (no partial rewrite).
      expect(arrangePatches(doc, pageId, [a.id, b.id, c.id, flowChild.id], cmd), `flowChild:${cmd}`).toBeNull()
      // 3. Mixed free + instanceOrigin child atomically rejects.
      expect(arrangePatches(doc, pageId, [a.id, b.id, c.id, instChild.id], cmd), `instChild:${cmd}`).toBeNull()
      // 4. Singular parent container never throws and fails closed to null.
      expect(() => arrangePatches(doc, pageId, [s1.id, s2.id, s3.id], cmd)).not.toThrow()
      expect(arrangePatches(doc, pageId, [s1.id, s2.id, s3.id], cmd), `singular:${cmd}`).toBeNull()
    }
  })

  test('spacingSnap centers inside tight slots within threshold overlap and ignores 0px touching sibling gaps', () => {
    // Tight 100px slot [100..200] with 96px moving card (center x = 102, 2px gap each side, threshold = 6).
    const brackets: Bounds[] = [
      { x: 0, y: 0, width: 100, height: 60 },
      { x: 200, y: 0, width: 100, height: 60 },
    ]
    // Negative control (no overlap): x = 101 -> dx = +1.
    const clean = spacingSnap({ x: 101, y: 0, width: 96, height: 60 }, brackets, 6)
    expect(clean.dx).toBe(1)
    expect(clean.guides[0]?.position).toBe(100)

    // Slight 1px overlap on left (x = 99, 3px from center < threshold 6) -> snaps +3.
    const leftOverlap = spacingSnap({ x: 99, y: 0, width: 96, height: 60 }, brackets, 6)
    expect(leftOverlap.dx).toBe(3)
    expect(leftOverlap.guides[0]?.position).toBe(100)

    // Slight 1px overlap on right (x = 105, 3px from center < threshold 6) -> snaps -3.
    const rightOverlap = spacingSnap({ x: 105, y: 0, width: 96, height: 60 }, brackets, 6)
    expect(rightOverlap.dx).toBe(-3)
    expect(rightOverlap.guides[0]?.position).toBe(100)

    // Zero-gap touching siblings [0..50] and [50..100] must NOT inject a fake g = 0 spacing snap.
    const touching: Bounds[] = [
      { x: 0, y: 0, width: 50, height: 40 },
      { x: 50, y: 0, width: 50, height: 40 },
    ]
    const nearTouch = spacingSnap({ x: 102, y: 0, width: 40, height: 40 }, touching, 6)
    expect(nearTouch.dx).toBe(0)
    expect(nearTouch.guides[0]).toBeNull()
  })
})
