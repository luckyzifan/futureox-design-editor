import { expect, test } from 'vitest'
import { blank, effect, node, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { nodeInspectorCss, sketchCssAttributes } from './automation/export'

function fixture() {
  const doc = blank('CSS fidelity')
  doc.schemaVersion = 38
  const page = doc.pages[0].id
  return { doc, page }
}

test('#6060 Sketch Fade CSS keeps pixel angle, local start/end range and radial ellipse', () => {
  const { doc, page } = fixture()
  const linear = node('rectangle', 0, 0, 400, 100)
  linear.name = 'Diagonal fade'
  linear.fills = [paint('#ffffff')]
  linear.sketchFade = {
    enabled: true, radial: false, from: [0, 0], to: [1, 1], ellipse: 0,
    stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
  }
  const range = node('rectangle', 0, 120, 400, 100)
  range.name = 'Range fade'
  range.fills = [paint('#ffffff')]
  range.sketchFade = {
    enabled: true, radial: false, from: [0.25, 0.5], to: [0.75, 0.5], ellipse: 0,
    stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
  }
  const radial = node('rectangle', 0, 240, 100, 50)
  radial.name = 'Radial fade'
  radial.fills = [paint('#ffffff')]
  radial.sketchFade = {
    enabled: true, radial: true, from: [0.5, 0.5], to: [1, 0.5], ellipse: 1,
    stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
  }
  for (const shape of [linear, range, radial]) doc.nodes[shape.id] = shape
  doc.pages[0].children = [linear.id, range.id, radial.id]

  const diagonal = sketchCssAttributes(doc, page, [linear.id]).text
  expect(diagonal).toContain('mask-image: linear-gradient(104.036243deg,rgba(0,0,0,1) 0%,rgba(0,0,0,0) 100%);')
  const ranged = sketchCssAttributes(doc, page, [range.id]).text
  expect(ranged).toContain('mask-image: linear-gradient(90deg,rgba(0,0,0,1) 25%,rgba(0,0,0,0) 75%);')
  const round = nodeInspectorCss(doc, page, radial.id)
  expect(round['mask-image']).toContain('radial-gradient(ellipse 50% 100% at 50% 50%,rgba(0,0,0,1) 0%,rgba(0,0,0,0) 100%)')
  expect(round['mask-image']).not.toContain('circle')
})

test('#6060 progressive blur merges declarations, uses max radius, and keeps saturation and glass tint', () => {
  const { doc, page } = fixture()
  const uniform = effect('blur')
  uniform.radius = 6
  const progressive = effect('blur')
  progressive.radius = 1
  progressive.gradientBlur = { start: [0, 0], end: [100, 0], startCount: 0, endCount: 40, smooth: true }
  const shape = node('rectangle', 0, 0, 100, 60)
  shape.fills = [paint('#ffffff')]
  shape.effects = [uniform, progressive]
  const bg = node('rectangle', 120, 0, 100, 60)
  bg.fills = [paint('#ffffff')]
  const backdrop = effect('background-blur')
  backdrop.radius = 8
  backdrop.colorControls = { space: 'srgb', brightness: 0, contrast: 1, saturation: 0.5, hue: 0 }
  bg.effects = [backdrop]
  const glass = node('rectangle', 240, 0, 100, 60)
  glass.fills = [paint('#ffffff')]
  const glassEffect = effect('glass')
  glassEffect.radius = 12
  glassEffect.glass = { ...glassEffect.glass!, material: 'custom', tintColor: 'color(srgb 0.2 0.4 0.6 / 0.5)', lightIntensity: 0 }
  glassEffect.colorControls = { space: 'srgb', brightness: 0.1, contrast: 1, saturation: 0.5, hue: 0 }
  glass.effects = [glassEffect]
  for (const item of [shape, bg, glass]) doc.nodes[item.id] = item
  doc.pages[0].children = [shape.id, bg.id, glass.id]

  const copy = sketchCssAttributes(doc, page, [shape.id]).text
  expect(copy).toContain('filter: blur(6px) blur(40px);')
  expect(copy).not.toContain('blur(1px)')
  expect(copy.match(/^filter:/gm)).toHaveLength(1)
  const backdropCss = sketchCssAttributes(doc, page, [bg.id]).text
  expect(backdropCss).toContain('backdrop-filter: blur(8px) saturate(50%);')
  expect(backdropCss.match(/^backdrop-filter:/gm)).toHaveLength(1)
  const glassCss = sketchCssAttributes(doc, page, [glass.id]).text
  expect(glassCss).toContain('backdrop-filter: blur(12px) saturate(50%) brightness(110%);')
  expect(glassCss).toContain('color(srgb 0.2 0.4 0.6 / 0.5)')
  expect(glassCss.match(/^backdrop-filter:/gm)).toHaveLength(1)
})

test('#6060 gradient strokes, multiple strokes, Sketch Tint and color-variable names stay faithful', () => {
  const { doc, page } = fixture()
  const gradientStroke = node('rectangle', 0, 0, 100, 60)
  const ramp = paint('#ff0000', 'linear')
  ramp.angle = 0
  ramp.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
  gradientStroke.fills = []
  gradientStroke.strokes = [{ ...stroke('#ff0000', 4), paint: ramp }]
  const multi = node('rectangle', 120, 0, 100, 60)
  multi.fills = []
  const stale = paint('#ff0000', 'linear')
  stale.color = '#abcdef'
  stale.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
  multi.strokes = [stroke('#123456', 2), { ...stroke('#123456', 2), paint: stale }]
  const weighted = node('rectangle', 240, 0, 100, 60)
  weighted.fills = []
  weighted.strokeWeights = [1, 2, 3, 4]
  weighted.strokes = [stroke('#ff0000', 2), stroke('#0000ff', 2)]

  const group = node('group', 0, 120, 100, 60)
  group.fills = [paint('#007aff')]
  const child = node('rectangle', 0, 0, 20, 20)
  group.children = [child.id]
  const master = node('frame', 120, 300, 100, 60)
  master.component = { variants: {}, properties: {} }
  master.fills = [paint('#00ff00')]
  const instance = node('frame', 120, 120, 100, 60)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  instance.fills = [paint('#00ff00'), { ...paint('#007aff'), id: 'sketch-instance-tint' }]

  const variableShape = node('rectangle', 240, 120, 100, 60)
  const variableRamp = paint('#112233', 'linear')
  variableRamp.stops = [{ offset: 0, color: '#112233' }, { offset: 1, color: '#445566' }]
  variableShape.fills = [variableRamp]
  const shadow = effect('shadow')
  shadow.color = '#778899'
  variableShape.effects = [shadow]
  variableShape.bindings = {
    'fills.0.stops.0.color': 'brand',
    'fills.0.stops.1.color': 'accent',
    'effects.0.color': 'shadow',
  }
  const system = emptySystem()
  system.collections.palette = { name: 'Palette', modes: ['Default'], defaultMode: 'Default' }
  system.variables.brand = { name: 'Brand Blue', kind: 'color', collection: 'palette', values: { Default: '#112233' } }
  system.variables.accent = { name: 'Accent', kind: 'color', collection: 'palette', values: { Default: '#445566' } }
  system.variables.shadow = { name: 'Shadow', kind: 'color', collection: 'palette', values: { Default: '#778899' } }
  doc.designSystem = system

  for (const item of [gradientStroke, multi, weighted, group, child, master, instance, variableShape]) doc.nodes[item.id] = item
  doc.pages[0].children = [gradientStroke.id, multi.id, weighted.id, group.id, master.id, instance.id, variableShape.id]

  const gradientCss = sketchCssAttributes(doc, page, [gradientStroke.id])
  expect(gradientCss.text).toContain('border-image-source: linear-gradient(90deg,#ff0000 0%,#0000ff 100%);')
  expect(gradientCss.text).toContain('border-image-slice: 1;')
  const multiCss = sketchCssAttributes(doc, page, [multi.id]).text
  expect(multiCss).not.toContain('#abcdef')
  expect(multiCss).not.toContain('box-shadow')
  const weightedCss = sketchCssAttributes(doc, page, [weighted.id]).text
  expect(weightedCss).toContain('inset 0 1px 0 0 #0000ff')
  expect(weightedCss).toContain('inset 0 -3px 0 0 #0000ff')
  expect(weightedCss).toContain('inset 4px 0 0 0 #0000ff')
  expect(weightedCss).toContain('inset -2px 0 0 0 #0000ff')

  const groupCss = sketchCssAttributes(doc, page, [group.id])
  expect(groupCss.text).not.toContain('#007aff')
  expect(groupCss.warnings.some(warning => warning.message.includes('Sketch Tint'))).toBe(true)
  const instanceCss = sketchCssAttributes(doc, page, [instance.id]).text
  expect(instanceCss).not.toContain('#007aff')
  expect(instanceCss).toContain('background-color: #00ff00;')

  const variableCss = sketchCssAttributes(doc, page, [variableShape.id]).text
  expect(variableCss).toContain('var(--Brand-Blue)')
  expect(variableCss).toContain('var(--Accent)')
  expect(variableCss).toContain('var(--Shadow)')
})
