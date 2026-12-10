import { expect, test } from 'vitest'
import { Editor } from './engine'
import { defaultLayout, type DesignDocument, type Matrix } from './model'
import { flowBoards, nestedBoards, pointerSample, samplePatches, singleBoardLeaves, type MoveSample } from './engine-drag-preview-fixture'

/** Per-frame cost probe for the drag preview paths (brief step one). Counts
 * are deterministic call totals from Editor.previewPathCounts — content-free,
 * no wall-clock numbers — printed as JSON rows for the baseline table and
 * asserted to stay bounded when VITE_DESIGN_WIDE_MOVE_PREVIEW is enabled.
 * Sizes and sample counts are env-tunable; the default keeps CI cheap while
 * the full 300/3000/20000 matrix runs locally via FUTUREOX_DRAG_PROBE_NODES. */

const SIZES = (process.env.FUTUREOX_DRAG_PROBE_NODES || '300').split(',').map(value => Number(value.trim()))
const SAMPLES = Number(process.env.FUTUREOX_DRAG_PROBE_SAMPLES || 60)
const FLAG = 'VITE_DESIGN_WIDE_MOVE_PREVIEW'
const env = import.meta.env as unknown as Record<string, unknown>

type Row = {
  scenario: string
  nodes: number
  selected: number
  flag: 'off' | 'on'
  samples: number
  declined: number
  counts: Editor['previewPathCounts']
}

function linear(doc: DesignDocument, ids: string[], dx: number, dy: number, origin: { x: number; y: number }): MoveSample[] {
  const out: MoveSample[] = []
  for (let s = 1; s <= SAMPLES; s++) {
    const stepX = (dx * s) / SAMPLES, stepY = (dy * s) / SAMPLES
    out.push({ patches: samplePatches(doc, ids, stepX, stepY), point: { x: origin.x + stepX, y: origin.y + stepY } })
  }
  return out
}

type Prepared = { doc: DesignDocument; nodes: number; selected: number; run: (editor: Editor) => void }

function drive(name: string, make: () => Prepared, flag: boolean): Row {
  if (flag) { env[FLAG] = '1'; process.env[FLAG] = '1' }
  else { delete env[FLAG]; delete process.env[FLAG] }
  const prepared = make()
  const editor = new Editor(prepared.doc)
  try {
    let declined = 0
    const original = editor.preview.bind(editor)
    editor.preview = (patches, move, reuseOwnedPose) => {
      const ok = original(patches, move, reuseOwnedPose)
      if (!ok) declined++
      return ok
    }
    prepared.run(editor)
    const counts = { ...editor.previewPathCounts }
    const commit = editor.commit()
    expect(commit?.status ?? 'unchanged', `${name} commit`).toBe('committed')
    expect(declined, `${name} declined samples`).toBe(0)
    return { scenario: name, nodes: prepared.nodes, selected: prepared.selected, flag: flag ? 'on' : 'off', samples: SAMPLES, declined, counts }
  } finally { editor.dispose() }
}

const boards = (size: number) => nestedBoards(Math.max(1, Math.round(size / 10)))

type Spec = { label: string; make: () => Prepared }

