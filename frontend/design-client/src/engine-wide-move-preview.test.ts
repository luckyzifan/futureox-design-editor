import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import type { DesignDocument, Matrix } from './model'
import { flowBoards, nestedBoards, pointerSample, samplePatches, singleBoardLeaves, type MoveSample } from './engine-drag-preview-fixture'
import { defaultLayout } from './model'
import { EXPERIMENTAL_OPT_IN_FLAGS, isOptInFlagEnabled } from './kernel/render-flag-policy'

/** Equivalence, negative-control, failure-path and cost assertions for the
 * strictly opt-in VITE_DESIGN_WIDE_MOVE_PREVIEW drag preview fast path. Both
 * modes drive identical pointer samples through identically generated
 * documents (deterministic serial ids) and compare every published preview
 * frame, the commit and the undo/redo round trip byte for byte. */

const FLAG = 'VITE_DESIGN_WIDE_MOVE_PREVIEW'
const env = import.meta.env as unknown as Record<string, unknown>
const setFlag = (value: string | undefined) => {
  if (value === undefined) { delete env[FLAG]; delete process.env[FLAG] }
  else { env[FLAG] = value; process.env[FLAG] = value }
}
afterEach(() => { delete env[FLAG]; delete process.env[FLAG] })

type Trace = {
  frames: string[]
  committed: string
  afterUndo: string
  afterRedo: string
  selection: string[]
  canUndo: boolean
  canRedo: boolean
  message: string
  declined: number
  counts: Editor['previewPathCounts']
  /** Maps run-local random ids (duplicate copies) to canonical names so two
   * independently generated traces stay byte-comparable. */
  canonical?: (json: string) => string
}

const SAMPLES = 60

function run(doc: DesignDocument, flag: string | undefined, body: (editor: Editor, frames: string[]) => number): Trace {
  setFlag(flag)
  const editor = new Editor(doc)
  const frames: string[] = []
  try {
    const declined = body(editor, frames)
    editor.commit()
    const committed = JSON.stringify(editor.state.doc)
    const selection = [...editor.state.selection], canUndo = editor.canUndo, canRedo = editor.canRedo
    const message = editor.state.message
    editor.undo()
    const afterUndo = JSON.stringify(editor.state.doc)
    editor.redo()
    const afterRedo = JSON.stringify(editor.state.doc)
    return { frames, committed, afterUndo, afterRedo, selection, canUndo, canRedo, message, declined, counts: { ...editor.previewPathCounts } }
  } finally { editor.dispose() }
}

type Scenario = (flag: string | undefined) => Trace

/** Compares a scenario byte for byte between baseline (unset) and '1'. */
function expectEquivalent(name: string, scenario: Scenario, expectedDeclined = 0) {
  const normalize = (trace: Trace) => ({
    frames: trace.frames.map(frame => trace.canonical ? trace.canonical(frame) : frame),
    committed: trace.canonical ? trace.canonical(trace.committed) : trace.committed,
    afterUndo: trace.canonical ? trace.canonical(trace.afterUndo) : trace.afterUndo,
    afterRedo: trace.canonical ? trace.canonical(trace.afterRedo) : trace.afterRedo,
    selection: trace.selection.map(id => trace.canonical ? trace.canonical(id) : id),
    canUndo: trace.canUndo, canRedo: trace.canRedo, message: trace.message, declined: trace.declined,
    counts: trace.counts,
  })
  const off = normalize(scenario(undefined))
  const on = normalize(scenario('1'))
  expect(on.declined, `${name} flag-on declined frames`).toBe(off.declined)
  expect(off.declined, `${name} baseline declined frames`).toBe(expectedDeclined)
  expect(on.frames, `${name} per-frame documents`).toEqual(off.frames)
  expect(on.committed, `${name} committed document`).toBe(off.committed)
  expect(on.afterUndo, `${name} document after undo`).toBe(off.afterUndo)
  expect(on.afterRedo, `${name} document after redo`).toBe(off.afterRedo)
  expect(on.selection).toEqual(off.selection)
  expect(on.canUndo).toBe(off.canUndo)
  expect(on.canRedo).toBe(off.canRedo)
  expect(on.message).toBe(off.message)
  expect(on.frames.length).toBeGreaterThan(0)
  return { off, on }
}

