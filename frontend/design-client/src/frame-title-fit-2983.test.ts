import { expect, test } from 'vitest'
import { blank, node } from './model'
import { scene } from './geometry'
import { canvasOverlayCommands } from './canvas-overlay-commands'

function titles(uiMode: 'figma' | 'sketch') {
  const doc = blank('titles')
  const long = node('frame', 0, 0, 1440, 900)
  long.name = '02_E-Commerce_Product'
  const short = node('frame', 1600, 0, 1440, 900)
  short.name = 'A'
  doc.nodes[long.id] = long
  doc.nodes[short.id] = short
  doc.pages[0].children = [long.id, short.id]
  const entries = scene(doc, doc.pages[0].id)
  const labels = canvasOverlayCommands({
    document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
    selected: [], owners: [], frameTitles: entries,
    localSelection: null, selectionCorners: [], selectionBox: { x: 0, y: 0, width: 0, height: 0 },
    measurementTarget: null, zoom: 0.06, uiMode,
  }).commands.labels ?? []
  return Object.fromEntries(labels.filter(label => label.kind === 'frame-title').map(label => [label.owners?.at(-1), label.text]))
}

test('Sketch and Figma truncate an overview frame title to its own frame width (#2983)', () => {
  for (const mode of ['figma', 'sketch'] as const) {
    const labels = titles(mode)
    const texts = Object.values(labels) as string[]
    expect(texts).toContain('A')
    const long = texts.find(text => text.startsWith('02_'))
    expect(long, mode).toBeDefined()
    expect(long, mode).toMatch(/…$/)
    expect(long, mode).not.toBe('02_E-Commerce_Product')
  }
})
