// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { applyGridTrackEdit, cycleGridTrack } from './canvas-layout-handles'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { defaultColorSettings } from './color'
import { readSketchNodeBinding } from './sketch-node-bindings'
import {
  blank,
  defaultColorControls,
  defaultLayout,
  defaultSizing,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type Effect,
} from './model'
import { emptySystem } from './design-system'
import { deleteSketchInteriorAnchor, openSelectionPath } from './sketch-path-commands'
import { vectorVertexKey } from './vector-vertex-key'
import { canDeleteAndHealSelection, joinFigmaVectorEndpoints, smoothJoinSelection } from './figma-vector-menu'
import { createClip, recordKeyframe, sampleTrackPose } from './animation'
import { exportDesignTailwindHtml } from './tailwind-handoff'
import { twBoundVariable, twColorUtility, twFormatCssColor, twParseColor } from './tailwind-code-utils'
import { generateDevCode } from './dev-codegen'
import { createMain, insertInstance } from './components'

const editors: Editor[] = []
let root: Root | null = null
let mount: HTMLDivElement | null = null

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  mount?.remove()
  mount = null
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('#6981 Figma CSS Grid canvas track controls: min/max retention, child start/span remap, and title clearance', () => {
  function gridFixture() {
    const doc = blank('Grid Track Frame')
    doc.schemaVersion = 38
    const grid = node('frame', 60, 80, 360, 200)
    grid.name = 'GridTrackFrame'
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      fillRows: true,
      gap: 0,
      lineGap: 0,
      padding: [0, 0, 0, 0],
      gridColumns: [
        { mode: 'fixed', value: 120, min: 80, max: 240 },
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
      gridRows: [
        { mode: 'fixed', value: 100, min: 60, max: 180 },
        { mode: 'flex', value: 1 },
      ],
    }
    const col2 = node('rectangle', 0, 0, 80, 60)
    col2.name = 'PinnedCol2'
    col2.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 2, rowStart: 1 }
    const col3 = node('rectangle', 0, 0, 80, 60)
    col3.name = 'PinnedCol3'
    col3.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 3, rowStart: 2 }
    const spanning = node('rectangle', 0, 0, 80, 60)
    spanning.name = 'RowSpanCard'
    spanning.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnStart: 1, rowStart: 1, rowSpan: 2 }
    grid.children = [col2.id, col3.id, spanning.id]
    doc.nodes = { [grid.id]: grid, [col2.id]: col2, [col3.id]: col3, [spanning.id]: spanning }
    doc.pages[0].children = [grid.id]
    return { doc, grid, col2, col3, spanning }
  }

  test('cycleGridTrack retains min/max across fixed -> flex -> hug -> fixed and clamps measured size into [min, max]', () => {
    const { grid } = gridFixture()
    const layout = grid.layout
    if (!layout) throw new Error('expected grid layout')
    const toFlex = cycleGridTrack(layout, 'col', 0, 2, [50, 120, 120])
    expect(toFlex.gridColumns?.[0]).toEqual({ mode: 'flex', value: 1, min: 80, max: 240 })
    const toHug = cycleGridTrack(toFlex, 'col', 0, 2, [50, 120, 120])
    expect(toHug.gridColumns?.[0]).toEqual({ mode: 'hug', min: 80, max: 240 })
    const backFixedMinClamped = cycleGridTrack(toHug, 'col', 0, 2, [50, 120, 120])
    expect(backFixedMinClamped.gridColumns?.[0]).toEqual({ mode: 'fixed', value: 80, min: 80, max: 240 })
    const backFixedMaxClamped = cycleGridTrack(toHug, 'col', 0, 2, [350, 120, 120])
    expect(backFixedMaxClamped.gridColumns?.[0]).toEqual({ mode: 'fixed', value: 240, min: 80, max: 240 })
  })

  test('canvas track header insert/remove atomically remaps child columnStart/rowStart/rowSpan and clears frame title', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    interfacePreference.set({ uiMode: 'figma' })
    const { doc, grid, col2, col3, spanning } = gridFixture()
    const editor = makeEditor(doc)
    editor.select([grid.id])

    mount = document.createElement('div')
    document.body.appendChild(mount)
    root = createRoot(mount)
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />
        </PendingEditContext.Provider>,
      )
    })

    // Column header pill sits cleanly above the frame title band (anchor y = 80 - 34 = 46, pill bottom at 80 - 24 = 56).
    const colHeader = mount.querySelector<HTMLElement>('[data-testid="grid-col-header-controls"]')
    const col0Group = mount.querySelector<HTMLElement>('[data-testid="grid-col-track-0"]')
    expect(colHeader?.style.transform).toContain('46px')
    expect(col0Group?.style.transform).toContain('10px')

    // Insert column before col 0 -> PinnedCol2 shifts 2 -> 3, PinnedCol3 shifts 3 -> 4, RowSpanCard shifts 1 -> 2.
    const beforeInsert = structuredClone(editor.state.doc)
    await act(async () => {
      mount?.querySelector<HTMLButtonElement>('[data-testid="grid-insert-col-0"]')?.click()
    })
    expect(editor.state.doc.nodes[grid.id].layout?.columns).toBe(4)
    expect(editor.state.doc.nodes[col2.id].sizing?.columnStart).toBe(3)
    expect(editor.state.doc.nodes[col3.id].sizing?.columnStart).toBe(4)
    expect(editor.state.doc.nodes[spanning.id].sizing?.columnStart).toBe(2)

    // Single undo restores both grid layout and child starts.
    await act(async () => { editor.undo() })
    expect(editor.state.doc).toEqual(beforeInsert)

    // Remove column 0 (3 -> 2 cols) -> PinnedCol2 shifts 2 -> 1, PinnedCol3 shifts 3 -> 2 (no out-of-bounds col 3).
    await act(async () => {
      mount?.querySelector<HTMLButtonElement>('[data-testid="grid-remove-col-0"]')?.click()
    })
    expect(editor.state.doc.nodes[grid.id].layout?.columns).toBe(2)
    expect(editor.state.doc.nodes[col2.id].sizing?.columnStart).toBe(1)
    expect(editor.state.doc.nodes[col3.id].sizing?.columnStart).toBe(2)
    expect(editor.state.doc.nodes[spanning.id].sizing?.columnStart).toBe(1)

    // Remove row 0 (2 -> 1 rows) -> PinnedCol3 shifts rowStart 2 -> 1 and RowSpanCard clamps rowSpan 2 -> 1.
    const rowDoc = structuredClone(doc)
    expect(applyGridTrackEdit(rowDoc, grid.id, 'row', 'remove', 0, 2)).toBe(true)
    expect(rowDoc.nodes[grid.id].layout?.gridRows).toHaveLength(1)
    expect(rowDoc.nodes[col3.id].sizing?.rowStart).toBe(1)
    expect(rowDoc.nodes[spanning.id].sizing?.rowStart).toBe(1)
    expect(rowDoc.nodes[spanning.id].sizing?.rowSpan).toBe(1)
    expect(() => validateDocument(rowDoc)).not.toThrow()
  })
})

