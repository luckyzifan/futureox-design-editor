import { selectionCameraBox } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { afterEach, expect, test, vi } from 'vitest'
import { blank, node, defaultLayout, defaultSizing } from './model'
import { Editor } from './engine'
import { allParents, apply, multiply, translate, worldMatrix } from './geometry'
import { canvasDropFrame, createCanvasDropIndex, insideParentFrame } from './canvas-drop'
import * as picking from './kernel/picking'
const editors:Editor[]=[]
afterEach(()=>editors.splice(0).forEach(e=>e.dispose()))
function fixture() {
 const d=blank(),a=node('frame',0,0,200,200),b=node('frame',350,0,200,200),n=node('rectangle',20.125,30.375,30,20)
 a.children=[n.id];d.nodes=Object.fromEntries([a,b,n].map(n=>[n.id,n]));d.pages[0].children=[a.id,b.id]
 const e=new Editor(d);editors.push(e);e.select([n.id]);return {e,a,b,n}
}
test('multi-selection tests each distinct frame once and rechecks it on the next pointer sample', () => {
  const doc = blank(), a = node('frame', 0, 0, 200, 200), b = node('frame', 350, 0, 200, 200)
  const leaves = Array.from({ length: 100 }, () => node('rectangle', 0, 0, 10, 10))
  const other = node('rectangle', 5, 5, 10, 10)
  a.children = leaves.map(leaf => leaf.id)
  b.children = [other.id]
  doc.pages[0].children = [a.id, b.id]
  doc.nodes = Object.fromEntries([a, b, ...leaves, other].map(n => [n.id, n]))
  const fill = vi.spyOn(picking, 'kernelFillWorld')
  try {
    expect(insideParentFrame(doc, a.children, { x: 3, y: 3 })).toBe(true)
    expect(fill).toHaveBeenCalledTimes(1)
    expect(insideParentFrame(doc, [...a.children, other.id], { x: 3, y: 3 })).toBe(false)
    expect(fill).toHaveBeenCalledTimes(3)
    expect(insideParentFrame(doc, a.children, { x: 390, y: 30 })).toBe(false)
    expect(fill).toHaveBeenCalledTimes(4)
    expect(insideParentFrame(doc, a.id, { x: 3, y: 3 })).toBe(false)
  } finally { fill.mockRestore() }
})

test('dropping into an affine frame preserves world geometry and is one undo with the move',()=>{
 const {e,a,b,n}=fixture();e.update([b.id],{transform:[1,.125,-.25,1,350,0]});const before=e.state.doc
 e.begin('Drag');e.preview({[n.id]:{transform:multiply(translate(360,40),n.transform)}})
 const world=worldMatrix(e.state.doc,n.id),point=apply(world,{x:15,y:10})
 expect(canvasDropFrame(e.state.doc,e.state.page,[n.id],point)).toBe(b.id)
 e.finishCanvasMove(point);e.commit();expect(allParents(e.state.doc).get(n.id)).toBe(b.id)
 worldMatrix(e.state.doc,n.id).forEach((v,i)=>expect(v).toBeCloseTo(world[i],11))
 e.undo();expect(e.state.doc).toEqual(before);expect(e.state.doc.nodes[a.id].children).toEqual([n.id])
})
test.each([false, true])('the oversized policy preserves target eligibility (allowOversize=%s)', allowOversize => {
 const {e,a,b,n}=fixture()
 const drop=(id:string,x:number,y:number)=>canvasDropFrame(e.state.doc,e.state.page,[id],{x,y},false,undefined,{allowOversize})
 e.update([b.id],{locked:true})
 expect(drop(n.id,380,40)).toBeUndefined()
 expect(drop(a.id,40,40)).toBeUndefined()
 const hidden=node('frame',300,0,80,80)
 e.change('Clipped frame',d=>{d.nodes[hidden.id]=hidden;d.nodes[a.id].children.push(hidden.id)})
 expect(drop(n.id,310,30)).toBeUndefined()
 e.update([b.id],{locked:false});e.select([b.id]);e.createComponent();e.duplicate()
 const instance=e.state.selection[0]
 e.update([instance],{transform:[1,0,0,1,700,0]})
 expect(drop(n.id,730,40)).toBeUndefined()
})
test('an oversized terminal placement also works without a published move preview',()=>{
 const {e,b,n}=fixture()
 e.update([n.id],{width:280,height:240})
 const before=e.state.doc
 e.begin('Drop into frame')
 e.preview({[n.id]:{transform:[1,0,0,1,370,40]}})
 const world=worldMatrix(e.state.doc,n.id)
 e.finishCanvasMove({x:460,y:80},false,false,false,true)
 e.commit()
 expect(allParents(e.state.doc).get(n.id)).toBe(b.id)
 expect(worldMatrix(e.state.doc,n.id)).toEqual(world)
 expect(e.state.doc.nodes[b.id].clip).toBe(true)
 e.undo();expect(e.state.doc).toEqual(before)
})
test.each([false, true])('dragging out of auto layout restores sizing and world position with published parents %s', reusePublishedParents => {
 const {e,a,n}=fixture();e.update([a.id],{layout:{...defaultLayout(),mode:'horizontal'}});const before=e.state.doc
 e.begin('Drag out');e.previewFreeMove([n.id],true,reusePublishedParents);expect(e.state.doc.nodes[n.id].sizing?.absolute).toBe(true)
 e.preview({[n.id]:{transform:[1,0,0,1,240.125,280.375]}})
 const world=worldMatrix(e.state.doc,n.id);e.finishCanvasMove({x:250,y:290});e.commit()
 expect(allParents(e.state.doc).get(n.id)).toBe(e.state.page);expect(worldMatrix(e.state.doc,n.id)).toEqual(world)
 expect(e.state.doc.nodes[n.id].sizing).toEqual(before.nodes[n.id].sizing)
 e.undo();expect(e.state.doc).toEqual(before)
})

