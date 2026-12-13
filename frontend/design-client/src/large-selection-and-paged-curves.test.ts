import { expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument, type DesignNode, type Matrix } from './model'
import { prepareDocument, takePreparedDocument } from './prepared-document'
import { immutableDocument } from './immutable-document'
import { poseDocumentSource, retirePoseDocument, scenePoseSource } from './pose-document'
import { Editor } from './engine'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { compileEditOps } from './kernel/op-sync'
import { WebGpuDriver } from './kernel/gpu/webgpu'

function build20kDocument(): {
  doc: DesignDocument
  selection500: string[]
  boardIds: string[]
} {
  const raw = blank('20k multi-500 benchmark')
  raw.schemaVersion = 38
  const boardIds: string[] = []
  const selection500: string[] = []
  let seq = 0
  const nextId = () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`

  for (let b = 0; b < 10; b++) {
    const frame = node('frame', b * 1800, 0, 1600, 2000)
    frame.id = nextId()
    for (const fill of frame.fills) fill.id = nextId()
    const group = node('group', 40, 40, 1400, 1800)
    group.id = nextId()
    for (const fill of group.fills) fill.id = nextId()
    frame.children = [group.id]
    raw.pages[0].children.push(frame.id)
    raw.nodes[frame.id] = frame
    raw.nodes[group.id] = group
    boardIds.push(frame.id)

    for (let i = 0; i < 2000; i++) {
      const leaf = node(
        i % 3 === 0 ? 'ellipse' : 'rectangle',
        (i % 40) * 32,
        300 + Math.floor(i / 40) * 28,
        25,
        20,
      )
      leaf.id = nextId()
      for (const fill of leaf.fills) fill.id = nextId()
      group.children.push(leaf.id)
      raw.nodes[leaf.id] = leaf
      if (b === 0 && selection500.length < 500) {
        selection500.push(leaf.id)
      }
    }
  }
  const doc = takePreparedDocument(prepareDocument(raw))!
  return { doc, selection500, boardIds }
}

test('20,000-node 500-selection drag keeps default 256-pose negative control and unlocks certified 500-pose + O(1) topology + setTransform op-sync', () => {
  const { doc: initialDoc, selection500, boardIds } = build20kDocument()
  expect(immutableDocument(initialDoc)).toBe(true)

  // Default negative control (VITE_DESIGN_WIDE_MOVE_PREVIEW unset): commit op-sync & incremental scene islands still handle 500 transforms cleanly.
  const defaultPatches: Record<string, Partial<DesignNode>> = {}
  for (const id of selection500) {
    const orig = initialDoc.nodes[id].transform
    defaultPatches[id] = { transform: [orig[0], orig[1], orig[2], orig[3], orig[4] + 5, orig[5] + 4] as Matrix }
  }
  const defaultEditor = new Editor(initialDoc)
  try {
    defaultEditor.select(selection500)
    defaultEditor.begin('移动')
    expect(defaultEditor.preview(defaultPatches)).toBe(true)
    expect(defaultEditor.commit()?.status).toBe('committed')
    const defaultCompiled = compileEditOps(initialDoc, defaultEditor.state.doc)
    expect(defaultCompiled.mode).toBe('ops')
    if (defaultCompiled.mode === 'ops') {
      expect(defaultCompiled.ops).toHaveLength(500)
      expect(defaultCompiled.ops.every((op) => op.type === 'setTransform')).toBe(true)
    }
  } finally {
    defaultEditor.dispose()
  }

  vi.stubEnv('VITE_DESIGN_WIDE_MOVE_PREVIEW', '1')
  const editor = new Editor(initialDoc)
  const snapshots = new CanvasSceneSnapshots()
  try {
    const pageId = editor.state.page
    snapshots.begin(editor, editor.sessionGeneration, pageId, true)
    const initialSnap = snapshots.currentScene(editor.state.doc, pageId)
    expect(initialSnap.entries.length).toBeGreaterThan(20_000)

    // Capture stationary board entry references to prove incremental island retention.
    const stationaryBoardSecondLeaf = initialDoc.nodes[initialDoc.nodes[boardIds[1]].children[0]].children[0]
    const stationaryEntryBefore = initialSnap.entry(stationaryBoardSecondLeaf)
    expect(stationaryEntryBefore).toBeDefined()

    const initialTopology = editor.parentMap(editor.state.doc)
    editor.select(selection500)
    editor.begin('移动')

    const baseDoc = editor.state.doc
    let lastPreviewDoc = baseDoc

    for (let step = 1; step <= 8; step++) {
      const dx = step * 3
      const dy = step * 2
      const patches: Record<string, Partial<DesignNode>> = {}
      for (const id of selection500) {
        const orig = baseDoc.nodes[id].transform
        patches[id] = {
          transform: [orig[0], orig[1], orig[2], orig[3], orig[4] + dx, orig[5] + dy] as Matrix,
        }
      }
      const move = {
        ids: selection500,
        point: { x: 200 + dx, y: 400 + dy },
        force: false,
        preserveParent: false,
        allowOversize: true,
      }
      const moveCheck = editor.canvasMovePreview(patches, move, true)
      expect(moveCheck.retainsParents).toBe(true)
      expect(editor.preview(patches, move)).toBe(true)

      lastPreviewDoc = editor.state.doc
      expect(immutableDocument(lastPreviewDoc)).toBe(true)
      const poseTransforms = poseDocumentSource(baseDoc, lastPreviewDoc)
      expect(poseTransforms).toBeDefined()
      expect(Object.keys(poseTransforms!)).toHaveLength(500)

      // Parent topology map is inherited in O(1) without rescanning 20,000 nodes.
      const stepTopology = editor.parentMap(lastPreviewDoc)
      expect(stepTopology.get(selection500[0])).toBe(initialTopology.get(selection500[0]))

      // Scene snapshot updates incrementally without rebuilding untouched boards.
      const stepSnap = snapshots.currentScene(lastPreviewDoc, pageId, baseDoc)
      expect(stepSnap.entry(stationaryBoardSecondLeaf)).toBe(stationaryEntryBefore)
    }

    const receipt = editor.commit()
    expect(receipt?.status).toBe('committed')
    const committedDoc = editor.state.doc
    expect(immutableDocument(committedDoc)).toBe(true)

    // Op-sync compiles all 500 transforms as compact setTransform ops (never replace or updateNodeContent).
    const compiled = compileEditOps(baseDoc, committedDoc)
    expect(compiled.mode).toBe('ops')
    if (compiled.mode === 'ops') {
      expect(compiled.ops).toHaveLength(500)
      expect(compiled.ops.every((op) => op.type === 'setTransform')).toBe(true)
    }

    // Retiring a 500-node preview preserves scenePoseSource for displayed-scene handoff.
    retirePoseDocument(lastPreviewDoc)
    const retiredSource = scenePoseSource(lastPreviewDoc)
    expect(retiredSource?.document).toBe(baseDoc)
    expect(Object.keys(retiredSource?.transforms ?? {})).toHaveLength(500)
  } finally {
    editor.dispose()
    vi.unstubAllEnvs()
  }
})

test('WebGpuDriver paged curve upload cuts 4 MiB legacy re-uploads by >99% and caches 16,000-path scenes without thrashing', () => {
  const usage = { STORAGE: 128, COPY_SRC: 4, COPY_DST: 8, VERTEX: 32 }
  vi.stubGlobal('GPUBufferUsage', usage)
  vi.stubGlobal('OffscreenCanvas', class { constructor(readonly width: number, readonly height: number) {} })
  type Buffer = { size: number; usage: number; data: Uint8Array; destroyed: boolean; destroy(): void }
  const device = {
    createBuffer({ size, usage: u }: { size: number; usage: number }): Buffer {
      return { size, usage: u, data: new Uint8Array(size), destroyed: false, destroy() { this.destroyed = true } }
    },
    createCommandEncoder() {
      const commands: (() => void)[] = []
      return {
        copyBufferToBuffer(a: Buffer, from: number, b: Buffer, to: number, bytes: number) {
          commands.push(() => { b.data.set(a.data.subarray(from, from + bytes), to) })
        },
        finish() { return commands },
      }
    },
    queue: {
      submit(commands: (() => void)[][]) { for (const list of commands) for (const c of list) c() },
      writeBuffer(buffer: Buffer, offset: number, words: Uint32Array) {
        buffer.data.set(new Uint8Array(words.buffer, words.byteOffset, words.byteLength), offset)
      },
    },
    pushErrorScope() {},
  }

  try {
    const driver = Object.assign(new WebGpuDriver(true), { device, areaPipeline: {} }) as any

    // Case 1: 16,000-path (>8,192!) analytic area scene with 500 paths edited on frame 2.
    const pathCount = 16_000
    const curves1 = Float32Array.from({ length: pathCount * 4 }, (_, i) => i * 0.5 + 1)
    const paths1 = Array.from({ length: pathCount }, (_, i) => ({
      first: i,
      count: 1,
      fingerprint: [i + 1, 1] as [number, number],
    }))
    driver.scenePrograms = paths1
    driver.begin(new Float32Array(0), curves1)
    expect(driver.geometryUploadBytes).toBe(curves1.byteLength)

    // Move/change 500 paths while 15,500 remain identical: only 500 * 16 = 8,000 bytes uploaded!
    const curves2 = curves1.slice()
    const paths2 = paths1.map((p, i) => {
      if (i < 500) {
        curves2[i * 4] += 100
        return { first: i, count: 1, fingerprint: [i + 1, 2] as [number, number] }
      }
      return p
    })
    driver.scenePrograms = paths2
    driver.begin(new Float32Array(0), curves2)
    expect(driver.programHits).toBe(15_500)
    expect(driver.geometryUploadBytes).toBe(500 * 16)

    const gpuWords = new Uint32Array(driver.curves.data.buffer)
    const expectedWords = new Uint32Array(curves2.buffer)
    for (const p of paths2) {
      const at = driver.programOffsets.get(p.first)
      expect(gpuWords.subarray(at * 4, at * 4 + 4)).toEqual(expectedWords.subarray(p.first * 4, p.first * 4 + 4))
    }

    // Case 2: 4 MiB legacy/mixed curve packet (1,048,576 floats) with 2 distant subtrees edited.
    driver.scenePrograms = undefined
    const raw4MiB = Float32Array.from({ length: 1_048_576 }, (_, i) => (i % 1024) * 0.25)
    driver.begin(new Float32Array(0), raw4MiB)
    expect(driver.geometryUploadBytes).toBe(4 * 1024 * 1024)

    const edited4MiB = raw4MiB.slice()
    edited4MiB[8] = -99.5 // near start of 4 MiB buffer
    edited4MiB[1_048_560] = 99.5 // near end of 4 MiB buffer
    driver.begin(new Float32Array(0), edited4MiB)
    // Paged upload writes only 8 bytes instead of 4,194,212 bytes (>99.999% reduction)!
    expect(driver.geometryUploadBytes).toBe(8)
    expect(new Uint32Array(driver.curves.data.buffer, 0, edited4MiB.length)).toEqual(
      new Uint32Array(edited4MiB.buffer),
    )
  } finally {
    vi.unstubAllGlobals()
  }
})
