// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { CanvasCreationGhostSvg } from './CanvasCreationGhostSvg'
import { toNetwork } from './geometry'
import { node, stroke, type DesignNode } from './model'
import { creationPreviewPoints } from './shape-creation'
import { SELECTION_BLUE, SKETCH_SELECTION } from './selection-blue'

function ghost(shape: DesignNode, uiMode: 'figma' | 'sketch' = 'sketch') {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<svg><CanvasCreationGhostSvg creationGhost={shape} creationGhostTransform={shape.transform}
    creationPolygonPoints={creationPreviewPoints(shape)} displayView={{ x:0,y:0 }} zoom={2} panMarker={undefined} uiMode={uiMode}/></svg>)
  return host.querySelector('[data-testid="creation-fill"]')!
}

test.each(['rectangle','ellipse','polygon','star'] as const)('respects the selection color and the Figma polygon exception for %s', kind => {
  const shape = node(kind)
  expect(ghost(shape).firstElementChild?.getAttribute('stroke')).toBe(SKETCH_SELECTION)
  expect(ghost(shape,'figma').firstElementChild?.getAttribute('stroke')).toBe(
    kind === 'star' || kind === 'polygon' ? null : SELECTION_BLUE)
})

test('line markers and stroke appearance come from the same visible row', () => {
  const line = node('line',0,0,80,1)
  line.network = toNetwork(line)
  line.opacity = .65
  const s = stroke('#123456',.5)
  s.paint.opacity = .3
  s.dash = '4 2'
  s.cap = 'butt'
  s.endMarker = 'triangle'
  line.strokes = [{...stroke(),visible:false},s]
  const group = ghost(line)
  expect(group.getAttribute('opacity')).toBe('0.65')
  const path = group.querySelector('line')!
  expect(path.getAttribute('stroke')).toBe('#123456')
  expect(path.getAttribute('stroke-width')).toBe('0.5')
  expect(path.getAttribute('stroke-linecap')).toBe('butt')
  expect(path.getAttribute('stroke-dasharray')).toBe('4 2')
  expect(path.getAttribute('stroke-opacity')).toBe('0.3')
  expect(group.querySelector('marker')?.getAttribute('data-marker')).toBe('triangle')
})

test('independent corners and authored fill and stroke alpha survive creation', () => {
  const shape = node('rectangle')
  shape.opacity = .8
  shape.radii = [0,10,0,20]
  shape.fills[0].opacity = .25
  shape.strokes = [stroke('#fc3322',3)]
  shape.strokes[0].paint.opacity = .6
  const group = ghost(shape)
  const path = group.querySelector('path')!
  expect(group.getAttribute('opacity')).toBe('0.8')
  expect(path.getAttribute('d')).toBeTruthy()
  expect(path.getAttribute('fill-opacity')).toBe('0.25')
  expect(path.getAttribute('stroke')).toBe('#fc3322')
  expect(path.getAttribute('stroke-width')).toBe('3')
  expect(path.getAttribute('stroke-opacity')).toBe('0.6')
})