test('a held drag reparents only its visible draft; every sample uses the original basis and cancel restores clipping',()=>{
 const {e,a,b,n}=fixture(),before=e.state.doc
 e.begin('Held drag');e.preview({[n.id]:{transform:[1,0,0,1,380.125,40.375]}})
 e.previewMoveParent([n.id],{x:395,y:50});expect(allParents(e.state.doc).get(n.id)).toBe(b.id)
 const world=worldMatrix(e.state.doc,n.id)
 e.preview({[n.id]:{transform:[1,0,0,1,380.125,40.375]}});e.previewMoveParent([n.id],{x:395,y:50})
 expect(worldMatrix(e.state.doc,n.id)).toEqual(world);expect(e.state.version).toBe(0)
 e.cancel();expect(e.state.doc).toBe(before);expect(e.state.doc.nodes[a.id].clip).toBe(true)
})

test('gesture index uses current frame geometry and visibility rather than cached pixels',()=>{
 const {e,b,n}=fixture(),index=createCanvasDropIndex(e.state.doc,e.state.page)
 e.update([b.id],{transform:[1,0,0,1,700.125,0]})
 expect(canvasDropFrame(e.state.doc,e.state.page,[n.id],{x:730,y:40},false,index)).toBe(b.id)
 expect(canvasDropFrame(e.state.doc,e.state.page,[n.id],{x:380,y:40},false,index)).toBeUndefined()
 e.update([b.id],{visible:false});expect(canvasDropFrame(e.state.doc,e.state.page,[n.id],{x:730,y:40},false,index)).toBeUndefined()
})

test('Figma drop pruning respects live clips and keeps the painter order of reachable frames', () => {
  const { e, a, b, n } = fixture()
  const nested = node('frame', 230, 25, 95, 90)
  e.change('Frame outside its parent', d => {
    d.nodes[nested.id] = nested
    d.nodes[a.id].children.push(nested.id)
    d.nodes[a.id].clip = true
  })
  const page = e.state.page, index = createCanvasDropIndex(e.state.doc, page)
  const drop = (x: number, y: number, prune: boolean) =>
    canvasDropFrame(e.state.doc, page, [n.id], { x, y }, false, index, { pruneClippedRoots: prune })
  expect(drop(255, 45, true)).toBe(drop(255, 45, false))
  expect(drop(255, 45, true)).toBeUndefined()
  expect(drop(380, 45, true)).toBe(b.id)
  e.update([a.id], { clip: false })
  expect(drop(255, 45, true)).toBe(nested.id)
})

