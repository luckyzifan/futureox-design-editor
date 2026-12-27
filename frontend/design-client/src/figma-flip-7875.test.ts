// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { hasUprightFrameAppearanceMirror, mirrorFlippedFrameNode } from './figma-flip'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultLayoutGrid, defaultSizing, effect, node } from './model'
import { defaultSketchFade } from './sketch-shared-fade'

afterEach(() => interfacePreference.reset())

test.each(['sketch','figma'] as const)('a shadow alone causes a single undoable upright flip in %s', async uiMode => {
  interfacePreference.set({ uiMode, locale: 'en' })
  const doc = blank(), frame = node('frame', 0, 0, 300, 200)
  frame.effects = [{ ...effect('shadow'), x: 24, y: 0 }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    await dispatchEditorCommand(editor, 'flip-horizontal')
    expect(editor.state.doc.nodes[frame.id].effects[0].x).toBe(-24)
    expect(editor.state.doc.nodes[frame.id].transform).toEqual(frame.transform)
    editor.undo()
    expect(editor.state.doc.nodes[frame.id].effects[0].x).toBe(24)
  } finally { editor.dispose() }
})

test('flip distinguishes normalized and local coordinates and only swaps grids on its own axis', () => {
  const frame = node('frame', 0, 0, 300, 200)
  frame.sketchFade = { ...defaultSketchFade(), from: [0, .5], to: [1, .5] }
  expect(hasUprightFrameAppearanceMirror(frame,'vertical')).toBe(false)
  expect(hasUprightFrameAppearanceMirror(frame,'horizontal')).toBe(true)
  frame.effects = [
    { ...effect('inner-shadow'), x: 20, y: -7 },
    { ...effect('blur'), gradientBlur: { start: [0,20], end: [300,100], startCount: 0, endCount: 4, smooth: true } },
    { ...effect('motion-blur'), motionAngle: 30 },
    { ...effect('zoom-blur'), zoomBlur: { amount: 5, center: [.25,.75] } },
    effect('glass'),
  ]
  frame.layoutGrids = [{ ...defaultLayoutGrid(), axis: 'column', count: 12, alignment:'start' }, { ...defaultLayoutGrid(), axis:'row', count: 12, alignment:'end' }]
  frame.layoutGrid = { ...frame.layoutGrids[0] }
  const original = structuredClone(frame)
  mirrorFlippedFrameNode(frame, 'horizontal')
  expect(frame.sketchFade).toMatchObject({from:[1,.5], to:[0,.5]})
  expect(frame.effects[0]).toMatchObject({x:-20,y:-7})
  expect(frame.effects[1].gradientBlur).toMatchObject({start:[300,20],end:[0,100]})
  expect(frame.effects[2].motionAngle).toBe(150)
  expect(frame.effects[3].zoomBlur?.center).toEqual([.75,.75])
  expect(frame.effects[4].glass?.lightAngle).toBe(135)
  expect(frame.layoutGrids.map(grid=>grid.alignment)).toEqual(['end','end'])
  expect(frame.layoutGrid.alignment).toBe('end')
  mirrorFlippedFrameNode(frame, 'horizontal')
  expect(frame).toEqual(original)
  mirrorFlippedFrameNode(frame, 'vertical')
  expect(frame.effects[0]).toMatchObject({x:20,y:7})
  expect(frame.effects[1].gradientBlur?.start).toEqual([0,180])
  expect(frame.effects[2].motionAngle).toBe(330)
  expect(frame.effects[3].zoomBlur?.center).toEqual([.25,.25])
  expect(frame.layoutGrids.map(grid=>grid.alignment)).toEqual(['start','start'])
})

test.each(['none','grid','horizontal','vertical'] as const)('mirror child constraints in %s, leave flow placement to layout', mode => {
  const doc = blank(), frame = node('frame'), badge = node('rectangle'), other = node('rectangle')
  frame.children = [badge.id,other.id]
  if (mode !== 'none') frame.layout = { ...defaultLayout(), mode }
  badge.sizing = { ...defaultSizing(), absolute: true }
  badge.constraints = { horizontal:'start', vertical:'center' }
  other.constraints = { horizontal:'end', vertical:'scale' }
  doc.nodes = {[frame.id]:frame,[badge.id]:badge,[other.id]:other}
  doc.pages[0].children = [frame.id]
  mirrorFlippedFrameNode(frame, 'horizontal', doc)
  expect(badge.constraints).toEqual({horizontal:'end',vertical:'center'})
  expect(other.constraints.horizontal).toBe(mode === 'none' ? 'start' : 'end')
  mirrorFlippedFrameNode(frame, 'vertical', doc)
  expect(badge.constraints.vertical).toBe('center')
  expect(other.constraints.vertical).toBe('scale')
})

test('the reflected badge follows the right edge during a later resize', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank(), frame = node('frame', 0, 0, 300, 200), badge = node('rectangle', 10, 5, 50, 40)
  frame.children = [badge.id]
  badge.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 300, referenceHeight: 200 }
  doc.nodes = { [frame.id]:frame, [badge.id]:badge }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    await dispatchEditorCommand(editor, 'flip-horizontal')
    expect(editor.state.doc.nodes[badge.id].constraints?.horizontal).toBe('end')
    const x = editor.state.doc.nodes[badge.id].transform[4]
    editor.update([frame.id], { width: 400 }, 'Resize')
    expect(editor.state.doc.nodes[badge.id].transform[4]).toBeCloseTo(x + 100)
    editor.undo()
    editor.undo()
    expect(editor.state.doc.nodes[badge.id].constraints?.horizontal).toBe('start')
  } finally { editor.dispose() }
})