describe('#6980 Sketch & Figma vector point deletion, Open Path variable unbind, and Figma Join wide-stroke seam sync', () => {
  test('Sketch 3-point closed curved triangle Backspace prunes curveModes and marks sketchOpenPath', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Curved triangle')
    doc.schemaVersion = 28
    const tri = node('vector', 40, 40, 100, 100)
    tri.network = {
      vertices: [
        { id: 'v0', x: 50, y: 0 },
        { id: 'v1', x: 100, y: 100 },
        { id: 'v2', x: 0, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1', c1: { x: 75, y: 20 }, c2: { x: 95, y: 70 } },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v0' },
      ],
      fillRule: 'nonzero',
      curveModes: { v0: 'straight', v1: 'mirrored', v2: 'straight' },
    }
    doc.nodes[tri.id] = tri
    doc.pages[0].children = [tri.id]

    const editor = makeEditor(doc)
    editor.set({ tool: 'vector', selection: [tri.id], editingVertex: 'v1', editingVertices: ['v1'] })
    const before = editor.state.doc
    expect(deleteSketchInteriorAnchor(editor)).toBe(true)
    expect(editor.state.doc).not.toBe(before)
    const after = editor.state.doc.nodes[tri.id]
    expect(after.network?.vertices.map(v => v.id)).toEqual(['v0', 'v2'])
    expect(after.network?.edges).toHaveLength(1)
    expect(after.network?.curveModes?.v1).toBeUndefined()
    expect(readSketchNodeBinding(editor.state.doc, after, 'sketchOpenPath')).toBe('true')
  })

  test('Sketch multi-layer anchor delete prunes prototype interactions when deleting an exhausted layer', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Multi-layer anchor delete with prototype')
    doc.schemaVersion = 28
    const dest = node('frame', 300, 0, 120, 120)
    const v1 = node('vector', 20, 20, 80, 40)
    v1.network = {
      vertices: [{ id: 'a0', x: 0, y: 0 }, { id: 'a1', x: 80, y: 0 }],
      edges: [{ id: 'ea', from: 'a0', to: 'a1' }],
      fillRule: 'nonzero',
    }
    const v2 = node('vector', 20, 100, 80, 80)
    v2.network = {
      vertices: [{ id: 'b0', x: 0, y: 0 }, { id: 'b1', x: 80, y: 0 }, { id: 'b2', x: 40, y: 80 }],
      edges: [{ id: 'eb0', from: 'b0', to: 'b1' }, { id: 'eb1', from: 'b1', to: 'b2' }, { id: 'eb2', from: 'b2', to: 'b0' }],
      fillRule: 'nonzero',
      curveModes: { b0: 'straight', b1: 'mirrored', b2: 'straight' },
    }
    doc.nodes = { [dest.id]: dest, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [dest.id, v1.id, v2.id]
    doc.prototype = {
      interactions: {
        [v1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }],
      },
    }

    const clip = createClip(doc, doc.pages[0].id, [v1.id])
    doc.animations = [clip]

    const editor = makeEditor(doc)
    const keys = [vectorVertexKey(v1.id, 'a0'), vectorVertexKey(v1.id, 'a1'), vectorVertexKey(v2.id, 'b1')]
    editor.set({ tool: 'vector', selection: [v1.id, v2.id], editingVertex: keys[0], editingVertices: keys })
    expect(deleteSketchInteriorAnchor(editor)).toBe(true)
    expect(editor.state.doc.nodes[v1.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions?.[v1.id]).toBeUndefined()
    expect(editor.state.doc.animations?.some(c => c.tracks.some(t => t.nodeId === v1.id))).toBeFalsy()
    expect(editor.state.doc.nodes[v2.id].network?.vertices).toHaveLength(2)
    expect(editor.state.doc.nodes[v2.id].network?.curveModes?.b1).toBeUndefined()
  })

  test('Sketch Open Path unbinds primitive corner radius and individual stroke weight variables', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Open Path bindings')
    doc.schemaVersion = 38
    const ds = emptySystem()
    ds.collections.col = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    ds.activeModes.col = 'Default'
    ds.variables.vr = { name: 'radius', collection: 'col', kind: 'number', values: { Default: 8 } }
    ds.variables.vw = { name: 'borderTop', collection: 'col', kind: 'number', values: { Default: 4 } }
    doc.designSystem = ds

    const rect = node('rectangle', 20, 20, 120, 80)
    rect.radii = [8, 8, 8, 8]
    rect.strokeWeights = [4, 2, 2, 2]
    rect.strokes = [stroke('#111111', 2)]
    rect.bindings = { 'radii.0': 'vr', 'strokeWeights.0': 'vw' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])
    expect(openSelectionPath(editor)).toBe(true)
    const opened = editor.state.doc.nodes[rect.id]
    expect(opened.kind).toBe('vector')
    expect(opened.bindings?.['radii.0']).toBeUndefined()
    expect(opened.bindings?.['strokeWeights.0']).toBeUndefined()
    expect(opened.strokeWeights).toBeUndefined()
    expect(readSketchNodeBinding(editor.state.doc, opened, 'sketchOpenPath')).toBe('true')
  })

  test('Figma Join and Smooth Join sync closed widthProfile seams and guard instanceOrigin children', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const makeTaperPathDoc = () => {
      const doc = blank('Join taper path')
      const vec = node('vector', 20, 20, 100, 100)
      vec.network = {
        vertices: [{ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 100, y: 0 }, { id: 'p2', x: 50, y: 100 }],
        edges: [{ id: 'e0', from: 'p0', to: 'p1' }, { id: 'e1', from: 'p1', to: 'p2' }],
        fillRule: 'nonzero',
      }
      vec.strokes = [{
        ...stroke('#111111', 8),
        widthProfile: [{ position: 0, left: 1, right: 1 }, { position: 1, left: 0, right: 0 }],
      }]
      doc.nodes[vec.id] = vec
      doc.pages[0].children = [vec.id]
      return { doc, vec }
    }

    // 1. joinFigmaVectorEndpoints closes taper profile path cleanly.
    const { doc: docA, vec: vecA } = makeTaperPathDoc()
    const edA = makeEditor(docA)
    edA.set({ tool: 'vector', selection: [vecA.id], editingVertex: 'p0', editingVertices: ['p0', 'p2'] })
    expect(joinFigmaVectorEndpoints(edA)).toBe(true)
    expect(edA.state.doc.nodes[vecA.id].network?.edges).toHaveLength(3)
    const wpA = edA.state.doc.nodes[vecA.id].strokes[0].widthProfile
    expect(wpA?.[0].left).toBe(wpA?.[wpA.length - 1].left)
    expect(wpA?.[0].right).toBe(wpA?.[wpA.length - 1].right)

    // 2. smoothJoinSelection closes taper profile path cleanly.
    const { doc: docB, vec: vecB } = makeTaperPathDoc()
    const edB = makeEditor(docB)
    edB.set({ tool: 'vector', selection: [vecB.id], editingVertex: 'p0', editingVertices: ['p0', 'p2'] })
    expect(smoothJoinSelection(edB)).toBe(true)
    expect(edB.state.doc.nodes[vecB.id].network?.edges).toHaveLength(3)

    // 3. instanceOrigin child vector is refused by vectorNode / editableVectorEntry.
    const { doc: docC, vec: vecC } = makeTaperPathDoc()
    const masterId = createMain(docC, [vecC.id], docC.pages[0].id, true)
    const instId = insertInstance(docC, masterId, docC.pages[0].id, { x: 200, y: 20 })
    const edC = makeEditor(docC)
    const generatedChildId = edC.state.doc.nodes[instId].children[0]
    expect(edC.state.doc.nodes[generatedChildId].instanceOrigin).toBeDefined()
    edC.set({ tool: 'vector', selection: [generatedChildId], editingVertex: 'p0', editingVertices: ['p0', 'p2'] })
    expect(joinFigmaVectorEndpoints(edC)).toBe(false)
    expect(canDeleteAndHealSelection(edC)).toBe(false)
  })
})