test.each(['group','vector'] as const)('ordinary drag preserves %s membership and sibling order outside the enclosing frame',kind=>{
 const {e,a,b,n}=fixture(),group=node(kind,0,0,100,100),sibling=node('rectangle',50,50,10,10)
 if(kind==='vector')group.booleanOperation='union'
 e.change('Nested member',d=>{group.children=[n.id,sibling.id];d.nodes[group.id]=group;d.nodes[sibling.id]=sibling;d.nodes[a.id].children=[group.id]})
 const before=e.state.doc,move={ids:[n.id],point:{x:395,y:50},force:false,preserveParent:false}
 e.begin('Drag member');e.preview({[n.id]:{transform:[1,0,0,1,380.125,40.375]}},move)
 expect(allParents(e.state.doc).get(n.id)).toBe(group.id)
 e.finishCanvasMove(move.point);e.commit()
 expect(e.state.doc.nodes[group.id].children).toEqual([n.id,sibling.id]);expect(e.state.doc.nodes[b.id].children).toEqual([])
 expect(worldMatrix(e.state.doc,n.id)[4]).toBe(380.125)
 const after=e.state.doc;e.undo();expect(e.state.doc).toEqual(before);e.redo();expect(e.state.doc).toEqual(after)
 // An explicit forced drop can still extract a member.
 e.begin('Explicit placement');e.preview({[n.id]:{transform:[1,0,0,1,380.125,40.375]}},{...move,force:true})
 e.finishCanvasMove(move.point,true);e.commit();expect(allParents(e.state.doc).get(n.id)).toBe(b.id)
})

test('release commits the flushed placement without a second hit test against the resized target',()=>{
 const {e,a,b,n}=fixture(),overlap=node('frame',350,0,200,200)
 // A Hug target shrinks around the temporarily absolute moved child. A second
 // drop query against that new size would choose the frame underneath instead.
 e.change('Overlapping target',d=>{d.nodes[overlap.id]=overlap;d.pages[0].children.push(overlap.id)
  d.nodes[overlap.id].layout={...defaultLayout(),mode:'horizontal'}
  d.nodes[overlap.id].sizing={...defaultSizing(),width:'hug',height:'hug',minWidth:200,minHeight:200}})
 const move={ids:[n.id],point:{x:395,y:50},force:true,preserveParent:false},before=e.state.doc
 e.begin('Placement');e.preview({[n.id]:{transform:[1,0,0,1,380.125,40.375]}},move)
 const parent=allParents(e.state.doc).get(n.id),order=[...e.state.doc.nodes[parent!].children]
 expect(parent).toBe(overlap.id);e.finishCanvasMove(move.point,true);e.commit()
 expect(allParents(e.state.doc).get(n.id)).toBe(parent);expect(e.state.doc.nodes[parent!].children).toEqual(order)
 expect(e.state.doc.nodes[a.id].children).toEqual([]);expect(e.state.doc.nodes[b.id].children).toEqual([])
 e.undo();expect(e.state.doc).toEqual(before)
})

test('rotating a full-bleed child does not expel it on the next drag inside its frame', () => {
  const { e, a, b, n } = fixture()
  const c = Math.cos(.22), s = Math.sin(.22)
  e.update([n.id], { width: 200, height: 200, transform: [c, s, -s, c, 24, -20] })
  const doc = e.state.doc, page = e.state.page
  for (const index of [undefined, createCanvasDropIndex(doc, page)]) {
    expect(canvasDropFrame(doc, page, [n.id], { x: 105, y: 100 }, false, index, { retainMembership: true })).toBe(a.id)
    expect(canvasDropFrame(doc, page, [n.id], { x: 240, y: 100 }, false, index, { retainMembership: true })).toBeUndefined()
    // Rotated linear 200x200 axes fit the equal-size sibling frame consistently
    // with the page-root admission rule (#6138).
    expect(canvasDropFrame(doc, page, [n.id], { x: 430, y: 100 }, false, index, { retainMembership: true })).toBe(b.id)
    expect(canvasDropFrame(doc, page, [n.id], { x: 430, y: 100 }, true, index, { retainMembership: true })).toBe(b.id)
  }
  e.begin('Move rotated child')
  e.preview({ [n.id]: { transform: [c, s, -s, c, 29, -20] } })
  e.finishCanvasMove({ x: 105, y: 100 })
  e.commit()
  expect(allParents(e.state.doc).get(n.id)).toBe(a.id)
  e.undo()
  expect(e.state.doc.nodes[n.id].transform).toEqual(doc.nodes[n.id].transform)
})