function linearSamples(doc: DesignDocument, ids: string[], samples: number, dx: number, dy: number, origin: { x: number; y: number }): MoveSample[] {
  const out: MoveSample[] = []
  for (let s = 1; s <= samples; s++) {
    const stepX = (dx * s) / samples, stepY = (dy * s) / samples
    out.push({ patches: samplePatches(doc, ids, stepX, stepY), point: { x: origin.x + stepX, y: origin.y + stepY } })
  }
  return out
}

const scenarios: Record<string, Scenario> = {
  single(flag) {
    const built = nestedBoards(60)
    return run(built.doc, flag, (editor, frames) => {
      const ids = [built.markIds[0]]
      editor.select(ids); editor.begin('拖动')
      let declined = 0
      for (const sample of linearSamples(built.doc, ids, SAMPLES, 30, 15, { x: 180, y: 160 })) {
        if (!pointerSample(editor, ids, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
  multi12(flag) {
    const built = nestedBoards(120)
    return run(built.doc, flag, (editor, frames) => {
      const ids = built.leafIds.slice(0, 12)
      editor.select(ids); editor.begin('拖动')
      let declined = 0
      for (const sample of linearSamples(built.doc, ids, SAMPLES, 24, 12, { x: 180, y: 620 })) {
        if (!pointerSample(editor, ids, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
  multi100(flag) {
    const built = nestedBoards(120)
    return run(built.doc, flag, (editor, frames) => {
      const ids = built.leafIds.slice(0, 100)
      editor.select(ids); editor.begin('拖动')
      let declined = 0
      for (const sample of linearSamples(built.doc, ids, SAMPLES, 24, 12, { x: 180, y: 620 })) {
        if (!pointerSample(editor, ids, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
  multi300(flag) {
    const built = singleBoardLeaves(320)
    return run(built.doc, flag, (editor, frames) => {
      const ids = built.leafIds.slice(0, 300)
      editor.select(ids); editor.begin('拖动')
      let declined = 0
      for (const sample of linearSamples(built.doc, ids, SAMPLES, 24, 12, { x: 160, y: 160 })) {
        if (!pointerSample(editor, ids, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
  crossParent(flag) {
    const built = nestedBoards(60)
    // A group child never leaves its container on its own (canvasMoveKeepsContainer),
    // so the reparented node is the group itself, and board 1 is an auto-layout
    // frame: the cached translation plan declines there, which is exactly where
    // the slow path (and the structural witness) runs every frame.
    built.doc.nodes[built.boardIds[1]].layout = { ...defaultLayout(), mode: 'vertical' }
    return run(built.doc, flag, (editor, frames) => {
      const ids = [built.groupIds[0]]
      editor.select(ids); editor.begin('拖动')
      let declined = 0
      // Samples 1-8 stay inside the home board; 9-60 live inside board 1 so
      // the reparent membership stays identical across ~50 consecutive frames.
      for (let s = 1; s <= SAMPLES; s++) {
        const point = s <= 8 ? { x: 700 + s * 10, y: 900 } : { x: 1520 + s * 12, y: 900 }
        const sample = { patches: samplePatches(built.doc, ids, s * 14, s * 7), point }
        if (!pointerSample(editor, ids, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
  flow(flag) {
    const built = flowBoards(10)
    return run(built.doc, flag, (editor, frames) => {
      const ids = [built.childIds[0]]
      editor.select(ids); editor.begin('拖动')
      let declined = 0
      for (const sample of linearSamples(built.doc, ids, SAMPLES, 4, 2, { x: 1600, y: 800 })) {
        editor.previewFreeMove(ids, true)
        if (!pointerSample(editor, ids, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
  altCopy(flag) {
    const built = nestedBoards(60)
    let roots: string[] = []
    const trace = run(built.doc, flag, (editor, frames) => {
      const ids = built.leafIds.slice(0, 4)
      editor.select(ids); editor.begin('拖动')
      roots = editor.moveDuplication(true, ids)
      if (!roots.length) throw new Error('duplication produced no roots')
      let declined = 0
      for (const sample of linearSamples(editor.state.doc, roots, SAMPLES, 20, 10, { x: 400, y: 700 })) {
        if (!pointerSample(editor, roots, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
    // duplicateGraph mints random copy ids per run; every generated value
    // otherwise matched byte for byte, so rename them to canonical tokens.
    return { ...trace, canonical: (json: string) => roots.reduce((acc, id, index) => acc.split(id).join(`canonical-copy-${index}`), json) }
  },
  resize(flag) {
    const built = nestedBoards(60)
    return run(built.doc, flag, (editor, frames) => {
      const id = built.markIds[0]
      editor.select([id]); editor.begin('缩放')
      let declined = 0
      const start = editor.state.doc.nodes[id].transform
      for (let s = 1; s <= SAMPLES; s++) {
        if (!editor.preview({ [id]: { transform: start as Matrix, width: 160 + s * 0.5, height: 128 + s * 0.5 } })) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
  mask(flag) {
    const built = nestedBoards(60, { maskMark: true })
    return run(built.doc, flag, (editor, frames) => {
      const ids = [built.markIds[0], built.leafIds[0]]
      editor.select(ids); editor.begin('拖动')
      let declined = 0
      for (const sample of linearSamples(built.doc, ids, SAMPLES, 20, 10, { x: 320, y: 320 })) {
        if (!pointerSample(editor, ids, sample)) declined++
        frames.push(JSON.stringify(editor.state.doc))
      }
      return declined
    })
  },
}

test('every wide-drag scenario publishes identical frames, commit and undo/redo with the flag off and on', () => {
  const traces: Record<string, { off: Trace; on: Trace }> = {}
  for (const [name, scenario] of Object.entries(scenarios)) traces[name] = expectEquivalent(name, scenario)
  // The fast path must actually engage where it targets O(n) work.
  expect(traces.multi300.on.counts.kernelLayouts).toBe(0)
  expect(traces.multi300.off.counts.kernelLayouts).toBeGreaterThan(0)
  expect(traces.multi300.on.counts.slowTableCopies).toBe(0)
  // The cross-parent structural witness must remove repeated full validations.
  expect(traces.crossParent.on.counts.structureValidations).toBeLessThan(traces.crossParent.off.counts.structureValidations)
  expect(traces.crossParent.on.counts.structureWitnessHits).toBeGreaterThan(0)
  console.log('wide-move-traces', JSON.stringify(Object.fromEntries(Object.entries(traces).map(([name, t]) =>
    [name, { off: t.off.counts, on: t.on.counts }]))))
}, 300000)

test('flag values other than exactly "1" keep the baseline route bit-identical', () => {
  const baseline = scenarios.multi100(undefined)
  for (const value of ['0', 'true', ' ', 'one', '10'])
    expect(scenarios.multi100(value)).toEqual(baseline)
  expect(isOptInFlagEnabled({ [FLAG]: '1' }, FLAG)).toBe(true)
  for (const bad of [0, 1, true, 'true', undefined, null])
    expect(isOptInFlagEnabled({ [FLAG]: bad } as Record<string, unknown>, FLAG)).toBe(false)
  expect(EXPERIMENTAL_OPT_IN_FLAGS).toContain(FLAG)
}, 120000)

test('a preview that throws fails closed, keeps the cache coherent and recovers in both modes', () => {
  const body = (editor: Editor, frames: string[]) => {
    const built = nestedBoards(60)
    void built
    const id = Object.values(editor.state.doc.nodes).find(n => n.width === 160 && n.height === 128)!.id
    editor.select([id]); editor.begin('拖动')
    const doc = editor.state.doc
    let declined = 0
    expect(pointerSample(editor, [id], { patches: samplePatches(doc, [id], 6, 3), point: { x: 200, y: 180 } })).toBe(true)
    frames.push(JSON.stringify(editor.state.doc))
    // Unknown node id: the slow path's structural validation throws and the
    // preview must decline without poisoning the next sample.
    if (!editor.preview({ 'zzzzzzzz-zzzz-4zzz-8zzz-000000000000': { transform: [1, 0, 0, 1, 5, 5] as Matrix } })) declined++
    frames.push(JSON.stringify(editor.state.doc))
    expect(pointerSample(editor, [id], { patches: samplePatches(editor.state.doc, [id], 12, 6), point: { x: 220, y: 190 } })).toBe(true)
    frames.push(JSON.stringify(editor.state.doc))
    return declined
  }
  const off = run(nestedBoards(60).doc, undefined, body)
  const on = run(nestedBoards(60).doc, '1', body)
  expect(off.declined).toBe(1)
  expect(on.frames).toEqual(off.frames)
  expect(on.committed).toBe(off.committed)
  expect(on.afterUndo).toBe(off.afterUndo)
  expect(on.afterRedo).toBe(off.afterRedo)
})

test('cancelling a wide gesture restores the transaction document without stale poses', () => {
  const gesture = (editor: Editor, frames: string[]) => {
    const leaves = Object.values(editor.state.doc.nodes).filter(n => n.width === 25).map(n => n.id).slice(0, 100)
    editor.select(leaves); editor.begin('拖动')
    for (const sample of linearSamples(editor.state.doc, leaves, 6, 24, 12, { x: 180, y: 620 })) {
      expect(pointerSample(editor, leaves, sample)).toBe(true)
      frames.push(JSON.stringify(editor.state.doc))
    }
    editor.cancel()
    frames.push(JSON.stringify(editor.state.doc))
    editor.select(leaves); editor.begin('再次拖动')
    for (const sample of linearSamples(editor.state.doc, leaves, 4, 12, 6, { x: 200, y: 640 })) {
      expect(pointerSample(editor, leaves, sample)).toBe(true)
      frames.push(JSON.stringify(editor.state.doc))
    }
    return 0
  }
  const off = run(nestedBoards(120).doc, undefined, gesture)
  const on = run(nestedBoards(120).doc, '1', gesture)
  expect(on.frames).toEqual(off.frames)
  expect(on.committed).toBe(off.committed)
  expect(on.canUndo).toBe(off.canUndo)
})

test('replacing the document mid-gesture invalidates the caches and never leaks poses', () => {
  const body = (editor: Editor, frames: string[]) => {
    const leaves = Object.values(editor.state.doc.nodes).filter(n => n.width === 25).map(n => n.id).slice(0, 100)
    editor.select(leaves); editor.begin('拖动')
    for (const sample of linearSamples(editor.state.doc, leaves, 4, 24, 12, { x: 180, y: 620 })) {
      expect(pointerSample(editor, leaves, sample)).toBe(true)
      frames.push(JSON.stringify(editor.state.doc))
    }
    const next = nestedBoards(30, { from: 100000 })
    expect(editor.load(next.doc)).toBe(true)
    frames.push(JSON.stringify(editor.state.doc))
    expect(editor.state.doc.nodes[leaves[0]]).toBeUndefined()
    editor.cancel()
    frames.push(JSON.stringify(editor.state.doc))
    return 0
  }
  const off = run(nestedBoards(120).doc, undefined, body)
  const on = run(nestedBoards(120).doc, '1', body)
  expect(on.frames).toEqual(off.frames)
  expect(on.committed).toBe(off.committed)
})

test('a gesture started on the loaded replacement document stays identical in both modes', () => {
  const body = (editor: Editor, frames: string[]) => {
    const built = nestedBoards(120)
    const leaves = built.leafIds.slice(0, 100)
    editor.select(leaves); editor.begin('拖动')
    for (const sample of linearSamples(built.doc, leaves, 4, 24, 12, { x: 180, y: 620 })) {
      expect(pointerSample(editor, leaves, sample)).toBe(true)
      frames.push(JSON.stringify(editor.state.doc))
    }
    const other = nestedBoards(30, { from: 200000 })
    expect(editor.load(other.doc)).toBe(true)
    const next = other.leafIds.slice(0, 10)
    editor.select(next); editor.begin('第二份文档拖动')
    for (const sample of linearSamples(editor.state.doc, next, 4, 12, 6, { x: 180, y: 320 })) {
      expect(pointerSample(editor, next, sample)).toBe(true)
      frames.push(JSON.stringify(editor.state.doc))
    }
    return 0
  }
  const off = run(nestedBoards(120).doc, undefined, body)
  const on = run(nestedBoards(120).doc, '1', body)
  expect(on.frames).toEqual(off.frames)
  expect(on.committed).toBe(off.committed)
})
