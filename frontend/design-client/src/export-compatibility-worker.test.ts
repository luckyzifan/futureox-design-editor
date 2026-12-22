import { unzipSync, strFromU8 } from 'fflate'
import { parseDocumentJson } from './document-compact-json'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { blank, effect, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { sketchExportBakeableRefusal, sketchExportNoticeText } from './sketch-export-failure-text'
import { figExportDiscardableRefusal } from './fig-export-failure-text'

// Run the actual worker handler and WASM with a local message port stand-in.
const worker = { postMessage: vi.fn(), onmessage: undefined as undefined | ((event: MessageEvent) => Promise<void>) }
beforeAll(async () => {
  vi.stubGlobal('self', worker)
  await import('./import-worker')
})
afterAll(() => vi.unstubAllGlobals())

function fixture(layer: DesignNode) {
  const doc = blank()
  doc.schemaVersion = 38
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  return doc
}
async function send(format: string, document: DesignDocument) {
  worker.postMessage.mockClear()
  await worker.onmessage!({ data: { format, document } } as MessageEvent)
  expect(worker.postMessage).toHaveBeenCalledOnce()
  return worker.postMessage.mock.calls[0][0]
}

test.each(['diamond', 'linear', 'radial', 'angular'] as const)('Sketch report for %s uses the real encoder (#3708)', async kind => {
  const rect = node('rectangle')
  rect.fills = [{ ...paint('#ff0000', kind), stops: [{ color: '#ff0000', offset: 0 }, { color: '#0000ff', offset: 1 }] }]
  const doc = fixture(rect)
  const result = await send('sketch-export-report', doc)
  expect(result.error).toBeUndefined()
  expect(result.bytes).toBeInstanceOf(ArrayBuffer)
  const notices = result.notices.map((n: string) => sketchExportNoticeText(n, 'zh-CN'))
  expect(notices.some((n: string) => n.includes('菱形渐变已近似为径向'))).toBe(kind === 'diamond')
  expect(parseDocumentJson(import_sketch_json(new Uint8Array(result.bytes))).document.pages).toHaveLength(1)
})

test.each(['arc', 'rounded', 'scaled', 'independent'])('Sketch refuses %s until an explicit conversion is requested', async kind => {
  const layer = node(kind === 'independent' ? 'vector' : kind === 'scaled' ? 'rectangle' : 'ellipse', 0, 0, 40, 40)
  if (kind === 'arc') layer.arc = { startAngle: 0.118, sweepAngle: -4.126, innerRadius: 0 }
  if (kind === 'rounded') {
    layer.arc = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0 }
    layer.cornerRadius = 2.48
  }
  if (kind === 'scaled') layer.transform = [1.6, 0, 0, 1.2, 4, 5]
  if (kind === 'independent') {
    delete layer.network
    layer.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [{ move: [0, 0] }, { line: [40, 0] }, { line: [40, 40] }, { line: [0, 40] }, 'close'],
      stroke: [{ move: [5, 5] }, { line: [35, 5] }, 'close'],
    }
    layer.strokes = [stroke()]
  }
  const doc = fixture(layer)
  const before = JSON.stringify(doc)
  const strict = await send('sketch-export-report', doc)
  expect(strict.bytes).toBeUndefined()
  expect(sketchExportBakeableRefusal(strict.error), strict.error).toBe(true)
  const copy = await send('sketch-export-baked', doc)
  expect(copy.error).toBeUndefined()
  expect(copy.baked).toBeGreaterThan(0)
  expect(parseDocumentJson(import_sketch_json(new Uint8Array(copy.bytes))).document.pages).toHaveLength(1)
  expect(JSON.stringify(doc)).toEqual(before)
})

test('FIG copy reports all discarded effect kinds and preserves source bytes', async () => {
  const layer = node('rectangle')
  layer.effects = [effect('motion-blur'), effect('zoom-blur')]
  const doc = fixture(layer)
  const before = JSON.stringify(doc)
  const strict = await send('fig-export', doc)
  expect(strict.bytes).toBeUndefined()
  expect(figExportDiscardableRefusal(strict.error), strict.error).toBe(true)
  const copy = await send('fig-export-relaxed', doc)
  expect(copy.error).toBeUndefined()
  expect(copy.discardedFeatures).toEqual(['discarded-motion-blur-effect', 'discarded-zoom-blur-effect'])
  const restored = importFig(new Uint8Array(copy.bytes)).document
  expect(Object.values(restored.nodes)[0].effects).toEqual([])
  expect(JSON.stringify(doc)).toEqual(before)
})

test.each(['fig-export', 'fig-export-relaxed'] as const)('%s keeps the first-page thumbnail above 1024 nodes (#5143)', async format => {
  const doc = blank('Large FIG preview')
  doc.schemaVersion = 38
  for (let index = 0; index < 1100; index++) {
    const layer = node('rectangle', (index % 40) * 5, Math.floor(index / 40) * 5, 4, 4)
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  const result = await send(format, doc)
  expect(result.error).toBeUndefined()
  const archive = unzipSync(new Uint8Array(result.bytes))
  const meta = JSON.parse(strFromU8(archive['meta.json']))
  expect(meta.thumbnail_source).toBe('first-page')
  const thumbnail = archive['thumbnail.png']
  expect(thumbnail).toBeDefined()
  const png = new DataView(thumbnail.buffer, thumbnail.byteOffset, thumbnail.byteLength)
  expect(png.getUint32(0)).toBe(0x89504e47)
  expect(png.getUint32(16)).toBeGreaterThan(32)
})

test('one file-worker job publishes complete sibling files with notices and rejects relaxed FIG conversion', async () => {
  const layer = node('rectangle', 4, 2, 48, 36)
  const document = fixture(layer)
  const job = { document, params: { formats: ['fd', 'sketch', 'fig'] }, context: { session: 9, revision: 12 } }
  const execute = async () => {
    worker.postMessage.mockClear()
    if (!worker.onmessage) throw Error('Worker handler not installed')
    await worker.onmessage({ data: { format: 'editable-files', job } } as MessageEvent)
    expect(worker.postMessage).toHaveBeenCalledOnce()
    return worker.postMessage.mock.calls[0][0]
  }
  const result = await execute()
  expect(result).toMatchObject({ result: { format: 'futureox.design-files.v1', session: 9, revision: 12, files: [
    { filename: 'design.fd' }, { filename: 'design.sketch' }, { filename: 'design.fig' },
  ] } })
  layer.fills = [{ ...paint('#ff0000', 'diamond'), stops: [{ color: '#ff0000', offset: 0 }, { color: '#0000ff', offset: 1 }] }]
  job.params.formats = ['sketch']
  const sketch = await execute()
  expect(sketch.result.files[0].warnings.some((warning: { message: string }) => sketchExportNoticeText(warning.message, 'zh-CN').includes('菱形渐变已近似为径向'))).toBe(true)
  job.params.formats = ['fd', 'fig']
  layer.fills = [paint('#ffffff')]
  layer.effects = [effect('motion-blur'), effect('zoom-blur')]
  const failed = await execute()
  expect(failed.failure.code).toBe('unsupported_fidelity')
  expect(failed.result).toBeUndefined()
})