test('#6138 rotated cross-frame and page-root drop admission use the same linear axis lengths', () => {
  const doc = blank('rotated cross-frame drop')
  const a = node('frame', 0, 0, 200, 200), b = node('frame', 300, 0, 120, 120)
  const child = node('rectangle', 0, 0, 100, 100)
  const angle = Math.PI / 4, c = Math.cos(angle), s = Math.sin(angle)
  child.transform = [c, s, -s, c, 330, 10]
  doc.nodes = { [a.id]: a, [b.id]: b, [child.id]: child }
  doc.pages[0].children = [a.id, b.id, child.id]
  const editor = new Editor(doc); editors.push(editor)
  const point = { x: 360, y: 60 }
  // Page-root drag into the 120x120 frame is admitted by the 100x100 linear axes.
  expect(canvasDropFrame(editor.state.doc, editor.state.page, [child.id], point)).toBe(b.id)
  // The same rotated layer dragged from sibling frame A must get the same verdict,
  // even though its 45° world AABB is 141.4x141.4.
  editor.change('Nest in frame A', draft => {
    draft.nodes[a.id].children.push(child.id)
    draft.pages[0].children = draft.pages[0].children.filter(id => id !== child.id)
  })
  expect(canvasDropFrame(editor.state.doc, editor.state.page, [child.id], point)).toBe(b.id)
  // Genuinely oversized rotated dimensions are still refused in both positions.
  editor.change('Widen rotated layer', draft => { draft.nodes[child.id].width = 140 })
  expect(canvasDropFrame(editor.state.doc, editor.state.page, [child.id], point)).toBeUndefined()
  editor.change('Return to page root', draft => {
    draft.nodes[a.id].children = []
    draft.pages[0].children.push(child.id)
  })
  expect(canvasDropFrame(editor.state.doc, editor.state.page, [child.id], point)).toBeUndefined()
})

test('#5382 Sketch uses current group geometry for camera and drop admission', () => {
  const old = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'sketch' })
  try {
    const doc = blank(), group = node('group', 0, 0, 800, 500), child = node('rectangle', 310, 60, 25, 20)
    const frame = node('frame', 300, 50, 100, 100)
    group.children = [child.id]
    doc.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child }
    doc.pages[0].children = [frame.id, group.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([group.id])
    expect(selectionCameraBox(editor)).toEqual({ x: 310, y: 60, width: 25, height: 20 })
    expect(canvasDropFrame(editor.state.doc, editor.state.page, [group.id], { x: 318, y: 66 })).toBe(frame.id)
  } finally { interfacePreference.set({ uiMode: old }) }
})

test('#5382 a previewed drop clears stale absolute sizing and reveals the destination on commit', () => {
  const old = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'sketch' })
  try {
    const { e, a, b, n } = fixture()
    e.change('Stack', draft => {
      draft.nodes[a.id].layout = defaultLayout()
      draft.nodes[n.id].sizing = { ...defaultSizing(), absolute: true }
    })
    e.setLayerExpanded(b.id, false, 'sketch')
    const move = { ids: [n.id], point: { x: 390, y: 42 }, force: false, preserveParent: false }
    const before = e.state.doc
    e.begin('Drag to collapsed frame')
    e.preview({ [n.id]: { transform: translate(380, 30) } }, move)
    expect(e.isLayerExpanded(b.id, 'sketch')).toBe(false)
    e.finishCanvasMove(move.point)
    e.commit()
    expect(allParents(e.state.doc).get(n.id)).toBe(b.id)
    expect(e.isLayerExpanded(b.id, 'sketch')).toBe(true)
    expect(e.state.doc.nodes[n.id].sizing?.absolute).toBeFalsy()
    expect(e.state.selection).toEqual([n.id])
    e.undo()
    expect(e.state.doc).toEqual(before)
  } finally { interfacePreference.set({ uiMode: old }) }
})
