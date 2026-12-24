import { expect, test } from 'vitest'
import { blank, node, paint, stroke, effect } from './model'
import { emptySystem } from './design-system'
import { selectionColors, replaceSelectionColor, selectionColorLayerIds, updateSelectionColorOpacity } from './selection-colors'
test('collects every selected subtree once across fill stops, strokes, effects and rich text', () => {
  const d = blank(), frame = node('frame'), child = node('text')
  frame.fills = []; frame.children = [child.id]; child.fills = [paint('#ff0000'), { ...paint(), kind: 'linear', stops: [{offset:0,color:'#FF0000'},{offset:1,color:'#0000ff'}] }]
  child.strokes=[stroke()];child.strokes[0].paint.color='#ff0000'
  child.effects=[effect('shadow')];child.effects[0].color='#ff0000'
  child.text='abc';child.textRuns=[{start:0,end:2,color:'#ff0000'}]
  d.nodes={[frame.id]:frame,[child.id]:child};d.pages[0].children=[frame.id]
  const groups=selectionColors(d,[frame.id,child.id]);expect(groups).toHaveLength(2)
  const red=groups.find(group=>group.color==='#ff0000')!;expect(red.uses).toHaveLength(5)
  replaceSelectionColor(child,red.uses,'#112233')
  expect(selectionColors(d,[frame.id]).find(group=>group.color==='#112233')?.uses).toHaveLength(5)
  expect(child.fills[1].stops[1].color).toBe('#0000ff')
})
test('shared color references require explicit local override and leave other bindings intact', () => {
  const d=blank(),n=node('rectangle');n.fills=[paint('#ff0000')];n.bindings={'fills.0.color':'brand',width:'width'};n.styleRefs={fills:'brand-style'}
  d.nodes[n.id]=n;d.pages[0].children=[n.id];const group=selectionColors(d,[n.id])[0]
  expect(group.uses[0].linked).toBe(true)
  expect(()=>replaceSelectionColor(n,group.uses,'#0000ff')).toThrow('本地')
  replaceSelectionColor(n,group.uses,group.color,true)
  expect(n.fills[0].color).toBe('#ff0000');expect(n.bindings).toEqual({width:'width'});expect(n.styleRefs).toBeUndefined()
})
test('layer ids for one color entry keep first-seen order across opacity, gradient stops, and hidden or locked children', () => {
  const d = blank(), frame = node('frame'), solid = node('rectangle'), faded = node('rectangle')
  const gradient = node('rectangle'), otherGradient = node('rectangle'), hidden = node('rectangle'), locked = node('rectangle')
  const hiddenGroup = node('group'), hiddenChild = node('rectangle'), text = node('text'), outside = node('rectangle')
  frame.fills = [paint('#2B74FF')]; frame.children = [solid.id, faded.id, gradient.id, otherGradient.id, hidden.id, locked.id, hiddenGroup.id, text.id]
  solid.fills = [paint('#2B74FF')]; solid.strokes = [stroke('#2B74FF')]
  faded.fills = [paint('#2B74FF')]; faded.fills[0].opacity = 0.4
  gradient.fills = [{ ...paint('#2B74FF'), kind: 'linear', stops: [{ offset: 0, color: '#2B74FF' }, { offset: 1, color: '#00ff00' }] }]
  otherGradient.fills = [{ ...paint(), kind: 'linear', stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#445566' }] }]
  hidden.fills = [paint('#2B74FF')]; hidden.visible = false
  locked.fills = [paint('#2B74FF')]; locked.locked = true
  hiddenGroup.visible = false; hiddenGroup.children = [hiddenChild.id]; hiddenChild.fills = [paint('#2B74FF')]
  text.fills = []; text.text = 'a'; text.textRuns = [{ start: 0, end: 1, color: '#2b74ff' }]
  outside.fills = [paint('#2B74FF')]
  d.nodes = Object.fromEntries([frame, solid, faded, gradient, otherGradient, hidden, locked, hiddenGroup, hiddenChild, text, outside].map(n => [n.id, n]))
  d.pages[0].children = [frame.id, outside.id]
  const before = JSON.stringify(d)
  const group = selectionColors(d, [frame.id]).find(entry => entry.color === '#2B74FF')!
  expect(selectionColorLayerIds(group)).toEqual([frame.id, solid.id, faded.id, gradient.id, hidden.id, locked.id, hiddenChild.id, text.id])
  expect(selectionColorLayerIds(group)).not.toContain(otherGradient.id)
  expect(selectionColorLayerIds(group)).not.toContain(outside.id)
  expect(selectionColorLayerIds(group)).not.toContain(hiddenGroup.id)
  expect(faded.fills[0].opacity).toBe(0.4)
  expect(gradient.fills[0].kind).toBe('linear')
  expect(gradient.fills[0].stops[1].color).toBe('#00ff00')
  expect(hidden.visible).toBe(false)
  expect(locked.locked).toBe(true)
  expect(JSON.stringify(d)).toBe(before)
})

test('repeated authored colors share canonical grouping without losing alpha, variable or opacity buckets', () => {
  const d = blank()
  d.designSystem = { ...emptySystem() }
  d.designSystem.variables.brand = { id: 'brand', name: 'Brand', kind: 'color', collection: 'c' } as never
  const n = node('rectangle'); n.id = 'n1'
  n.fills = [
    paint('#ff0000'),
    { ...paint('#FF0000'), opacity: 0.5 },
    paint('#ff000080'),
    paint('tomato'),
    { ...paint('#ff6347'), opacity: 0.25 },
    paint('color(srgb 1 0 0)'),
  ]
  n.bindings = { 'fills.0.color': 'brand' }
  n.strokes = [{ ...stroke('#ff0000'), paint: { ...stroke('#ff0000').paint, kind: 'linear', stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#FF0000' }] } }]
  n.effects = [effect('shadow'), { ...effect('shadow'), color: '#ff0000' }]
  n.text = 'ab'; n.textRuns = [{ start: 0, end: 1, color: '#ff0000' }, { start: 1, end: 2, color: 'color(srgb 1 0 0)' }]
  d.nodes = { n1: n }; d.pages[0].children = ['n1']

  const combined = selectionColors(d, ['n1'])
  expect(combined.map(group => ({
    color: group.color,
    uses: group.uses.map(use => [use.path, use.linked, use.paintOpacity]),
  }))).toEqual([
    { color: '#ff0000', uses: [
      ['fills.0.color', true, 1], ['fills.1.color', false, 0.5], ['fills.5.color', false, 1],
      ['strokes.0.paint.stops.0.color', false, 1], ['strokes.0.paint.stops.1.color', false, 1],
      ['effects.1.color', false, 0.25], ['textRuns.0.color', false, 1], ['textRuns.1.color', false, 1],
    ] },
    { color: '#ff000080', uses: [['fills.2.color', false, 1]] },
    { color: 'tomato', uses: [['fills.3.color', false, 1], ['fills.4.color', false, 0.25]] },
    { color: '#172033', uses: [['effects.0.color', false, 0.25]] },
  ])

  const split = selectionColors(d, ['n1'], { separateVariables: true, splitOpacity: true, splitVariableOpacity: true })
  expect(split.map(group => [group.color, group.variable, group.opacityKey, ...group.uses.map(use => use.path)])).toEqual([
    ['#ff0000', 'brand', '1.0000', 'fills.0.color'],
    ['#FF0000', undefined, '0.5000', 'fills.1.color'],
    ['#ff000080', undefined, '1.0000', 'fills.2.color'],
    ['tomato', undefined, '1.0000', 'fills.3.color'],
    ['#ff6347', undefined, '0.2500', 'fills.4.color'],
    ['color(srgb 1 0 0)', undefined, '1.0000', 'fills.5.color', 'strokes.0.paint.stops.0.color', 'strokes.0.paint.stops.1.color', 'textRuns.0.color', 'textRuns.1.color'],
    ['#172033', undefined, '0.2500', 'effects.0.color'],
    ['#ff0000', undefined, '0.2500', 'effects.1.color'],
  ])
})

test('#4382 distinct color(srgb/display-p3) floats keep independent rows and cross-layer edits stay isolated', () => {
  const d = blank(), a = node('rectangle'), b = node('rectangle'), p3 = node('rectangle'), near = node('rectangle')
  const srgbA = 'color(srgb 0.1 0.8 0.3 / 0.5)'
  const srgbB = 'color(srgb 0.2 0.7 0.4 / 0.5)'
  const p3A = 'color(display-p3 0.1 0.8 0.3 / 0.5)'
  const close = 'color(srgb 0.1001 0.8 0.3 / 0.5)'
  a.fills = [paint(srgbA)]; b.fills = [paint(srgbB)]; p3.fills = [paint(p3A)]; near.fills = [paint(close)]
  d.nodes = { [a.id]: a, [b.id]: b, [p3.id]: p3, [near.id]: near }
  d.pages[0].children = [a.id, b.id, p3.id, near.id]
  const groups = selectionColors(d, [a.id, b.id, p3.id, near.id])
  expect(groups).toHaveLength(4)
  const groupA = groups.find(group => group.color === srgbA)!
  expect(groupA.uses.map(use => use.id)).toEqual([a.id])
  expect(groups.find(group => group.color === srgbB)!.uses.map(use => use.id)).toEqual([b.id])
  expect(groups.find(group => group.color === p3A)!.uses.map(use => use.id)).toEqual([p3.id])
  expect(groups.find(group => group.color === close)!.uses.map(use => use.id)).toEqual([near.id])
  replaceSelectionColor(a, groupA.uses, '#112233')
  expect(a.fills[0].color).toBe('#112233')
  expect(b.fills[0].color).toBe(srgbB)
  expect(p3.fills[0].color).toBe(p3A)
  expect(near.fills[0].color).toBe(close)
})

test('#4382 equivalent hex/color(srgb) rows compare canonically for opacity edits', () => {
  const d = blank(), red = node('rectangle'), hex = node('rectangle')
  hex.id = 'hex'; red.id = 'red'
  hex.fills = [paint('#ff0000')]; red.fills = [paint('color(srgb 1 0 0)')]
  d.nodes = { [red.id]: red, [hex.id]: hex }; d.pages[0].children = [red.id, hex.id]
  const groups = selectionColors(d, [red.id, hex.id])
  expect(groups).toHaveLength(1)
  expect(groups[0].uses).toHaveLength(2)
  expect(() => updateSelectionColorOpacity(red, groups[0], 0.25)).not.toThrow()
  expect(red.fills[0].opacity).toBe(0.25)
  expect(hex.fills[0].opacity).toBe(1)
})

test('#5878 full rich-text run colors drop the ghost base fill and glass tint is collected', () => {
  const d = blank()
  const text = node('text', 0, 0, 120, 30)
  text.text = 'Hello'
  text.fills = [paint('#000000')]
  text.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
  const glass = node('rectangle', 140, 0, 80, 60)
  glass.fills = []
  glass.effects = [{
    ...effect('glass'),
    glass: { ...effect('glass').glass!, material: 'tinted', tintColor: 'color(srgb 0.2 0.4 0.6 / 0.5)' },
  }]
  d.nodes = { [text.id]: text, [glass.id]: glass }
  d.pages[0].children = [text.id, glass.id]
  const textColors = selectionColors(d, [text.id])
  expect(textColors.map(group => group.color)).toEqual(['#ff0000'])
  expect(textColors[0].uses.map(use => use.path)).toEqual(['textRuns.0.color'])
  const glassColors = selectionColors(d, [glass.id])
  const tint = glassColors.find(group => group.color === 'color(srgb 0.2 0.4 0.6 / 0.5)')
  expect(tint?.uses.map(use => use.path)).toEqual(['effects.0.glass.tintColor'])
})
