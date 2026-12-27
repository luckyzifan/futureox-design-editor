import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import * as dependencies from './scene-dependencies'
import { pageEditScope } from './page-edit-scope'
import { blank, node, paint, defaultTextStyle, defaultLayout } from './model'
import { emptySystem } from './design-system'
import { prepareDocument } from './prepared-document'
import { interfacePreference } from './interface-preference'
import {
  kernelLayout,
  kernelSpatialDocument,
  releaseResidentComponentBase,
} from './kernel/picking'
import { rotateNode, selectionLocalBounds } from './canvas-view'
import { nodeDegreesForPanelAngle } from './rotation-field'
import * as compact from './document-compact-json'
import * as layoutCompact from '../../design-desktop/src/document-compact-json.mjs'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { immutableDocument } from './immutable-document'
import { documentTransition, documentTransitionNodeIds, produceDocumentDraft } from './document-patch'
import { scene } from './geometry'

const rasterKey = (index: number) =>
  `fd-raster:00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`

/** A Typography-style page: one selected artboard with a small red rectangle,
 * an unrelated cold page with thousands of layers, and a shared raster table
 * that must never enter a single-page layout island. */
function largeFixture() {
  const doc = blank('Design system .italia - UI Kit Italia - source')
  doc.schemaVersion = 42
  doc.designSystem = emptySystem()
  doc.designSystem.collections.brand = { name: 'Brand', modes: ['Default'], defaultMode: 'Default' }
  doc.designSystem.variables.brand = { name: 'Brand', collection: 'brand', kind: 'color', values: { Default: '#ff0000' } }
  doc.designSystem.styles.body = { name: 'Body', kind: 'text', value: { ...defaultTextStyle() } }
  doc.designSystem.rasterAssets = Object.fromEntries(Array.from({ length: 32 }, (_, i) =>
    [rasterKey(i), 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==']))
  const page = doc.pages[0]
  page.name = 'Typography'
  const root = node('frame', 0, 0, 1440, 2400)
  root.name = 'Plugin sample'
  root.layout = { ...defaultLayout(), mode: 'horizontal' }
  const red = node('rectangle', 687.5, 585.53, 25, 14.47)
  red.name = 'red-rectangle'
  red.fills = [paint('#ff1f2d')]
  red.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 1440, referenceHeight: 2400 }
  root.children = [red.id]
  doc.nodes[root.id] = root
  doc.nodes[red.id] = red
  page.children = [root.id]
  for (let i = 0; i < 30; i++) {
    const child = node('text', i * 10, 0, 20, 12)
    child.text = `Label ${i}`
    child.textStyle = { ...defaultTextStyle() }
    root.children.push(child.id)
    doc.nodes[child.id] = child
  }
  // Cold page-root layers keep the document above the incremental codec's
  // large-document threshold without expanding the selected artboard.
  for (let i = 0; i < 2100; i++) {
    const cold = node('rectangle', (i % 40) * 36, Math.floor(i / 40) * 24, 24, 16)
    cold.name = `Cold ${i}`
    doc.nodes[cold.id] = cold
    page.children.push(cold.id)
  }
  const other = { ...blank('p2').pages[0], name: 'Components', children: [] }
  doc.pages.push(other)
  return { doc, root, red }
}

afterEach(() => {
  vi.restoreAllMocks()
})

test('#5275 Sketch rotation on a large shared-raster document stays on the pruned page island and remains exact', () => {
  const { doc, root, red } = largeFixture()
  const editor = new Editor(blank('placeholder'))
  try {
    editor.load(prepareDocument(doc))
    interfacePreference.reset()
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    editor.select([red.id])
    releaseResidentComponentBase()
    const before = editor.state.doc
    expect(kernelSpatialDocument(before)).toBe(before)
    const authored = produceDocumentDraft(before, draft => {
      rotateNode(draft.nodes[red.id], nodeDegreesForPanelAngle(30, 'sketch'), selectionLocalBounds(before, red.id))
    })
    const oracle = kernelLayout(authored)
    releaseResidentComponentBase()

    const serial = vi.spyOn(compact, 'serializeDocumentJson')
    const serialLayout = vi.spyOn(layoutCompact, 'serializeLayoutDocument')
    const resolveFull = vi.spyOn(VectorEngine.prototype as unknown as Record<string, (...args: unknown[]) => unknown>, 'resolve_components_full')
    const resolvePage = vi.spyOn(VectorEngine.prototype as unknown as Record<string, (...args: unknown[]) => unknown>, 'resolve_components_page')
    const resolvePatch = vi.spyOn(VectorEngine.prototype as unknown as Record<string, (...args: unknown[]) => unknown>, 'resolve_components_patch')
    const resolveLayout = vi.spyOn(VectorEngine.prototype as unknown as Record<string, (...args: unknown[]) => unknown>, 'resolve_layout')

    editor.updateProperties([red.id], target => {
      rotateNode(target, nodeDegreesForPanelAngle(30, 'sketch'), selectionLocalBounds(editor.state.doc, target.id))
    }, '旋转 °')

    expect(editor.lastChangeOutcome, editor.state.message).toBe('committed')
    const after = editor.state.doc
    expect(after.nodes[red.id]).toEqual(oracle.nodes[red.id])
    expect(after.nodes[root.id]).toEqual(oracle.nodes[root.id])
    expect(Object.keys(after.nodes)).toHaveLength(Object.keys(before.nodes).length)
    for (const id of Object.keys(before.nodes)) {
      if (id === red.id || id === root.id) continue
      expect(after.nodes[id]).toEqual(oracle.nodes[id])
    }
    expect(immutableDocument(after)).toBe(true)
    // The island resolves only the selected artboard; no full-document
    // component resolver, layout serializer, or cold raster table participates.
    expect(serialLayout).not.toHaveBeenCalled()
    expect(resolveFull).not.toHaveBeenCalled()
    expect(resolvePage).not.toHaveBeenCalled()
    expect(resolvePatch).not.toHaveBeenCalled()
    expect(resolveLayout).toHaveBeenCalled()
    const islandCalls = serial.mock.calls.filter(([input]) => {
      const candidate = input as { nodes?: Record<string, unknown>; pages?: unknown[]; designSystem?: { rasterAssets?: Record<string, unknown> } }
      return !!candidate?.nodes && Object.keys(candidate.nodes).length < 100
    })
    expect(islandCalls.length).toBeGreaterThan(0)
    for (const [input] of serial.mock.calls) {
      const candidate = input as { nodes: Record<string, unknown>; pages: unknown[]; designSystem?: { rasterAssets?: Record<string, unknown> } }
      expect(Object.keys(candidate.nodes).length).toBeLessThan(100)
      expect(candidate.pages).toHaveLength(1)
      expect(Object.keys(candidate.designSystem?.rasterAssets ?? {})).toHaveLength(0)
    }
    const transition = documentTransition(after)
    expect(transition?.before).toBe(before)
    expect(documentTransitionNodeIds(before, after)).toBeDefined()

    // Spatial/scene reads after the rotation reuse the exact transition
    // instead of serializing or spatially projecting the whole document.
    serial.mockClear()
    serialLayout.mockClear()
    resolveLayout.mockClear()
    expect(kernelSpatialDocument(after)).toBe(after)
    scene(after, editor.state.page)
    expect(serial).not.toHaveBeenCalled()
    expect(serialLayout).not.toHaveBeenCalled()
    expect(resolveLayout).not.toHaveBeenCalled()

    editor.undo()
    expect(editor.state.doc.nodes[red.id].transform).toEqual(before.nodes[red.id].transform)
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('a mutable multi-layer preview reuses one parent index across the layout walk', () => {
  const { doc, root } = largeFixture()
  const before = structuredClone(kernelLayout(doc))
  expect(immutableDocument(before)).toBe(false)
  const nodes = { ...before.nodes }
  for (const id of root.children.slice(1, 17)) {
    nodes[id] = { ...nodes[id], text: 'Updated label' }
  }
  const next = { ...before, nodes }
  expect(pageEditScope(before, next)?.layout).toBe(true)
  const oracle = kernelLayout(next)
  releaseResidentComponentBase()
  const indexes = vi.spyOn(dependencies, 'editIndex')
  const actual = kernelLayout(next, before, true, false, before.pages[0].id)
  // The scope and layout passes can each need an index. The ancestor walk
  // must not rebuild it once per node or per level in the draft.
  const scans = indexes.mock.calls.filter(([doc]) => doc === before).length
  expect(scans).toBeGreaterThan(0)
  expect(scans).toBeLessThan(8)
  for (const id of [root.id, ...root.children]) expect(actual.nodes[id]).toEqual(oracle.nodes[id])
})
