import { expect, test } from 'vitest'
import { exportPdfVector } from './export'
import { pdfVectorIssues } from './export-metadata'
import { blank, node, paint } from './model'

test('#3325: plain group opacity exports one isolated transparency group for overlapping children', async () => {
  const doc = blank('Group opacity PDF')
  const page = doc.pages[0]
  const bg = node('rectangle', 0, 0, 84, 80)
  bg.fills = [paint('#f0f0f0')]
  const group = node('group', 0, 0, 84, 80)
  group.opacity = 0.5
  group.blend = 'normal'
  const a = node('rectangle', 10, 12, 32, 29)
  a.opacity = 0.75
  a.fills = [paint('#eb1f32')]
  const b = node('rectangle', 25, 23, 34, 31)
  b.opacity = 0.65
  b.fills = [paint('#2051e1')]
  b.fills[0].opacity = 0.8
  group.children = [a.id, b.id]
  doc.nodes = { [bg.id]: bg, [group.id]: group, [a.id]: a, [b.id]: b }
  page.children = [bg.id, group.id]

  const target = { kind: 'selection' as const, nodeIds: [bg.id, group.id] }
  expect(pdfVectorIssues(doc, page.id, target)).toEqual([])
  const asset = await exportPdfVector(doc, page.id, target)
  expect(asset.vector).toBe(true)
  expect(asset.fallback).toBeUndefined()
  expect([asset.width, asset.height]).toEqual([84, 80])
  const rects = new TextDecoder('latin1').decode(new Uint8Array(await asset.blob.arrayBuffer()))
  expect(rects).toContain('/ca 0.44 /CA 0.44')
  expect(rects).toContain('25 23 17 18 re f')
  expect(rects).not.toContain('/Subtype /Image')

  b.kind = 'ellipse'
  const curved = await exportPdfVector(doc, page.id, target)
  expect(curved.vector).toBe(true)
  const text = new TextDecoder('latin1').decode(new Uint8Array(await curved.blob.arrayBuffer()))
  expect(text.match(/\/Subtype \/Image\b/g) ?? []).toHaveLength(0)
  expect(text).toContain('/Subtype /Form')
  expect(text).toContain('/Group << /S /Transparency')
  expect(text).toContain('/ca 0.5 /CA 0.5 /BM /Normal')
  expect(text).toContain('/ca 0.75 /CA 0.75 /BM /Normal')
  expect(text).toContain('/ca 0.52 /CA 0.52 /BM /Normal')
  expect(text).not.toContain('/ca 0.375')
  expect(text).not.toContain('/ca 0.26')
  const start = text.indexOf('stream\n')
  const end = text.indexOf('\nendstream', start)
  const content = text.slice(start + 'stream\n'.length, end)
  expect(content).toContain(' gs /Layer')
  expect(content).toContain(' Do')
  expect(content.match(/\bq\b/g)?.length).toBe(content.match(/\bQ\b/g)?.length)
})