describe('#6979 TS animation.ts timeline sampling parity with Rust kernel', () => {
  test('interpolates Display P3 colors, gradient transforms, mesh points, individual stroke weights, dashOffset, glass, zoomBlur, noise, texture, colorControls, and motionAngle', () => {
    const doc = blank('Animation parity')
    doc.schemaVersion = 44
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    const box = node('rectangle', 10, 10, 120, 80)
    box.fills = [
      paint('color(display-p3 1 0 0)'),
      {
        ...paint('#ff0000', 'linear'),
        transform: [1, 0, 0, 1, 0, 0],
        stops: [{ offset: 0, color: 'color(display-p3 1 0 0)' }, { offset: 1, color: 'color(display-p3 0 1 0)' }],
      },
      {
        ...paint('#ffffff', 'mesh'),
        mesh: {
          rows: 2,
          columns: 2,
          points: [
            { x: 0, y: 0, color: '#ff0000', opacity: 0.2 },
            { x: 1, y: 0, color: '#00ff00', opacity: 1 },
            { x: 0, y: 1, color: '#0000ff', opacity: 1 },
            { x: 1, y: 1, color: '#ffffff', opacity: 1 },
          ],
        },
      },
    ]
    box.strokes = [{
      ...stroke('#111111', 2),
      sideWeights: [2, 2, 2, 2],
      dash: '6 4',
      dashOffset: 0,
    }]
    const glassFx: Effect = {
      id: 'fx-glass', kind: 'glass', visible: true, x: 0, y: 0, radius: 6, spread: 0, color: '#ffffff', opacity: 1, amount: 0,
      glass: { material: 'tinted', depth: 4, bevelSize: 2, refraction: 0.2, dispersion: 0, lightAngle: 350, lightIntensity: 0.2, splay: 0, tintColor: '#ff0000' },
    }
    const zoomFx: Effect = {
      id: 'fx-zoom', kind: 'zoom-blur', visible: true, x: 0, y: 0, radius: 0, spread: 0, color: '#000000', opacity: 1, amount: 0,
      zoomBlur: { amount: 0, center: [0.5, 0.5] },
    }
    const motionFx: Effect = {
      id: 'fx-motion', kind: 'motion-blur', visible: true, x: 0, y: 0, radius: 10, spread: 0, color: '#000000', opacity: 1, amount: 0,
      motionAngle: 350,
    }
    const ccFx: Effect = {
      id: 'fx-cc', kind: 'color-controls', visible: true, x: 0, y: 0, radius: 0, spread: 0, color: '#000000', opacity: 1, amount: 0,
      colorControls: { ...defaultColorControls(), brightness: 0, contrast: 1, saturation: 1, hue: 0 },
    }
    const noiseFx: Effect = {
      id: 'fx-noise', kind: 'noise', visible: true, x: 0, y: 0, radius: 0, spread: 0, color: '#000000', opacity: 1, amount: 0,
      noise: { mode: 'duotone', density: 0.2, noiseSize: [1, 1], secondaryColor: '#ff0000' },
    }
    const texFx: Effect = {
      id: 'fx-tex', kind: 'texture', visible: true, x: 0, y: 0, radius: 0, spread: 0, color: '#000000', opacity: 1, amount: 0,
      texture: { noiseSize: [2, 4], clipToShape: true },
    }
    box.effects = [glassFx, zoomFx, motionFx, ccFx, noiseFx, texFx]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const clip = createClip(doc, doc.pages[0].id, [box.id])
    // Mutate to keyframe 1000ms.
    box.fills[0].color = 'color(display-p3 0 0 1)'
    box.fills[1].transform = [0, 1, -1, 0, 0.5, 0.5]
    if (box.fills[2].mesh) {
      box.fills[2].mesh.points[0] = { x: 0.4, y: 0.6, color: '#0000ff', opacity: 1 }
    }
    box.strokes[0].sideWeights = [10, 0, 10, 0]
    box.strokes[0].dashOffset = 40
    box.effects[0].glass = { material: 'tinted', depth: 20, bevelSize: 10, refraction: 0.8, dispersion: 0.5, lightAngle: 10, lightIntensity: 0.8, splay: 0.6, tintColor: '#0000ff' }
    box.effects[1].zoomBlur = { amount: 40, center: [0.8, 0.2] }
    box.effects[2].motionAngle = 10
    box.effects[3].colorControls = { ...defaultColorControls(), brightness: 0.5, contrast: 2, saturation: 2, hue: 1 }
    box.effects[4].noise = { mode: 'duotone', density: 0.8, noiseSize: [5, 9], secondaryColor: '#00ff00' }
    box.effects[5].texture = { noiseSize: [6, 8], clipToShape: true }
    recordKeyframe(doc, clip, [box.id], 1000, { kind: 'linear' })
    clip.tracks[0].keyframes[0].easing = { kind: 'linear' }

    const at250 = sampleTrackPose(clip.tracks[0], 250)
    expect(at250.fills[0].color).toBe('color(display-p3 0.75 0 0.25)')
    const gradT = at250.fills[1].transform
    expect(gradT).toBeDefined()
    expect(gradT?.[0]).toBeCloseTo(Math.cos(Math.PI / 8), 5)
    expect(gradT?.[1]).toBeCloseTo(Math.sin(Math.PI / 8), 5)
    expect(gradT?.[4]).toBeCloseTo(0.125, 5)
    expect(gradT?.[5]).toBeCloseTo(0.125, 5)

    const at500 = sampleTrackPose(clip.tracks[0], 500)
    expect(at500.fills[2].mesh?.points[0].x).toBeCloseTo(0.2, 5)
    expect(at500.fills[2].mesh?.points[0].y).toBeCloseTo(0.3, 5)
    expect(at500.fills[2].mesh?.points[0].color).toBe('#800080')
    expect(at500.fills[2].mesh?.points[0].opacity).toBeCloseTo(0.6, 5)

    expect(at500.strokes[0].sideWeights).toEqual([6, 1, 6, 1])
    expect(at500.strokes[0].dashOffset).toBeCloseTo(20, 5)

    expect(at500.effects[0].glass?.depth).toBeCloseTo(12, 5)
    expect(at500.effects[0].glass?.bevelSize).toBeCloseTo(6, 5)
    expect(at500.effects[0].glass?.refraction).toBeCloseTo(0.5, 5)
    expect(at500.effects[0].glass?.dispersion).toBeCloseTo(0.25, 5)
    expect(at500.effects[0].glass?.splay).toBeCloseTo(0.3, 5)
    expect(at500.effects[0].glass?.tintColor).toBe('#800080')
    expect(((at500.effects[0].glass?.lightAngle ?? 0) % 360 + 360) % 360).toBeCloseTo(0, 5)

    expect(at500.effects[1].zoomBlur?.amount).toBeCloseTo(20, 5)
    expect(at500.effects[1].zoomBlur?.center[0]).toBeCloseTo(0.65, 5)
    expect(at500.effects[1].zoomBlur?.center[1]).toBeCloseTo(0.35, 5)

    const motionMod = (((at500.effects[2].motionAngle ?? 0) % 360) + 360) % 360
    expect(motionMod).toBeCloseTo(0, 5)

    expect(at500.effects[3].colorControls?.brightness).toBeCloseTo(0.25, 5)
    expect(at500.effects[3].colorControls?.contrast).toBeCloseTo(1.5, 5)
    expect(at500.effects[3].colorControls?.saturation).toBeCloseTo(1.5, 5)
    expect(at500.effects[3].colorControls?.hue).toBeCloseTo(0.5, 5)

    expect(at500.effects[4].noise?.density).toBeCloseTo(0.5, 5)
    expect(at500.effects[4].noise?.noiseSize).toEqual([3, 5])
    expect(at500.effects[4].noise?.secondaryColor).toBe('#808000')
    expect(at500.effects[5].texture?.noiseSize).toEqual([4, 6])
  })
})

