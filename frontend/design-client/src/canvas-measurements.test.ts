import { expect, test } from 'vitest'
import { blank, node } from './model'
import { altMeasurementTarget, anchorPlacementBox, diagramFromLines, DISTANCE_PILL_BASELINE_LEAD, DISTANCE_PILL_EXTRA_HEIGHT, DISTANCE_PILL_FONT_SIZE, DISTANCE_PILL_GAP, DISTANCE_PILL_PAD_X, findCommonMeasurementFrame, guidePositionReadout, guideSpacingAvailable, measureAnchors, measureBounds, measureGuideSpacing, measurementHoverTarget, measureToGuide, measurementLabel, measurementTicks, readoutAtPoint, selectionChromeChipWidth, spacingDiagram, spacingInteraction, SPACING_RED } from './canvas-measurements'
test('nested layer measurements report all four exact margins', () => {
  const outer = { x: 10, y: 20, width: 300, height: 200 }, inner = { x: 40, y: 65, width: 50, height: 60 }
  expect(measureBounds(inner, outer).map(item => item.distance)).toEqual([30, 220, 45, 95])
  expect(measureBounds(outer, inner)).toEqual(measureBounds(inner, outer))
  expect(measureBounds(inner, outer).map(item => item.axis)).toEqual(['horizontal', 'horizontal', 'vertical', 'vertical'])
})
test('separate layers measure edge gaps without counting shape widths', () => {
  const selection = { x: 0, y: 0, width: 100, height: 50 }, target = { x: 120, y: 60, width: 80, height: 40 }
  const lines = measureBounds(selection, target)
  expect(lines.map(item => item.distance)).toEqual([20, 10])
  expect(lines[0]).toMatchObject({ from: { x: 100, y: 50 }, to: { x: 120, y: 50 }, axis: 'horizontal' })
  expect(lines[1]).toMatchObject({ from: { x: 100, y: 50 }, to: { x: 100, y: 60 }, axis: 'vertical' })
})
test('a shared perpendicular span centers the gap and omits the overlapping axis', () => {
  const selection = { x: 0, y: 0, width: 100, height: 50 }, target = { x: 130, y: 10, width: 40, height: 20 }
  const lines = measureBounds(selection, target)
  expect(lines).toEqual([{ from: { x: 100, y: 20 }, to: { x: 130, y: 20 }, distance: 30, axis: 'horizontal' }])
})
test('partial overlap measures the four matching edges', () => {
  const selection = { x: 0, y: 0, width: 80, height: 40 }
  const target = { x: 40, y: 10, width: 80, height: 40 }
  expect(measureBounds(selection, target)).toEqual([
    { from: { x: 0, y: 25 }, to: { x: 40, y: 25 }, distance: 40, axis: 'horizontal' },
    { from: { x: 80, y: 25 }, to: { x: 120, y: 25 }, distance: 40, axis: 'horizontal' },
    { from: { x: 60, y: 0 }, to: { x: 60, y: 10 }, distance: 10, axis: 'vertical' },
    { from: { x: 60, y: 40 }, to: { x: 60, y: 50 }, distance: 10, axis: 'vertical' },
  ])
  const diagram = spacingDiagram(selection, target, 1)
  expect(diagram.pills.map(pill => pill.text).sort()).toEqual(['10', '10', '40', '40'])
  expect(diagram.lines.some(line => line.role === 'box')).toBe(true)
  expect(diagram.lines.filter(line => line.role === 'gap')).toHaveLength(4)
})
test('end ticks stay six CSS pixels and padding labels clear the line', () => {
  const line = measureBounds({ x: 0, y: 0, width: 10, height: 10 }, { x: 18, y: 0, width: 10, height: 10 })[0]
  expect(measurementTicks(line, 2)).toEqual([
    [{ x: 10, y: 5 - 1.5 }, { x: 10, y: 5 + 1.5 }],
    [{ x: 18, y: 5 - 1.5 }, { x: 18, y: 5 + 1.5 }],
  ])
  expect(measurementLabel(line, 2).offset).toEqual({ x: 0, y: -16 })
  expect(measurementLabel({ ...line, distance: 40 }, 2).offset).toEqual({ x: 0, y: -6 })
  const padding = { ...line, role: 'padding' as const }
  const below = DISTANCE_PILL_GAP + DISTANCE_PILL_FONT_SIZE + DISTANCE_PILL_BASELINE_LEAD
  expect(measurementLabel(padding, 2).offset).toEqual({ x: 0, y: below })
  const vertical = { from: { x: 0, y: 0 }, to: { x: 0, y: 40 }, distance: 40, axis: 'vertical' as const, role: 'padding' as const }
  const boxW = selectionChromeChipWidth('40', DISTANCE_PILL_FONT_SIZE) + DISTANCE_PILL_PAD_X * 2
  const boxH = DISTANCE_PILL_FONT_SIZE + DISTANCE_PILL_EXTRA_HEIGHT
  expect(measurementLabel(vertical, 1).offset).toEqual({
    x: DISTANCE_PILL_GAP + boxW / 2,
    y: DISTANCE_PILL_FONT_SIZE + DISTANCE_PILL_BASELINE_LEAD - boxH / 2,
  })
})
test('padding guides end on the box edges and their pills sit below or to the right', () => {
  const diagram = spacingDiagram({ x: 0, y: 0, width: 200, height: 160 }, { x: 40, y: 30, width: 50, height: 40 }, 1)
  const padding = diagram.lines.filter(line => line.role === 'padding')
  expect(padding).toHaveLength(4)
  expect(padding.every(line => line.tick === false)).toBe(true)
  const horizontal = diagram.pills.find(pill => pill.text === '40')
  const vertical = diagram.pills.find(pill => pill.text === '30')
  expect(horizontal?.offset.y).toBeGreaterThan(0)
  expect(horizontal?.offset.x).toBe(0)
  expect(vertical?.offset.x).toBeGreaterThan(0)
})
test('separated siblings show only the outer gap, not widths drawn through the shapes', () => {
  const diagram = spacingDiagram({ x: 0, y: 0, width: 100, height: 100 }, { x: 140, y: 0, width: 100, height: 100 }, 1)
  expect(diagram.pills.map(pill => pill.text)).toEqual(['40'])
  expect(diagram.lines).toEqual([{ from: { x: 100, y: 50 }, to: { x: 140, y: 50 }, distance: 40, axis: 'horizontal', tick: true, role: 'gap' }])
  const tight = spacingDiagram({ x: 0, y: 0, width: 48, height: 40 }, { x: 49, y: 0, width: 50, height: 40 }, 1)
  expect(tight.pills.map(pill => pill.text).sort()).toEqual(['1', '1'])
  expect(tight.lines.every(line => line.role === 'gap')).toBe(true)
  const stacked = spacingDiagram({ x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 140, width: 100, height: 100 }, 1)
  expect(stacked.pills.map(pill => pill.text)).toEqual(['40'])
  expect(stacked.lines.map(line => [line.role, line.axis])).toEqual([['gap', 'vertical']])
  const wide = spacingDiagram({ x: 0, y: 0, width: 20, height: 10 }, { x: 50, y: 0, width: 20, height: 10 }, 1)
  expect(wide.pills.filter(pill => pill.text === '30')).toHaveLength(1)
  expect(wide.lines.some(line => line.role === 'span' || line.role === 'box')).toBe(false)
})
test('touching siblings keep their outlines and emit zero spacing feedback (#5186)', () => {
  for (const [selection, target] of [
    [{ x: 0, y: 0, width: 100, height: 100 }, { x: 100, y: 0, width: 100, height: 100 }],
    [{ x: 0, y: 0, width: 100, height: 100 }, { x: 0, y: 100, width: 100, height: 100 }],
  ] as const) {
    const diagram = spacingDiagram(selection, target, 1)
    expect(diagram.lines.filter(line => line.role === 'box').length).toBeGreaterThan(0)
    expect(diagram.lines.find(line => line.role === 'gap')).toMatchObject({ distance: 0 })
    expect(diagram.pills.map(pill => pill.text)).toEqual(['0', '0'])
  }
})
test('Alt measures the hovered layer, not the selection, and stays off during drag or Space', () => {
  expect(SPACING_RED).toBe('#e05634')
  const selected = 'a', sibling = 'b'
  expect(altMeasurementTarget({
    alt: true, dragging: false, space: false, tool: 'select', selection: [selected], hover: sibling,
  })).toBe(sibling)
  expect(altMeasurementTarget({
    alt: true, dragging: false, space: false, tool: 'select', selection: [selected], hover: selected,
  })).toBeNull()
  expect(altMeasurementTarget({
    alt: false, dragging: false, space: false, tool: 'select', selection: [selected], hover: sibling,
  })).toBeNull()
  expect(altMeasurementTarget({
    alt: true, dragging: true, space: false, tool: 'select', selection: [selected], hover: sibling,
  })).toBeNull()
  expect(altMeasurementTarget({
    alt: true, dragging: false, space: true, tool: 'select', selection: [selected], hover: sibling,
  })).toBeNull()
  expect(altMeasurementTarget({
    alt: true, dragging: false, space: false, tool: 'hand', selection: [selected], hover: sibling,
  })).toBeNull()
  expect(altMeasurementTarget({
    alt: true, dragging: false, space: false, tool: 'select', selection: [], hover: sibling,
  })).toBeNull()
  expect(altMeasurementTarget({
    alt: false, inspect: true, dragging: false, space: false, tool: 'select', selection: [selected], hover: sibling,
  })).toBe(sibling)
  expect(altMeasurementTarget({
    alt: false, inspect: true, dragging: true, space: false, tool: 'select', selection: [selected], hover: sibling,
  })).toBeNull()
})
test('a ruler guide is one gap outside the box and both sides when it crosses', () => {
  const box = { x: 0, y: 10, width: 40, height: 20 }
  expect(measureToGuide(box, { axis: 'x', position: 70 }).map(item => item.distance)).toEqual([30])
  expect(measureToGuide(box, { axis: 'x', position: 16 }).map(item => item.distance)).toEqual([16, 24])
  expect(measureToGuide(box, { axis: 'y', position: 4 })[0]).toMatchObject({ from: { x: 20, y: 4 }, to: { x: 20, y: 10 }, axis: 'vertical' })
  expect(measureGuideSpacing(box, { axis: 'x', position: 70 }).map(item => item.distance)).toEqual([30])
  expect(measureGuideSpacing(box, { axis: 'y', position: 4 })[0]).toMatchObject({ from: { x: 20, y: 4 }, to: { x: 20, y: 10 }, axis: 'vertical' })
})
test('a tilted guide uses the same perpendicular gap as an axis-aligned guide', () => {
  const box = { x: 0, y: 10, width: 40, height: 20 }
  const vertical = measureGuideSpacing(box, { axis: null, position: 0, from: { x: 70, y: 0 }, to: { x: 70, y: 8 } })
  expect(vertical.map(item => item.distance)).toEqual([30])
  expect(vertical[0].from.y).toBeCloseTo(20, 8)
  expect(vertical[0].to.y).toBeCloseTo(20, 8)
  const crossing = measureGuideSpacing(box, { axis: null, position: 0, from: { x: 16, y: -4 }, to: { x: 16, y: 4 } })
  expect(crossing.map(item => item.distance).sort((a, b) => a - b)).toEqual([16, 24])
  const above = measureGuideSpacing(box, { axis: null, position: 0, from: { x: 0, y: 4 }, to: { x: 12, y: 4 } })
  expect(above[0]).toMatchObject({ from: { x: 20, y: 4 }, to: { x: 20, y: 10 }, axis: 'vertical' })
  const edge = measureGuideSpacing(box, { axis: null, position: 0, from: { x: 0, y: 0 }, to: { x: 0, y: 5 } })
  expect(edge.map(item => item.distance)).toEqual(measureToGuide(box, { axis: 'x', position: 0 }).map(item => item.distance))
  // Box [80,120]x[0,20] to line x+y=0: closest corner is (80,0) at 80/sqrt(2) = 40*sqrt(2) (#4944).
  const tilted = measureGuideSpacing({ x: 80, y: 0, width: 40, height: 20 }, { axis: null, position: 0, from: { x: 0, y: 0 }, to: { x: -1, y: 1 } })
  expect(tilted).toHaveLength(1)
  expect(tilted[0].distance).toBeCloseTo(40 * Math.SQRT2, 8)
  expect(tilted[0]).toMatchObject({ tick: false, role: 'gap' })
  // Corner-touching 45° guide through (0,10) has 0 outside gap and splits only into interior support extent (#4944).
  const cornerTouch = measureGuideSpacing({ x: 0, y: 10, width: 40, height: 20 }, { axis: null, position: 0, from: { x: 0, y: 10 }, to: { x: -1, y: 11 } })
  expect(cornerTouch).toHaveLength(1)
  expect(cornerTouch[0].distance).toBeCloseTo(30 * Math.SQRT2, 8)
  // Box [0,40]x[10,30] split through center (20,20) by x-y=0: farthest corners (40,10) & (0,30) at 15*sqrt(2).
  const through = measureGuideSpacing(box, { axis: null, position: 0, from: { x: 20, y: 20 }, to: { x: 21, y: 21 } })
  expect(through).toHaveLength(2)
  expect(through[0].distance).toBeCloseTo(15 * Math.SQRT2, 8)
  expect(through[1].distance).toBeCloseTo(15 * Math.SQRT2, 8)
  expect(measureGuideSpacing(box, { axis: null, position: 0, from: { x: 1, y: 1 }, to: { x: 1, y: 1 } })).toEqual([])
  expect(measureGuideSpacing({ x: Number.NaN, y: 0, width: 1, height: 1 }, { axis: null, position: 0, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } })).toEqual([])
  expect(guideSpacingAvailable(null)).toBe(false)
  expect(guideSpacingAvailable({ axis: 'y', from: { x: 0, y: 4 }, to: { x: 0, y: 4 } })).toBe(true)
  expect(guideSpacingAvailable({ axis: null, from: { x: 1, y: 1 }, to: { x: 1, y: 1 } })).toBe(false)
  expect(guideSpacingAvailable({ axis: null, from: { x: 0, y: 0 }, to: { x: -1, y: 1 } })).toBe(true)
})
test('two guides report axis positions and no spacing line', () => {
  expect(guidePositionReadout([120, 340.5], { x: 10, y: 20 }).map(pill => pill.text)).toEqual(['120', '340.5'])
})
test('vector anchors measure both axes, and a new point previews a dashed box', () => {
  expect(measureAnchors({ x: 0, y: 0 }, { x: 30, y: 12 }).map(item => [item.distance, item.axis])).toEqual([[30, 'horizontal'], [12, 'vertical']])
  expect(measureAnchors({ x: 0, y: 4 }, { x: 8, y: 4 })).toHaveLength(1)
  const placed = anchorPlacementBox({ x: 0, y: 0 }, { x: 20, y: 10 })
  expect(placed.lines.every(line => line.dash && line.role === 'box')).toBe(true)
  expect(placed.pills.map(pill => pill.text).sort()).toEqual(['10', '20'])
  expect(diagramFromLines(measureAnchors({ x: 0, y: 0 }, { x: 8, y: 0 }), 1).pills.map(pill => pill.text)).toEqual(['8'])
})
test('Dev Mode hover, keyboard pick, guides, and anchors choose one measurement', () => {
  const base = {
    tool: 'select', alt: false, inspect: false, dragging: false, space: false, selection: ['a'],
    hover: 'b', pick: null, guideHover: false, guideMeasurable: false, guidePair: false,
    vectorAnchor: false, vectorPlace: false,
  }
  expect(spacingInteraction(base)).toBeNull()
  expect(spacingInteraction({ ...base, inspect: true })).toEqual({ kind: 'layers', id: 'b' })
  expect(spacingInteraction({ ...base, alt: true, pick: 'c' })).toEqual({ kind: 'layers', id: 'c' })
  expect(spacingInteraction({ ...base, alt: true, pick: 'a' })).toEqual({ kind: 'layers', id: 'b' })
  expect(spacingInteraction({ ...base, alt: true, guideHover: true, guideMeasurable: true })).toEqual({ kind: 'guide' })
  expect(spacingInteraction({ ...base, guidePair: true })).toEqual({ kind: 'guide-positions' })
  expect(spacingInteraction({ ...base, inspect: true, guideHover: true })).toBeNull()
  expect(spacingInteraction({ ...base, tool: 'vector', alt: true, vectorAnchor: true })).toEqual({ kind: 'anchors' })
  expect(spacingInteraction({ ...base, tool: 'vector', alt: true, vectorPlace: true })).toEqual({ kind: 'anchor-place' })
  expect(spacingInteraction({ ...base, tool: 'vector', alt: true, vectorAnchor: true, vectorPlace: true })).toEqual({ kind: 'anchors' })
  expect(spacingInteraction({ ...base, alt: true, dragging: true, guidePair: true })).toBeNull()
})
test('Space repeats the measurement under the pointer and ignores the box outline', () => {
  const lines = spacingDiagram({ x: 0, y: 0, width: 20, height: 10 }, { x: 50, y: 0, width: 20, height: 10 }, 1).lines
  const gap = lines.find(line => line.role === 'gap')!
  expect(readoutAtPoint(lines, [], { x: (gap.from.x + gap.to.x) / 2, y: gap.from.y }, 1)).toBe('30')
  const edge = spacingDiagram({ x: 0, y: 0, width: 200, height: 160 }, { x: 40, y: 30, width: 50, height: 40 }, 1).lines.find(line => line.role === 'box')!
  expect(readoutAtPoint([edge], [], { x: (edge.from.x + edge.to.x) / 2, y: edge.from.y }, 1)).toBeNull()
  expect(readoutAtPoint([], [{ text: '120', anchor: { x: 4, y: 4 }, offset: { x: 0, y: 0 } }], { x: 4, y: 4 }, 1)).toBe('120')
})