const scenarios: Record<string, (size: number) => Spec> = {
  single: size => ({ label: 'single', make: () => {
    const built = boards(size)
    return { doc: built.doc, nodes: built.totalNodes, selected: 1, run: editor => {
      const ids = [built.markIds[0]]
      editor.select(ids); editor.begin('拖动')
      for (const sample of linear(editor.state.doc, ids, 30, 15, { x: 180, y: 160 })) pointerSample(editor, ids, sample)
    } }
  } }),
  multi10: size => ({ label: 'multi10', make: () => {
    const built = boards(size)
    return { doc: built.doc, nodes: built.totalNodes, selected: 10, run: editor => {
      const ids = built.leafIds.slice(0, 10)
      editor.select(ids); editor.begin('拖动')
      for (const sample of linear(editor.state.doc, ids, 24, 12, { x: 180, y: 620 })) pointerSample(editor, ids, sample)
    } }
  } }),
  multi100: size => ({ label: 'multi100', make: () => {
    const built = boards(size)
    return { doc: built.doc, nodes: built.totalNodes, selected: 100, run: editor => {
      const ids = built.leafIds.slice(0, 100)
      editor.select(ids); editor.begin('拖动')
      for (const sample of linear(editor.state.doc, ids, 24, 12, { x: 180, y: 620 })) pointerSample(editor, ids, sample)
    } }
  } }),
  multi500: size => ({ label: 'multi500', make: () => {
    const built = singleBoardLeaves(Math.max(size, 520))
    const selected = Math.min(500, built.leafIds.length)
    return { doc: built.doc, nodes: built.totalNodes, selected, run: editor => {
      const ids = built.leafIds.slice(0, selected)
      editor.select(ids); editor.begin('拖动')
      for (const sample of linear(editor.state.doc, ids, 24, 12, { x: 160, y: 160 })) pointerSample(editor, ids, sample)
    } }
  } }),
  crossParent: size => ({ label: 'crossParent', make: () => {
    const built = boards(size)
    // A group child never leaves its container (canvasMoveKeepsContainer), so
    // the reparented node is the group itself; board 1 is auto-layout, where
    // the cached plan declines and the slow path (with the structural witness)
    // runs every frame. Patches stay in gesture-start coordinates, the way
    // Canvas derives them once per gesture.
    built.doc.nodes[built.boardIds[1]].layout = { ...defaultLayout(), mode: 'vertical' }
    return { doc: built.doc, nodes: built.totalNodes, selected: 1, run: editor => {
      const ids = [built.groupIds[0]]
      editor.select(ids); editor.begin('拖动')
      for (let s = 1; s <= SAMPLES; s++) {
        // Samples 1-8 stay inside the home board; 9-60 live inside board 1
        // with a stable placement key for the structural witness.
        const point = s <= 8 ? { x: 700 + s * 10, y: 900 } : { x: 1520 + s * 12, y: 900 }
        pointerSample(editor, ids, { patches: samplePatches(built.doc, ids, s * 14, s * 7), point })
      }
    } }
  } }),
  flow: size => ({ label: 'flow', make: () => {
    const built = flowBoards(10, Math.max(0, size - 30))
    return { doc: built.doc, nodes: built.totalNodes, selected: 1, run: editor => {
      const ids = [built.childIds[0]]
      editor.select(ids); editor.begin('拖动')
      for (const sample of linear(editor.state.doc, ids, 4, 2, { x: 1600, y: 800 })) {
        editor.previewFreeMove(ids, true)
        pointerSample(editor, ids, sample)
      }
    } }
  } }),
  altCopy: size => ({ label: 'altCopy', make: () => {
    const built = boards(size)
    return { doc: built.doc, nodes: built.totalNodes, selected: 4, run: editor => {
      const ids = built.leafIds.slice(0, 4)
      editor.select(ids); editor.begin('拖动')
      const roots = editor.moveDuplication(true, ids)
      if (!roots.length) throw new Error('duplication produced no roots')
      for (const sample of linear(editor.state.doc, roots, 20, 10, { x: 400, y: 700 })) pointerSample(editor, roots, sample)
    } }
  } }),
  resize: size => ({ label: 'resize', make: () => {
    const built = boards(size)
    return { doc: built.doc, nodes: built.totalNodes, selected: 1, run: editor => {
      const ids = [built.markIds[0]]
      editor.select(ids); editor.begin('缩放')
      const start = editor.state.doc.nodes[ids[0]].transform
      for (let s = 1; s <= SAMPLES; s++)
        editor.preview({ [ids[0]]: { transform: start as Matrix, width: 160 + s * 0.5, height: 128 + s * 0.5 } })
    } }
  } }),
  mask: size => ({ label: 'mask', make: () => {
    const built = nestedBoards(Math.max(1, Math.round(size / 10)), { maskMark: true })
    return { doc: built.doc, nodes: built.totalNodes, selected: 2, run: editor => {
      const ids = [built.markIds[0], built.leafIds[0]]
      editor.select(ids); editor.begin('拖动')
      for (const sample of linear(editor.state.doc, ids, 20, 10, { x: 320, y: 320 })) pointerSample(editor, ids, sample)
    } }
  } }),
}

test('probe: per-frame cost counts for every drag scenario and size, flag off and on', () => {
  const rows: Row[] = []
  for (const size of SIZES) {
    for (const make of Object.values(scenarios)) {
      const spec = make(size)
      rows.push(drive(spec.label, spec.make, false))
      rows.push(drive(spec.label, spec.make, true))
    }
  }
  console.log('drag-preview-probe', JSON.stringify(rows))
  // Flag-on bounds wherever the fast path targets O(n) work: the wide
  // same-parent multi publish never touches the kernel or the slow table.
  for (const row of rows.filter(row => row.scenario === 'multi500' && row.flag === 'on')) {
    expect(row.counts.kernelLayouts, `multi500 on kernelLayouts @${row.nodes}`).toBe(0)
    expect(row.counts.slowTableCopies, `multi500 on slowTableCopies @${row.nodes}`).toBe(0)
  }
  for (const size of new Set(rows.filter(row => row.scenario === 'crossParent').map(row => row.nodes))) {
    const cross = rows.filter(row => row.scenario === 'crossParent' && row.nodes === size)
    const off = cross.find(row => row.flag === 'off')!, on = cross.find(row => row.flag === 'on')!
    expect(on.counts.structureValidations, `crossParent witness @${size}`).toBeLessThan(off.counts.structureValidations)
    expect(on.counts.structureWitnessHits, `crossParent witness hits @${size}`).toBeGreaterThan(0)
  }
}, 600000)
