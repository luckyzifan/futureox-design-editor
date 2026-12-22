import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, defaultLayout, defaultSizing, defaultTextStyle } from './model'
import { allParents, worldMatrix } from './geometry'
const editors:Editor[]=[]
afterEach(()=>editors.splice(0).forEach(e=>e.dispose()))
function fixture() {
 const d=blank(),a=node('frame',100.125,50.375,300,300),b=node('frame',500,50,100,100),c=node('frame',700,50,300,300),n=node('rectangle',30.125,180.375,40.25,20.5)
 a.children=[n.id];d.nodes=Object.fromEntries([a,b,c,n].map(n=>[n.id,n]));d.pages[0].children=[a.id,b.id,c.id]
 const e=new Editor(d);editors.push(e);return {e,a,b,c,n}
}
test('pasting several siblings stays in their frame and steps each local position by 10', () => {
  const { e, a, n } = fixture()
  const m = node('rectangle', 80, 40, 20, 20)
  e.change('sibling', d => { d.nodes[m.id] = m; d.nodes[a.id].children.push(m.id) })
  e.select([n.id, m.id]); e.copy(); const before = e.state.doc
  e.pasteToSelection()
  const ids = e.state.selection
  expect(ids).toHaveLength(2)
  for (const id of ids) expect(allParents(e.state.doc).get(id)).toBe(a.id)
  const pasted = ids.map(id => e.state.doc.nodes[id])
  const wide = pasted.find(item => Math.abs(item.width - n.width) < 1e-6)!
  const narrow = pasted.find(item => item.width === 20)!
  expect(wide.transform[4]).toBeCloseTo(40.125, 6)
  expect(wide.transform[5]).toBeCloseTo(190.375, 6)
  expect(narrow.transform[4]).toBeCloseTo(90, 6)
  expect(narrow.transform[5]).toBeCloseTo(50, 6)
  e.undo(); expect(e.state.doc).toEqual(before)
})

test('paste in place into a selected frame keeps the source world position', () => {
  const { e, b, n } = fixture()
  e.select([n.id]); e.copy()
  const world = worldMatrix(e.state.doc, n.id)
  e.select([b.id]); e.paste(true)
  const id = e.state.selection[0]
  expect(allParents(e.state.doc).get(id)).toBe(b.id)
  worldMatrix(e.state.doc, id).forEach((value, index) => expect(value).toBeCloseTo(world[index], 8))
  e.select([n.id]); e.paste(true)
  expect(allParents(e.state.doc).get(e.state.selection[0])).toBe(e.state.page)
})