test('Option over a selected frame measures the hovered child against it (#2626)', () => {
  const parents = new Map([['child', 'frame'], ['grandchild', 'child'], ['frame', 'page'], ['other', 'page']])
  // Shallow hit returns the selected frame; the deep hit is its child.
  expect(measurementHoverTarget(['frame'], 'frame', 'child', parents)).toBe('child')
  expect(measurementHoverTarget(['frame'], 'frame', 'grandchild', parents)).toBe('grandchild')
  // Pointer on empty frame area: keep the parent-gap fallback.
  expect(measurementHoverTarget(['frame'], 'frame', 'frame', parents)).toBeNull()
  expect(measurementHoverTarget(['frame'], 'frame', null, parents)).toBeNull()
  // A descendant of another frame is measured as before.
  expect(measurementHoverTarget(['frame'], 'other', 'child', parents)).toBe('other')
  // Hovering the selection itself never becomes a target.
  expect(measurementHoverTarget(['frame'], 'other', 'frame', parents)).toBe('other')
  const gap = measureBounds({ x: 0, y: 0, width: 100, height: 80 }, { x: 10, y: 12, width: 20, height: 16 })
  expect(gap.map(item => item.distance)).toEqual([10, 70, 12, 52])
})

test('#4446 canvas measurement pills follow Dev Mode rem/pt units', () => {
  const selection = { x: 0, y: 0, width: 100, height: 100 }
  const target = { x: 140, y: 0, width: 100, height: 100 }
  expect(spacingDiagram(selection, target, 1, 'rem').pills.map(pill => pill.text)).toEqual(['2.5rem'])
  expect(spacingDiagram(selection, target, 1, 'pt').pills.map(pill => pill.text)).toEqual(['30pt'])
  expect(spacingDiagram(selection, target, 1, 'px').pills.map(pill => pill.text)).toEqual(['40'])
  const lines = measureToGuide({ x: 0, y: 10, width: 40, height: 20 }, { axis: 'x', position: 70 })
  expect(diagramFromLines(lines, 1, 'rem').pills.map(pill => pill.text)).toEqual(['1.88rem'])
  expect(anchorPlacementBox({ x: 0, y: 0 }, { x: 16, y: 8 }, 'rem').pills.map(pill => pill.text).sort()).toEqual(['0.5rem', '1rem'])
  expect(guidePositionReadout([120, 340.5], { x: 10, y: 20 }, 'pt').map(pill => pill.text)).toEqual(['90pt', '255.38pt'])
  const gap = lines[0]
  expect(readoutAtPoint(lines, [], { x: (gap.from.x + gap.to.x) / 2, y: (gap.from.y + gap.to.y) / 2 }, 1, 8, 'pt')).toBe('22.5pt')
  const padding = spacingDiagram({ x: 0, y: 0, width: 200, height: 160 }, { x: 40, y: 30, width: 50, height: 40 }, 1, 'rem')
  expect(padding.pills.map(pill => pill.text).sort()).toEqual(['1.88rem', '2.5rem', '5.63rem', '6.88rem'])
})