describe('#6977 Figma Dev Mode Tailwind codegen & handoff export', () => {
  test('resolves fd-raster images, SVG gradient vector fills & stroke caps/joins, dark alias tokens, multi-fill stacks, mix-blend, lists, and CSS Color 4', () => {
    const doc = blank('Tailwind 6977')
    const ds = emptySystem()
    const rasterKey = 'fd-raster:11111111-2222-3333-4444-555555555555'
    const pngDataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    ds.rasterAssets = { [rasterKey]: pngDataUri }
    ds.collections.prim = { name: 'Primitives', modes: ['Default'], defaultMode: 'Default' }
    ds.collections.sem = { name: 'Semantic', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    ds.activeModes = { prim: 'Default', sem: 'Light' }
    ds.variables.primDark = { name: 'gray/900', collection: 'prim', kind: 'color', values: { Default: '#111827' } }
    ds.variables.semanticBg = {
      name: 'bg/brand',
      collection: 'sem',
      kind: 'color',
      codeSyntax: { WEB: 'var(--bg-brand)' },
      values: { Light: '#2563eb', Dark: { alias: 'primDark' } },
    }
    doc.designSystem = ds

    const localImg = node('rectangle', 0, 0, 120, 80)
    localImg.name = 'LocalImg'
    localImg.fills = [{ ...paint('#ffffff', 'image'), image: rasterKey }]

    const gradStar = node('star', 140, 0, 100, 100)
    gradStar.name = 'GradientStar'
    gradStar.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 90,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    gradStar.strokes = [{ ...stroke('#111111', 4), cap: 'round', join: 'bevel' }]

    const multiFill = node('frame', 280, 0, 160, 100)
    multiFill.name = 'MultiFill'
    multiFill.blend = 'multiply'
    multiFill.fills = [
      paint('#2563eb'),
      {
        ...paint('#000000', 'linear'),
        angle: 180,
        opacity: 0.5,
        stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }],
      },
    ]
    multiFill.bindings = { 'fills.0.color': 'semanticBg' }

    const bulletList = node('text', 0, 120, 200, 60)
    bulletList.name = 'BulletList'
    bulletList.text = 'Item one\nItem two'
    bulletList.textStyle = {
      fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, letterSpacing: 0,
      wrap: true, align: 'start', direction: 'auto', list: 'bullet',
    }

    const orderedList = node('text', 220, 120, 200, 60)
    orderedList.name = 'OrderedList'
    orderedList.text = 'First\nSecond'
    orderedList.textStyle = {
      fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, letterSpacing: 0,
      wrap: true, align: 'start', direction: 'auto', list: 'ordered',
    }

    doc.nodes = {
      [localImg.id]: localImg,
      [gradStar.id]: gradStar,
      [multiFill.id]: multiFill,
      [bulletList.id]: bulletList,
      [orderedList.id]: orderedList,
    }
    doc.pages[0].children = [localImg.id, gradStar.id, multiFill.id, bulletList.id, orderedList.id]

    // 1. twBoundVariable resolves dark mode alias chains.
    expect(twBoundVariable(doc, multiFill, 'fills.0.color')).toEqual({
      syntax: 'var(--bg-brand)',
      dark: '#111827',
    })

    // 2. Tailwind HTML handoff export.
    const handoff = exportDesignTailwindHtml(doc)
    expect(handoff.classesByNode[localImg.id]).toContain(`bg-[url('${pngDataUri}')]`)
    expect(handoff.html).toContain('<defs><linearGradient')
    expect(handoff.html).toMatch(/fill="url\(#twg-\d+-fill\)"/)
    expect(handoff.html).toContain('stroke-linecap="round"')
    expect(handoff.html).toContain('stroke-linejoin="bevel"')
    expect(handoff.classesByNode[multiFill.id]).toContain('bg-[color:var(--bg-brand)]')
    expect(handoff.classesByNode[multiFill.id]).toContain('dark:bg-[#111827]')
    expect(handoff.classesByNode[multiFill.id]).toContain('bg-[image:linear-gradient(')
    expect(handoff.classesByNode[multiFill.id]).toContain('mix-blend-multiply')
    expect(handoff.snippet).toContain('<ul data-name="BulletList"')
    expect(handoff.snippet).toContain('<li>Item one</li><li>Item two</li>')
    expect(handoff.snippet).toContain('<ol data-name="OrderedList"')
    expect(handoff.snippet).toContain('<li>First</li><li>Second</li>')

    // 3. Dev Mode live Tailwind codegen.
    const devLocalImg = generateDevCode(doc, { pageId: doc.pages[0].id, platform: 'tailwind', unit: 'px', nodeIds: [localImg.id] })
    expect(devLocalImg).toContain(`bg-[url('${pngDataUri}')]`)

    const devMultiFill = generateDevCode(doc, { pageId: doc.pages[0].id, platform: 'tailwind', unit: 'px', nodeIds: [multiFill.id] })
    expect(devMultiFill).toContain('bg-[color:var(--bg-brand)]')
    expect(devMultiFill).toContain('dark:bg-[#111827]')
    expect(devMultiFill).toContain('bg-[image:linear-gradient(')
    expect(devMultiFill).toContain('mix-blend-multiply')

    const devList = generateDevCode(doc, { pageId: doc.pages[0].id, platform: 'tailwind', unit: 'px', nodeIds: [bulletList.id] })
    expect(devList).toContain('<ul ')
    expect(devList).toContain('list-disc')
    expect(devList).toContain('<li>Item one</li><li>Item two</li>')

    // 4. CSS Color 4 angle units and percentage alpha parsing/formatting.
    const green = twParseColor('hsl(120deg 100% 50%)')
    expect(green).toEqual({ r: 0, g: 1, b: 0, a: 1 })
    const cyan = twParseColor('hsl(0.5turn 100% 50% / 50%)')
    expect(cyan?.r).toBeCloseTo(0, 5)
    expect(cyan?.g).toBeCloseTo(1, 5)
    expect(cyan?.b).toBeCloseTo(1, 5)
    expect(cyan?.a).toBeCloseTo(0.5, 5)
    const p3 = twParseColor('color(display-p3 1 0.5 0 / 50%)')
    expect(p3).toEqual({ r: 1, g: 0.5, b: 0, a: 0.5 })
    expect(twFormatCssColor('color(display-p3 1 0.5 0 / 50%)')).toBe('color(display-p3 1 0.5 0 / 0.5)')
    expect(twColorUtility('bg', 'color(display-p3 1 0.5 0 / 50%)')).toBe('bg-[color(display-p3_1_0.5_0_/_0.5)]')
  })
})
