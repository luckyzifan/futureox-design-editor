import { expect, test } from 'vitest'
import { svgSource } from './export'
import { blank, node, paint } from './model'

function unfilledSectionFixture() {
  const doc = blank('Section SVG bounds')
  const page = doc.pages[0]
  const section = node('section', 0, 0, 160, 120)
  section.fills = []
  section.strokes = []
  const child = node('rectangle', 35, 25, 40, 29)
  child.fills = [paint('#e11d48')]
  section.children = [child.id]
  const neighbor = node('rectangle', 0, 0, 20, 20)
  neighbor.fills = [paint('#16a34a')]
  doc.nodes = { [section.id]: section, [child.id]: child, [neighbor.id]: neighbor }
  page.children = [section.id, neighbor.id]
  return { doc, page, section, child }
}

test('selection SVG of an unfilled section trims to its visible content (#3738)', () => {
  const { doc, page, section, child } = unfilledSectionFixture()
  const unfilled = svgSource(doc, page.id, { kind: 'selection', nodeIds: [section.id] })
  expect(unfilled.box).toEqual({ x: 35, y: 25, width: 40, height: 29 })
  expect(unfilled.source).toMatch(/width="40" height="29"/)
  expect(unfilled.source).toContain('viewBox="0 0 40 29"')
  expect(unfilled.source).toContain('translate(-35 -25)')
  expect(unfilled.source).toContain('#e11d48')
  expect(unfilled.source).not.toContain('#16a34a')
  // Selecting the visible child directly is the existing equivalent viewport.
  const direct = svgSource(doc, page.id, { kind: 'selection', nodeIds: [child.id] })
  expect(direct.box).toEqual(unfilled.box)
})

test('filled sections keep their authored block viewport (#3738)', () => {
  for (const opacity of [1, 0.5]) {
    const { doc, page, section } = unfilledSectionFixture()
    const fill = paint('#ffffff')
    fill.opacity = opacity
    section.fills = [fill]
    const { box, source } = svgSource(doc, page.id, { kind: 'selection', nodeIds: [section.id] })
    expect(box).toEqual({ x: 0, y: 0, width: 160, height: 120 })
    expect(source).toContain('viewBox="0 0 160 120"')
  }
})

test('nested unfilled sections trim through to visible content (#3738)', () => {
  const { doc, page, section, child } = unfilledSectionFixture()
  const inner = node('section', 10, 10, 100, 80)
  inner.fills = []
  inner.strokes = []
  section.children = [inner.id]
  inner.children = [child.id]
  child.transform[4] = 25
  child.transform[5] = 15
  doc.nodes[inner.id] = inner
  const { box } = svgSource(doc, page.id, { kind: 'selection', nodeIds: [section.id] })
  expect(box).toEqual({ x: 35, y: 25, width: 40, height: 29 })
})

test('an empty unfilled section falls back to its authored block (#3738)', () => {
  const { doc, page, section } = unfilledSectionFixture()
  section.children = []
  const { box } = svgSource(doc, page.id, { kind: 'selection', nodeIds: [section.id] })
  expect(box).toEqual({ x: 0, y: 0, width: 160, height: 120 })
})