test('common measurement frame intersects ancestor chains once and preserves nearest frame order', () => {
  const doc = blank('measure')
  const outer = node('frame', 0, 0, 100, 100)
  const section = node('section', 0, 0, 100, 100)
  const inner = node('group', 0, 0, 50, 50)
  const a = node('rectangle', 0, 0, 10, 10)
  const b = node('rectangle', 0, 0, 10, 10)
  const c = node('rectangle', 0, 0, 10, 10)
  const loose = node('rectangle', 0, 0, 10, 10)
  doc.nodes = { [outer.id]: outer, [section.id]: section, [inner.id]: inner, [a.id]: a, [b.id]: b, [c.id]: c, [loose.id]: loose }
  const parents = new Map<string, string>([
    [outer.id, 'page'], [section.id, outer.id], [inner.id, section.id],
    [a.id, inner.id], [b.id, inner.id], [c.id, outer.id], [loose.id, 'page'],
  ])
  expect(findCommonMeasurementFrame(doc, [a.id], parents)?.id).toBe(section.id)
  expect(findCommonMeasurementFrame(doc, [a.id, b.id], parents)?.id).toBe(section.id)
  expect(findCommonMeasurementFrame(doc, [a.id, c.id], parents)?.id).toBe(outer.id)
  expect(findCommonMeasurementFrame(doc, [a.id, loose.id], parents)).toBeUndefined()
  expect(findCommonMeasurementFrame(doc, [a.id, a.id], parents)?.id).toBe(section.id)
  expect(findCommonMeasurementFrame(doc, ['missing', a.id], parents)).toBeUndefined()
  expect(findCommonMeasurementFrame(doc, [], parents)).toBeUndefined()
  expect(findCommonMeasurementFrame(doc, [outer.id, a.id], parents)).toBeUndefined()
})
