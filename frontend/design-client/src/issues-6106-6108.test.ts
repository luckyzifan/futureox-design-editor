import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { capacityFromMemory, documentCapacity, exportDocumentBytes } from './document-capacity'
import { componentFixture } from './component-fixtures'
import { stampKeys } from './components'
import {
  export_fig_relaxed_report_json,
  export_fig_report_json,
  export_sketch_report_options_json,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { defaultColorSettings } from './color'
import { figExportDiscardableRefusal } from './fig-export-failure-text'
import { figExportReviewMessage } from './FigExportReview'
import { importFig } from './import-fig'
import { sketchExportFallbackKind, sketchExportNoticeText } from './sketch-export-failure-text'
import { exportRefusalChoiceCopy } from './sketch-compat-messages'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { defaultSketchFade } from './sketch-shared-fade'
import { emptySystem } from './design-system'
import { pathNetwork } from './path-network'
import { defaultVectorBrush } from './vector-brush'

function figRelaxed(doc: DesignDocument) {
  return export_fig_relaxed_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[], string[]]
}

test('#6106 relaxed .fig discards Sketch gradient interpolation, spread mode, Fade, mask-chain break, mesh and corners', () => {
  const doc = blank('6106 fig compat')
  doc.schemaVersion = 43
  const gradient = node('rectangle', 0, 0, 80, 80)
  gradient.name = 'RGB gradient'
  gradient.fills = [{
    ...paint('#ff0000', 'linear'),
    colorInterpolation: 'rgb',
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  const spread = node('rectangle', 90, 0, 80, 80)
  spread.name = 'Repeat spread'
  spread.fills = [{
    ...paint('#00ff00', 'linear'),
    spreadMethod: 'repeat',
    stops: [{ offset: 0, color: '#00ff00' }, { offset: 1, color: '#0000ff' }],
  }]
  const mesh = node('rectangle', 180, 0, 80, 80)
  mesh.name = 'Mesh'
  mesh.fills = [paint('#ff0000', 'mesh')]
  const faded = node('rectangle', 270, 0, 80, 80)
  faded.name = 'Faded'
  faded.sketchFade = defaultSketchFade()
  faded.autoCorners = true
  const frame = node('frame', 0, 120, 220, 100)
  frame.name = 'Mask chain'
  frame.fills = []
  const mask = node('rectangle', 0, 0, 60, 60)
  mask.mask = true
  mask.maskType = 'alpha'
  mask.fills = [paint('#000000')]
  const after = node('rectangle', 70, 0, 60, 60)
  after.name = 'Break'
  after.maskChain = 'break'
  after.fills = [paint('#ffffff')]
  frame.children = [mask.id, after.id]
  doc.nodes = Object.fromEntries([gradient, spread, mesh, faded, frame, mask, after].map(n => [n.id, n]))
  doc.pages[0].children = [gradient.id, spread.id, mesh.id, faded.id, frame.id]
  validateDocument(doc)

  expect(() => export_fig_report_json(JSON.stringify(doc), undefined, undefined)).toThrow(
    /gradient interpolation|spreadMethod|mesh paint|Fade|Ignore Underlying Mask/,
  )
  const [bytes, , , discarded] = figRelaxed(doc)
  expect(discarded).toEqual(expect.arrayContaining([
    'discarded-sketch-gradient-interpolation',
    'discarded-gradient-spread',
    'discarded-mesh-gradient',
    'discarded-sketch-fade',
    'discarded-mask-chain-break',
    'discarded-sketch-corners',
  ]))
  const reopened = importFig(bytes)
  validateDocument(reopened.document)
  const byName = (name: string) => Object.values(reopened.document.nodes).find(n => n.name === name)!
  expect(byName('Faded').sketchFade).toBeUndefined()
  expect(byName('Faded').autoCorners).toBeFalsy()
  expect(byName('Break').maskChain).toBeUndefined()
  expect(byName('RGB gradient').fills[0].colorInterpolation).toBeUndefined()
  expect(byName('Repeat spread').fills[0].spreadMethod ?? 'pad').toBe('pad')
  expect(byName('Mesh').fills[0].kind).toBe('solid')
})

test('#6106 relaxed .fig drops shared Sketch corners and unencodable component override styles', () => {
  const corners = blank('shared corners')
  corners.schemaVersion = 38
  const rect = node('rectangle', 0, 0, 80, 40)
  rect.name = 'Card'
  rect.fills = [paint('#ffffff')]
  rect.styleRefs = { fills: 'card-style' }
  corners.nodes[rect.id] = rect
  corners.pages[0].children = [rect.id]
  corners.designSystem = {
    ...emptySystem(),
    styles: {
      'card-style': {
        name: 'Card style',
        kind: 'paint',
        value: [paint('#ff0000')],
        strokes: [],
        effects: [],
        bindings: {},
        sketchCorners: { enabled: true, radii: [8, 8, 8, 8], style: 1, smoothing: 0.6, prefersConcentric: false },
      },
    },
  }
  validateDocument(corners)
  expect(() => export_fig_report_json(JSON.stringify(corners), undefined, undefined)).toThrow(/corner settings/)
  const [cornerBytes, , , cornerDiscarded] = figRelaxed(corners)
  expect(cornerDiscarded).toContain('discarded-sketch-corners')
  validateDocument(importFig(cornerBytes).document)

  const { doc, ids } = componentFixture()
  doc.schemaVersion = Math.max(doc.schemaVersion, 4) as DesignDocument['schemaVersion']
  const instance = doc.nodes[ids.a]
  instance.instance = {
    ...instance.instance!,
    overrides: { ...instance.instance!.overrides, '$root': { styleRefs: { fills: 'missing-card-style' } } },
  }
  expect(() => export_fig_report_json(JSON.stringify(doc), undefined, undefined)).toThrow(/component override .*fills style/)
  const [bytes, , , discarded] = figRelaxed(doc)
  expect(discarded).toContain('discarded-component-override-style')
  const reopened = importFig(bytes)
  validateDocument(reopened.document)
})

test('#6106 explicit .sketch discard mode exports clipping variant sets and drops proprietary features', () => {
  const doc = blank('6106 sketch discard')
  doc.schemaVersion = 43
  doc.colorManagement = defaultColorSettings()
  delete doc.rasterProfile
  const small = node('frame', 0, 0, 120, 60)
  small.name = 'Small'
  small.fills = [paint('#ff0000')]
  small.component = { variants: { Size: 'Small' }, properties: {} }
  const large = node('frame', 140, 0, 120, 60)
  large.name = 'Large'
  large.fills = [paint('#0000ff')]
  large.component = { variants: { Size: 'Large' }, properties: {} }
  const set = node('section', 0, 0, 280, 80)
  set.name = 'Button set'
  set.componentSet = true
  set.clip = true
  set.fills = []
  set.children = [small.id, large.id]
  const spatial = node('frame', 0, 140, 120, 80)
  spatial.name = 'Spatial'
  spatial.fills = [paint('#ffffff')]
  spatial.spatial = {
    pose: { rotateX: 12, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true },
  }
  const text = node('text', 0, 240, 140, 40)
  text.name = 'Path text'
  text.text = 'Hello'
  text.fontSize = 16
  text.textPath = {
    network: {
      fillRule: 'nonzero',
      vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 140, y: 0 }],
      edges: [{ id: 'e', from: 'a', to: 'b' }],
    },
    offset: 0,
    normal: 0,
    reverse: false,
  }
  const brush = node('vector', 160, 140, 40, 20)
  brush.name = 'Brush'
  brush.network = pathNetwork('M0 0L40 0')
  brush.fills = [paint('#426bdf')]
  brush.vectorBrush = defaultVectorBrush(pathNetwork('M-2 -1C-1 -3 1 -3 2 -1L2 1L-2 1Z'))
  const repeated = node('rectangle', 220, 140, 40, 40)
  repeated.name = 'Repeated'
  repeated.fills = [paint('#22aa44')]
  repeated.repeat = { count: 2, translation: { x: 10, y: 0 }, pivot: { x: 0, y: 0 }, rotation: 0, scale: { x: 1, y: 1 } }
  const luminance = node('rectangle', 280, 140, 40, 40)
  luminance.name = 'Luminance'
  luminance.mask = true
  luminance.maskType = 'luminance'
  luminance.fills = [paint('#000000')]
  const spread = node('rectangle', 340, 140, 40, 40)
  spread.name = 'Spread'
  spread.fills = [{
    ...paint('#ff0000', 'linear'),
    spreadMethod: 'reflect',
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  const hdr = node('rectangle', 400, 140, 40, 40)
  hdr.name = 'HDR'
  hdr.fills = [paint('color(rec2100-pq 0.5 0.5 0.5)')]
  const patternSource = node('rectangle', 460, 140, 20, 20)
  patternSource.name = 'PatternSource'
  patternSource.fills = [paint('#123456')]
  const pattern = node('rectangle', 460, 180, 40, 40)
  pattern.name = 'DynamicPattern'
  pattern.fills = [{ ...paint('#abcdef'), kind: 'pattern', sourceNodeId: patternSource.id }]
  doc.nodes = Object.fromEntries([
    small, large, set, spatial, text, brush, repeated, luminance, spread, hdr, patternSource, pattern,
  ].map(n => [n.id, n]))
  doc.pages[0].children = [set.id, spatial.id, text.id, brush.id, repeated.id, luminance.id, spread.id, hdr.id, patternSource.id, pattern.id]
  stampKeys(doc, small.id)
  stampKeys(doc, large.id)
  validateDocument(doc)

  expect(() => export_sketch_report_options_json(JSON.stringify(doc), '{}')).toThrow(/editable 3D effects/)
  const [bytes, notices] = export_sketch_report_options_json(
    JSON.stringify(doc),
    JSON.stringify({ discardProprietary: true }),
  ) as [Uint8Array, string[]]
  expect(notices).toEqual(expect.arrayContaining([
    'discarded-component-set-clip',
    'discarded-spatial-3d',
    'discarded-text-path',
    'discarded-vector-brush',
    'discarded-repeated-transforms',
    'discarded-luminance-mask',
    'discarded-gradient-spread',
    'discarded-color-clipped',
    'discarded-dynamic-pattern',
  ]))
  const reopened = parseDocumentJson<{ document: DesignDocument }>(import_sketch_json(bytes)).document
  validateDocument(reopened)
  const byName = (name: string) => Object.values(reopened.nodes).find(n => n.name === name)!
  expect(byName('Button set').clip).toBeFalsy()
  expect(byName('Spatial').spatial).toBeUndefined()
  expect(byName('Path text').textPath).toBeUndefined()
  expect(byName('Brush').vectorBrush).toBeUndefined()
  expect(byName('Repeated').repeat).toBeUndefined()
  expect(byName('Luminance').maskType).toBe('alpha')
  expect(byName('Spread').fills[0].spreadMethod ?? 'pad').toBe('pad')
  expect(byName('HDR').fills[0].color).not.toContain('rec2100-pq')
  expect(byName('DynamicPattern').fills[0].kind).toBe('solid')
})

test('#6106 real bootstrap5-ui-kit relaxed .fig export discards outline-mask and override style losses', () => {
  const fixture = readFileSync(new URL(
    '../../../testing/fixtures/sketch-public-20261105/free-sketch-bootstrap-ui-kit/free-sketch-bootstrap5-ui-kit.sketch',
    import.meta.url,
  ))
  const imported = parseDocumentJson<{ document: DesignDocument }>(import_sketch_json(fixture)).document
  expect(Object.keys(imported.nodes).length).toBeGreaterThan(1000)
  expect(() => export_fig_report_json(JSON.stringify(imported), undefined, undefined)).toThrow()
  const [bytes, , , discarded] = figRelaxed(imported)
  expect(bytes.byteLength).toBeGreaterThan(0)
  expect(discarded.length).toBeGreaterThan(0)
  const reopened = importFig(bytes)
  expect(reopened.document.pages.length).toBeGreaterThanOrEqual(1)
  validateDocument(reopened.document)
})

test('#6106 export refusal UI offers discard-and-continue and localizes lossy notices', () => {
  for (const raw of [
    'Sketch export cannot preserve the clipping component set on layer `n1` [sketch-refusal:clipping-component-set]',
    'Sketch export cannot preserve editable 3D effects [sketch-refusal:spatial-3d-effects]',
    'Sketch cannot preserve editable vector brush on layer `n1` [sketch-refusal:vector-brush]',
    'Sketch export cannot preserve gradient spreadMethod [sketch-refusal:gradient-spread-method]',
    'Sketch cannot preserve HDR color [sketch-refusal:hdr-color]',
  ]) {
    expect(sketchExportFallbackKind(raw), raw).toBe('discard')
  }
  expect(sketchExportFallbackKind('Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image')).toBeUndefined()
  expect(figExportDiscardableRefusal('unsupported: FIG export cannot preserve editable Sketch gradient interpolation')).toBe(true)
  expect(figExportDiscardableRefusal('unsupported: FIG cannot preserve component override $root.fills style')).toBe(true)
  expect(figExportReviewMessage('discarded-sketch-gradient-interpolation', false)).toContain('Sketch 渐变插值')
  expect(figExportReviewMessage('discarded-component-override-style', true)).toContain('component instance overrides')
  const choice = exportRefusalChoiceCopy('sketch', 'discard', 'en')
  expect(choice.confirmLabel).toContain('Discard')
  expect(choice.note).toContain('proprietary')
  for (const token of ['discarded-component-set-clip', 'discarded-spatial-3d', 'discarded-color-clipped']) {
    expect(sketchExportNoticeText(`Sketch: ${token}`, 'zh-CN')).not.toContain(token)
    expect(sketchExportNoticeText(token, 'en')).not.toContain(token)
  }
})

test('#6106 export allowance scales with the trusted working-memory budget', () => {
  const remembered = documentCapacity()
  if (remembered.memoryBytes < 512 * 1024 * 1024) return
  const policy = capacityFromMemory(512 * 1024 * 1024, 'test')
  expect(exportDocumentBytes(policy)).toBe(384 * 1024 * 1024)
  expect(exportDocumentBytes(policy)).toBeGreaterThan(323_284_869)
  expect(exportDocumentBytes(policy)).toBeGreaterThan(policy.documentBytes)
  expect(exportDocumentBytes(documentCapacity())).toBeGreaterThanOrEqual(documentCapacity().documentBytes)
})
