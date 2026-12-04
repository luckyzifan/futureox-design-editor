import { expect, test } from 'vitest'
import { blank, node } from './model'
import { nextSketchFrame, SKETCH_AUTO_LINK } from './sketch-auto-link'
import { createInterfacePreference, interfacePreference } from './interface-preference'
import { effectivePrototypeInteractions } from './prototype'
import { prototypeLinks } from './canvas-navigation'

// Observed by opening the same layout as a Sketch 2026.4.1 document and
// activating the source layer's Auto Link in the native preview.
test.each([
  ['in row', [[290, 207], [610, 0]], 0],
  ['in next row', [[290, 208], [610, 0]], 1],
  ['short in row', [[290, 239, 60], [610, 0]], 0],
  ['short in next row', [[290, 250, 60], [610, 0]], 1],
  ['overlapping row members', [[100, 0], [300, 0]], 0],
  ['intermediate frame joins the row', [[290, 215], [610, 110]], 0],
  ['first in next row', [[410, 280, 240], [0, 320, 240], [-340, 320, 240]], 2],
  ['same column', [[280, 55], [280, -95]], 1],
  ['same position', [[0, 0], [300, 0]], 0],
  ['last frame', [[0, -350], [-490, 0]], -1],
] as const)('Auto Link chooses the next frame for %s', (_, boxes, expected) => {
  const doc = blank(), page = doc.pages[0], anchor = node('frame', 0, 0, 260, 260)
  const candidates = boxes.map(([x, y, height = 260]) => node('frame', x, y, height, height))
  for (const frame of [anchor, ...candidates]) { doc.nodes[frame.id] = frame; page.children.push(frame.id) }
  expect(nextSketchFrame(doc, anchor.id)).toBe(candidates[expected]?.id)
  for (const frame of candidates) frame.transform[4] *= -1
  expect(nextSketchFrame(doc, anchor.id,'rtl')).toBe(candidates[expected]?.id)
})

test('reversing frame order changes relative destinations and wires without rewriting history or explicit links', ()=>{
  const doc=blank(), page=doc.pages[0]
  const [left,center,right,bottom]=[-300,0,300,175].map((x,i)=>node('frame',x,i===3?300:0,260,260))
  for (const n of [left,center,right,bottom]) {doc.nodes[n.id]=n;page.children.push(n.id)}
  const link=node('rectangle',14,28,40,40)
  doc.nodes[link.id]=link; center.children=[link.id]
  doc.prototype={startNode:center.id,interactions:{
    [link.id]:[{trigger:'click',actions:[{kind:'navigate',target:link.id,value:SKETCH_AUTO_LINK}]}],
    [right.id]:[{trigger:'click',actions:[{kind:'navigate',target:center.id}]}],
  }}
  const saved=JSON.stringify(doc)
  const destination=()=>effectivePrototypeInteractions(doc,link.id)[0].actions[0]?.target
  try {
    interfacePreference.set({uiMode:'sketch',sketchFrameOrder:'rtl'})
    expect(destination()).toBe(left.id)
    expect(nextSketchFrame(doc,left.id)).toBe(bottom.id)
    expect(nextSketchFrame(doc,bottom.id)).toBeUndefined()
    const [wire,explicit]=prototypeLinks(doc,page.id)
    expect([wire.from.x,wire.to.x,wire.targetId]).toEqual([14,-40,left.id])
    expect(explicit.targetId).toBe(center.id)
    interfacePreference.set({uiMode:'figma'})
    expect(destination()).toBe(right.id)
    interfacePreference.set({uiMode:'sketch'})
    expect(destination()).toBe(left.id)
    expect(JSON.stringify(doc)).toBe(saved)
  }finally{interfacePreference.reset()}
})

test('frame order defaults safely and survives preference reload',()=>{
  let value=JSON.stringify({sketchFrameOrder:'down'})
  const read=()=>createInterfacePreference(()=>({getItem:()=>value,setItem:(_,v)=>{value=v}}))
  expect(read().getSnapshot().sketchFrameOrder).toBe('ltr')
  read().set({uiMode:'sketch',sketchFrameOrder:'rtl'})
  expect(read().getSnapshot().sketchFrameOrder).toBe('rtl')
  read().reset()
  expect(read().getSnapshot().sketchFrameOrder).toBe('ltr')
})
