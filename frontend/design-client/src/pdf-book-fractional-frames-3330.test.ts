import { expect, test } from 'vitest'
import { rotate, translate, multiply } from './commands/affine'
import { collectExportablePdfFrames, exportFramesToPdfBook } from './export-frames-pdf'
import { kernelExportPlan } from './kernel/picking'
import { blank, node, paint, type DesignDocument, type DesignNode } from './model'

const DEG = Math.PI / 180

function namedFrame(name: string, x: number, y: number, width: number, height: number) {
  const frame = node('frame', x, y, width, height)
  frame.name = name
  frame.fills = [paint('#f0f0f0')]
  return frame
}

function docWith(nodes: DesignNode[], pageChildren = nodes.map(entry => entry.id)) {
  const doc = blank('fractional PDF book')
  doc.nodes = Object.fromEntries(nodes.map(entry => [entry.id, entry]))
  doc.pages[0].children = pageChildren
  return doc
}

function pdfText(bytes: Uint8Array) {
  return new TextDecoder('latin1').decode(bytes)
}

test('#3330: the frame book keeps fractional physical point sizes for the MediaBox', async () => {
  const a = namedFrame('A', 17, -9, 100.4, 50.4)
  const b = namedFrame('B', 200, 40, 45, 32)
  const doc = docWith([a, b])
  const frames = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, order: 'layer-order' })
  expect(frames.map(frame => [frame.name, frame.width, frame.height, frame.blocked])).toEqual([
    ['A', 100.4, 50.4, undefined],
    ['B', 45, 32, undefined],
  ])
  expect(frames[0].width).not.toBe(Math.round(100.4))
  expect(frames[0].height).not.toBe(Math.round(50.4))

  const book = await exportFramesToPdfBook(doc, {
    frameIds: [a.id, b.id],
    pageId: doc.pages[0].id,
    order: 'layer-order',
  })
  expect([book.pageCount, book.vectorCount, book.rasterFallbackCount]).toEqual([2, 2, 0])
  const text = pdfText(new Uint8Array(await book.blob.arrayBuffer()))
  expect(text).toContain('/Kids [3 0 R 5 0 R] /Count 2')
  expect(text).toContain('/MediaBox [0 0 100.4 50.4]')
  expect(text).toContain('/MediaBox [0 0 45 32]')
  expect(text.match(/\/Subtype \/Image\b/g) ?? []).toHaveLength(0)
})

test.each([
  [100.4, 50.4],
  [100.49, 50.51],
  [123.375, 76.25],
])('#3330: representable fractional frame %s×%s pt keeps its MediaBox', async (width, height) => {
  const frame = namedFrame('A', 17, -9, width, height)
  const doc = docWith([frame])
  const [entry] = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id })
  expect([entry.width, entry.height]).toEqual([width, height])
  expect(entry.blocked).toBeUndefined()
  const book = await exportFramesToPdfBook(doc, { frameIds: [frame.id], pageId: doc.pages[0].id })
  expect(book.vectorCount).toBe(1)
  const text = pdfText(new Uint8Array(await book.blob.arrayBuffer()))
  expect(text).toContain(`/MediaBox [0 0 ${width} ${height}]`)
})

test('#3330: bounds apply to the unrounded physical size instead of a rounded surrogate', async () => {
  const one = namedFrame('One', 0, 0, 1, 14400)
  const tooSmall = namedFrame('Too small', 0, 0, 0.8, 50)
  const tooLarge = namedFrame('Too large', 0, 0, 14400.49, 80)
  const doc = docWith([one, tooSmall, tooLarge])
  const frames = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, order: 'layer-order' })
  expect(frames.map(frame => [frame.name, frame.width, frame.height, frame.blocked])).toEqual([
    ['One', 1, 14400, undefined],
    ['Too small', 0.8, 50, 'bounds'],
    ['Too large', 14400.49, 80, 'bounds'],
  ])
  await expect(
    exportFramesToPdfBook(doc, { frameIds: [tooSmall.id], pageId: doc.pages[0].id }),
  ).rejects.toThrow(/0\.8×50 pt.*1–14400 pt/)
  await expect(
    exportFramesToPdfBook(doc, { frameIds: [tooLarge.id], pageId: doc.pages[0].id }),
  ).rejects.toThrow(/14400\.49×80 pt.*1–14400 pt/)
})

test('#3330: raster fallback pixel planning stays integral independently of the physical MediaBox', () => {
  const plan = kernelExportPlan({ x: 17, y: -9, width: 100.4, height: 50.4 }, 2)
  expect([plan.width, plan.height]).toEqual([201, 101])
})

test('#3330: a rotated frame keeps its fractional local viewport in the book MediaBox', async () => {
  const frame = namedFrame('Rotated', 0, 0, 100.4, 50.4)
  frame.transform = multiply(translate(17, -9), rotate(31 * DEG))
  const chip = node('rectangle', 5, 5, 20, 10)
  chip.fills = [paint('#e11d48')]
  frame.children = [chip.id]
  const doc: DesignDocument = docWith([frame, chip], [frame.id])
  const [entry] = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id })
  expect(entry.rotated).toBe(true)
  expect(entry.width).toBeCloseTo(100.4, 10)
  expect(entry.height).toBeCloseTo(50.4, 10)
  expect(entry.width).not.toBe(100)
  const book = await exportFramesToPdfBook(doc, { frameIds: [frame.id], pageId: doc.pages[0].id })
  expect(book.vectorCount).toBe(1)
  const text = pdfText(new Uint8Array(await book.blob.arrayBuffer()))
  const media = text.match(/\/MediaBox \[([^\]]+)\]/)?.[1] ?? ''
  expect(media).toBe(`0 0 ${Number(entry.width.toFixed(4))} ${Number(entry.height.toFixed(4))}`)
})
