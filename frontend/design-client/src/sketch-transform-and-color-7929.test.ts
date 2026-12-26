import { afterEach, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { blank, node, effect, paint, stroke, validateDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { requestQuadTransform, moveQuadCorner, moveQuadEdge, quadTransformSnapshot, cancelQuadTransform, endQuadTransform } from './quad-transform-session'
import { roundSelectionToPixels } from './sketch-pixel-alignment'
import { colorPlan, replaceDocumentColors } from './sketch-find-color'

let editor: Editor | undefined
function scene(layer: DesignNode) {
  interfacePreference.set({uiMode:'sketch'})
  const doc = blank()
  doc.schemaVersion = 44
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  editor = new Editor(doc)
  editor.select([layer.id])
  return editor
}
afterEach(() => {
  if (editor && quadTransformSnapshot()) cancelQuadTransform(editor)
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
})

test('perspective conversion moves the repeat pivot with the transformed node origin, exactly once', () => {
  const box = node('rectangle',100,100,80,60)
  box.fills = [paint('#334455')]
  box.repeat = {count:4, pivot:{x:40,y:30}, scale:{x:1,y:1}, translation:{x:0,y:0}, rotation:0.25}
  const ed = scene(box)
  expect(requestQuadTransform(ed)).toBe(true)
  moveQuadCorner(ed,0,{x:90,y:80},true)
  moveQuadCorner(ed,0,{x:80,y:70},true)
  expect(quadTransformSnapshot()?.error).toBeUndefined()
  expect(ed.state.doc.nodes[box.id].repeat?.pivot).toEqual({x:20,y:0})
  endQuadTransform(ed)
  const next = ed.state.doc.nodes[box.id]
  expect(next.kind).toBe('vector')
  expect(next.transform.slice(4)).toEqual([80,70])
  expect(next.repeat?.pivot).toEqual({x:20,y:0})
  validateDocument(ed.state.doc)
  ed.undo()
  expect(ed.state.doc.nodes[box.id].repeat).toEqual(box.repeat)
})

test.each(['corner','edge','commit'])('quad %s after access loss cancels the live edit', action => {
  const box = node('rectangle',100,100,80,60)
  const ed = scene(box)
  const before = ed.state.doc
  expect(requestQuadTransform(ed)).toBe(true)
  moveQuadEdge(ed,0,{x:140,y:85})
  ed.setMutationRestriction('Read only')
  if (action === 'corner') moveQuadCorner(ed,0,{x:80,y:70},true)
  else if (action === 'edge') moveQuadEdge(ed,1,{x:190,y:100})
  else endQuadTransform(ed)
  expect(quadTransformSnapshot()).toBeNull()
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc).toEqual(before)
  expect(ed.canUndo).toBe(false)
})

test('a page that becomes protected cancels a pending transform before preview', () => {
  const box = node('rectangle',100,100,80,60)
  const ed = scene(box)
  expect(requestQuadTransform(ed)).toBe(true)
  const system = emptySystem()
  system.sketchContainers = {sketchAuxiliaryPages:{[ed.state.page]:'symbols'}}
  ed.set({doc:{...ed.state.doc, designSystem:system}})
  moveQuadEdge(ed,0,{x:140,y:85})
  expect(quadTransformSnapshot()).toBeNull()
  expect(ed.interactionActive).toBe(false)
  expect(ed.state.doc.nodes[box.id].transform).toEqual(box.transform)
})

test('pixel rounding preserves a subpixel path if every vertex would collapse', () => {
  const line = node('vector',0,0,1,1)
  line.network = { fillRule:'evenodd',vertices:[{id:'a',x:.1,y:.1},{id:'b',x:.4,y:.4}],edges:[{id:'ab',from:'a',to:'b'}] }
  line.strokes = [stroke()]
  const ed = scene(line)
  roundSelectionToPixels(ed)
  expect(ed.state.doc.nodes[line.id].network).toEqual(line.network)
  validateDocument(ed.state.doc)
})

test('duotone noise replacement writes its planned opacity and is immediately searchable', () => {
  const box = node('rectangle')
  const fx = effect('noise')
  fx.color = '#0000ff'
  fx.opacity = .5
  fx.noise = {mode:'duotone',density:.5,noiseSize:[4,4],secondaryColor:'#ff0000'}
  box.effects = [fx]
  const ed = scene(box)
  const options = {find:{color:'#ff0000',opacity:.5},replace:{color:'#00ff00',opacity:1},allOpacities:false,preserveOpacity:false}
  expect(replaceDocumentColors(ed,ed.state.doc,options)).toBe(true)
  const actual = ed.state.doc.nodes[box.id].effects[0]
  expect(actual.noise?.secondaryColor).toBe('#00ff00')
  expect(actual.opacity).toBe(1)
  expect(colorPlan(ed.state.doc,{...options,find:options.replace,replace:options.find}).changes).toHaveLength(1)
  ed.undo()
  expect(ed.state.doc.nodes[box.id].effects[0]).toEqual(fx)
  expect(replaceDocumentColors(ed,ed.state.doc,{...options,preserveOpacity:true})).toBe(true)
  expect(ed.state.doc.nodes[box.id].effects[0].opacity).toBe(.5)
  const bound = structuredClone(ed.state.doc)
  bound.nodes[box.id].bindings = {'effects.0.opacity':'alpha'}
  const plan = colorPlan(bound,{...options,find:{color:'#00ff00',opacity:.5},replace:options.find})
  expect(plan.changes).toHaveLength(0)
  expect(plan.skipped).toBe(1)
})

test('alpha percentages use normalized finite channels for matching and replacement', () => {
  const box = node('rectangle')
  box.fills = [{...paint('#ff0000'),opacity:.5}]
  const ed = scene(box)
  const options = {find:{color:'rgba(255, 0, 0, 50%)',opacity:1},replace:{color:'rgba(0, 255, 0, 25%)',opacity:1},allOpacities:false,preserveOpacity:false}
  for (const color of ['rgba(255, 0, 0, 10%)','rgba(255, 0, 0, 111%)','rgba(255, 0, 0, %)']) {
    expect(colorPlan(ed.state.doc,{...options,find:{color,opacity:1}}).changes).toHaveLength(0)
  }
  expect(colorPlan(ed.state.doc,{...options,find:{color:'color(srgb 1 0 0 / 50%)',opacity:1}}).changes).toHaveLength(1)
  expect(replaceDocumentColors(ed,ed.state.doc,options)).toBe(true)
  expect(colorPlan(ed.state.doc,{...options,find:{color:'#00ff00',opacity:.25},replace:options.find}).changes).toHaveLength(1)
  validateDocument(ed.state.doc)
})