test('OS clipboard paste into a frame keeps the source parent position plus 10 and centers an overflowing axis',()=>{
 const {e,b,n}=fixture();e.select([n.id]);const packet=e.exportClipboard()!;e.importClipboard(packet);e.select([b.id]);const before=e.state.doc
 e.pasteToSelection();const pasted=e.state.doc.nodes[e.state.selection[0]]
 expect(allParents(e.state.doc).get(pasted.id)).toBe(b.id);expect(pasted.transform[4]).toBeCloseTo(40.125,8);expect(pasted.transform[5]).toBeCloseTo((100-20.5)/2,8)
 e.undo();expect(e.state.doc).toEqual(before)
})
test('#4415 a page layer pasted into a smaller selected frame centers inside it and undoes once',()=>{
 const doc=blank(),frame=node('frame',100,100,160,160),pageLayer=node('rectangle',550,492,40,30)
 doc.nodes=Object.fromEntries([frame,pageLayer].map(n=>[n.id,n]));doc.pages[0].children=[frame.id,pageLayer.id]
 const e=new Editor(doc);editors.push(e)
 e.select([pageLayer.id]);e.copy();const before=e.state.doc
 e.select([frame.id]);e.pasteToSelection()
 const id=e.state.selection[0],pasted=e.state.doc.nodes[id]
 expect(allParents(e.state.doc).get(id)).toBe(frame.id)
 expect(e.state.doc.nodes[frame.id].children).toEqual([id])
 expect(pasted.transform[4]).toBeCloseTo((160-pasted.width)/2,8)
 expect(pasted.transform[5]).toBeCloseTo((160-pasted.height)/2,8)
 expect(pasted.transform[4]).toBeGreaterThanOrEqual(0);expect(pasted.transform[5]).toBeGreaterThanOrEqual(0)
 expect(pasted.transform[4]+pasted.width).toBeLessThanOrEqual(160);expect(pasted.transform[5]+pasted.height).toBeLessThanOrEqual(160)
 e.undo();expect(e.state.doc).toEqual(before);expect(e.canUndo).toBe(false)
})
test('#4415 paste replace aligns a copied page layer to the replaced target inside a frame and undoes once',()=>{
 const doc=blank(),frame=node('frame',100,100,160,160),target=node('rectangle',20,25,60,50),pageLayer=node('rectangle',600,500,40,30)
 frame.children=[target.id]
 doc.nodes=Object.fromEntries([frame,target,pageLayer].map(n=>[n.id,n]));doc.pages[0].children=[frame.id,pageLayer.id]
 const e=new Editor(doc);editors.push(e)
 e.select([pageLayer.id]);e.copy();const before=e.state.doc
 e.select([target.id]);e.pasteToSelection(true)
 const id=e.state.selection[0],pasted=e.state.doc.nodes[id]
 expect(e.state.doc.nodes[target.id]).toBeUndefined()
 expect(allParents(e.state.doc).get(id)).toBe(frame.id)
 expect(e.state.doc.nodes[frame.id].children).toEqual([id])
 expect(pasted.transform[4]).toBeCloseTo(20,8);expect(pasted.transform[5]).toBeCloseTo(25,8)
 expect(pasted.constraints).toEqual(target.constraints);expect(pasted.sizing).toEqual(target.sizing)
 e.undo();expect(e.state.doc).toEqual(before);expect(e.canUndo).toBe(false)
})
test('multiple selected frames get independent graphs in a single history action',()=>{
 const {e,b,c,n}=fixture();e.select([n.id]);e.copy();e.select([b.id,c.id]);const before=e.state.doc
 e.pasteToSelection();expect(e.state.selection).toHaveLength(2)
 expect(e.state.doc.nodes[b.id].children).toHaveLength(1);expect(e.state.doc.nodes[c.id].children).toHaveLength(1)
 const ids=e.state.selection;expect(ids[0]).not.toBe(ids[1]);expect(e.state.doc.nodes[ids[1]].transform[5]).toBeCloseTo(190.375,8)
 e.undo();expect(e.state.doc).toEqual(before)
})
test('paste replace adopts constraints, sizing and layer order and undoes atomically',()=>{
 const {e,b,n}=fixture(),target=node('rectangle',10.375,20.125,80,60)
 target.constraints={horizontal:'end',vertical:'end',referenceWidth:100,referenceHeight:100};target.sizing={...defaultSizing(),absolute:true}
 e.change('Target',d=>{d.nodes[target.id]=target;d.nodes[b.id].children.push(target.id)})
 e.select([n.id]);e.copy();e.select([target.id]);const before=e.state.doc;e.pasteToSelection(true)
 const copied=e.state.doc.nodes[e.state.selection[0]];expect(e.state.doc.nodes[target.id]).toBeUndefined();expect(copied.constraints).toEqual(target.constraints)
 expect(copied.sizing).toEqual(target.sizing);expect(copied.transform[4]).toBe(10.375);expect(copied.transform[5]).toBe(20.125);expect(copied.width).toBe(n.width)
 expect(e.state.doc.nodes[b.id].children).toEqual([copied.id]);e.undo();expect(e.state.doc).toEqual(before)
})
test('paste replace preserves copied Hug auto-layout sizing', () => {
  const doc = blank(), target = node('rectangle', 20, 25, 100, 80), pill = node('frame', 0, 0, 48, 40)
  pill.layout = { ...defaultLayout(), mode: 'horizontal' }
  pill.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  doc.nodes = { [target.id]: target, [pill.id]: pill }; doc.pages[0].children = [target.id, pill.id]
  const e = new Editor(doc); editors.push(e)
  e.select([pill.id]); e.copy(); e.select([target.id]); e.pasteToSelection(true)
  const pasted = e.state.doc.nodes[e.state.selection[0]]
  expect(e.state.doc.nodes[target.id]).toBeUndefined()
  expect(pasted.sizing).toMatchObject({ width: 'hug', height: 'hug' })
})
test('paste replace preserves auto-width text sizing and wrap semantics', () => {
  const doc = blank(), target = node('rectangle', 20, 25, 100, 80), text = node('text', 0, 0, 120, 24)
  text.text = 'Auto width text'
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  doc.nodes = { [target.id]: target, [text.id]: text }; doc.pages[0].children = [target.id, text.id]
  const e = new Editor(doc); editors.push(e)
  e.select([text.id]); e.copy(); e.select([target.id]); e.pasteToSelection(true)
  const pasted = e.state.doc.nodes[e.state.selection[0]]
  expect(pasted.kind).toBe('text')
  expect(pasted.sizing).toMatchObject({ width: 'hug', height: 'hug' })
  expect(pasted.textStyle?.wrap).toBe(false)
})
test('original out-of-frame coordinates survive clipboard roundtrip into a clipped frame',()=>{
 const {e,b,n}=fixture();e.update([n.id],{transform:[1,0,0,1,-20.125,-10.375]});e.select([n.id]);e.importClipboard(e.exportClipboard()!);e.select([b.id]);e.pasteToSelection()
 expect(e.state.doc.nodes[e.state.selection[0]].transform[4]).toBeCloseTo(-10.125,8)
 expect(e.state.doc.nodes[e.state.selection[0]].transform[5]).toBeCloseTo(-0.375,8)
})
test('invalid clipboard placement is rejected before replacing existing clipboard or document',()=>{
 const {e,n}=fixture();e.select([n.id]);const packet=JSON.parse(e.exportClipboard()!);packet.placements[n.id].transform=[1,0,0,0,0,0]
 const before=e.state.doc;expect(()=>e.importClipboard(JSON.stringify(packet))).toThrow();expect(e.state.doc).toBe(before)
})
test('foreign clipboard content without placements centers inside the selected clipped frame',()=>{
 const {e,b}=fixture()
 const source=blank('clipboard'),icon=node('rectangle',0,0,48,48)
 source.nodes[icon.id]=icon;source.pages[0].children=[icon.id]
 e.importClipboard(JSON.stringify({format:'forma-nodes',version:1,document:source,roots:[icon.id]}))
 e.select([b.id]);const before=e.state.doc
 e.pasteToSelection()
 const pasted=e.state.doc.nodes[e.state.selection[0]]
 expect(allParents(e.state.doc).get(pasted.id)).toBe(b.id)
 expect(pasted.transform[4]).toBeGreaterThanOrEqual(0)
 expect(pasted.transform[5]).toBeGreaterThanOrEqual(0)
 expect(pasted.transform[4]+pasted.width).toBeLessThanOrEqual(b.width)
 expect(pasted.transform[5]+pasted.height).toBeLessThanOrEqual(b.height)
 e.undo();expect(e.state.doc).toEqual(before)
})
