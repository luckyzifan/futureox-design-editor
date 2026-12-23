import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, validateDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { setLayoutProperties } from './layout-properties'

const W = 33.44486618041992
const H3 = 19.43405914306641
const H4 = 29.434059143066406

afterEach(() => interfacePreference.reset())

function vectorRect(name: string, height: number, flipped: boolean) {
  const n = node('vector', 0, 0, W, height)
  n.name = name
  n.transform = flipped ? [-1, 0, 0, 1, W, 0] : [1, 0, 0, 1, 0, 0]
  n.strokes = []
  n.vectorGeometry = {
    fillRule: 'nonzero',
    fill: [
      { move: [0, 0] },
      { line: [W, 0] },
      { line: [W, height] },
      { line: [0, height] },
      'close',
    ],
  }
  return n
}

function fixture() {
  const doc = blank('117')
  doc.schemaVersion = 16
  const frame = node('frame', 0, 0, 80, H4)
  frame.name = '自动布局'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 499, lineGap: 12, padding: [0, 0, 0, 0], wrap: false }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug' }
  const rect3 = vectorRect('矩形 3', H3, false)
  const rect4 = vectorRect('矩形 4', H4, true)
  rect4.sizing = { ...defaultSizing(), height: 'fill', minHeight: 0.01 }
  frame.children = [rect3.id, rect4.id]
  doc.nodes = { [frame.id]: frame, [rect3.id]: rect3, [rect4.id]: rect4 }
  doc.pages[0].children = [frame.id]
  validateDocument(doc)
  return { doc, frame, rect3, rect4 }
}

const left = (n: DesignNode) => n.transform[4] + Math.min(0, n.transform[0] * n.width + n.transform[2] * n.height)
const top = (n: DesignNode) => n.transform[5] + Math.min(0, n.transform[1] * n.width + n.transform[3] * n.height)

test('#5671 enabling wrap keeps fill-height child at its current height and grows hug frame across both lines', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, frame, rect3, rect4 } = fixture()
  const editor = new Editor(doc)
  try {
    expect(editor.state.doc.nodes[frame.id].height).toBeCloseTo(H4, 9)
    expect(editor.state.doc.nodes[rect4.id].height).toBeCloseTo(H4, 9)

    editor.updateProperties([frame.id], target => {
      setLayoutProperties(target, { wrap: true }, false)
    })
    const next = editor.state.doc
    expect(next.nodes[frame.id].layout).toMatchObject({
      mode: 'horizontal', wrap: true, gap: 499, lineGap: 12, padding: [0, 0, 0, 0],
    })
    expect(next.nodes[frame.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
    expect(next.nodes[frame.id].width).toBeCloseTo(80, 9)
    expect(next.nodes[frame.id].height).toBeCloseTo(H3 + 12 + H4, 9)
    expect(next.nodes[rect3.id]).toMatchObject({ width: W, transform: [1, 0, 0, 1, 0, 0] })
    expect(next.nodes[rect3.id].height).toBeCloseTo(H3, 9)

    const r4 = next.nodes[rect4.id]
    expect(r4.sizing).toMatchObject({ width: 'fixed', height: 'fill', minHeight: 0.01 })
    expect(r4.height).toBeCloseTo(H4, 9)
    expect(r4.transform.slice(0, 4)).toEqual([-1, 0, 0, 1])
    expect(left(r4)).toBeCloseTo(0, 9)
    expect(top(r4)).toBeCloseTo(H3 + 12, 9)

    editor.undo()
    expect(editor.state.doc.nodes[frame.id].layout?.wrap).toBe(false)
    expect(editor.state.doc.nodes[frame.id].height).toBeCloseTo(H4, 9)
    expect(editor.state.doc.nodes[rect4.id].height).toBeCloseTo(H4, 9)
  } finally {
    editor.dispose()
  }
})
