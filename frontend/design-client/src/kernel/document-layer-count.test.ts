import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { blank, node } from '../model'
import { documentLayerCount } from './document-layer-count'

test('the status layer count follows the active page, not a cache-hit render stat (#2995)', () => {
  const doc = blank('layers')
  const frame = node('frame', 0, 0, 512, 512)
  frame.children = []
  const child = node('rectangle', 10, 10, 40, 40)
  const otherPageNode = node('ellipse', 0, 0, 20, 20)
  const second = node('frame', 600, 0, 200, 200)
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.nodes[second.id] = second
  doc.nodes[otherPageNode.id] = otherPageNode
  frame.children = [child.id]
  doc.pages[0].children = [frame.id, second.id]
  doc.pages.push({ id: 'other', name: 'Other', background: '#ffffff', children: [otherPageNode.id] })
  expect(documentLayerCount(doc, doc.pages[0].id)).toBe(3)
  expect(documentLayerCount(doc, 'other')).toBe(1)
  expect(documentLayerCount(doc, 'missing')).toBe(3)
  expect(documentLayerCount({ ...doc, pages: [] }, 'missing')).toBe(0)
})

test('the kernel status reads the document count instead of the frame paint stat', () => {
  const surface = readFileSync(new URL('./Surface.tsx', import.meta.url), 'utf8')
  expect(surface).toContain('documentLayerCount(request.document, request.options.pageId)')
  expect(surface).not.toContain('${result.stats.nodes} 图层')
})
