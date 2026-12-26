// Actual Editor + real WASM on a fresh blank document. jsdom is not native pointer/GPU acceptance.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, defaultLayout, uid } from './model'
import { useUtilityTools } from './utility-tools'
import { CanvasScrollbars } from './CanvasScrollbars'
import { CanvasGuides } from './CanvasGuides'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { canvasActions, CanvasAction, ActionOutcome } from './canvas-action-diagnostics'
import { interfacePreference } from './interface-preference'
let editor:Editor,root:Root,host:HTMLDivElement,dom:any,utility:ReturnType<typeof useUtilityTools>,target:string|null
const view={x:0,y:0,zoom:1},size={width:800,height:600}
function Harness(){utility=useUtilityTools(editor,editor.state.tool,()=>target,1);return <svg>{utility.overlay}</svg>}
const event=(x=40,y=40)=>({pointerId:1,button:0,isPrimary:true,clientX:x,clientY:y,shiftKey:false,altKey:false,ctrlKey:false,metaKey:false} as React.PointerEvent)
function fire(el:Element,type:string,x=40,y=40){const e=new dom.window.MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button:0});Object.defineProperty(e,'pointerId',{value:1});el.dispatchEvent(e)}
const outcomes=(code:number)=>canvasActions(editor).snapshot().rows.filter(r=>r.actionCode===code&&r.actionPhase===2)
async function hoverSmart(x = 40, y = 40) {
  await act(async () => window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true })))
}
beforeEach(()=>{dom=new JSDOM('<!doctype html><body></body>',{url:'https://design.invalid'});for(const n of ['window','document','navigator','HTMLElement','Node','Element','Event','KeyboardEvent'])vi.stubGlobal(n,n==='window'?dom.window:dom.window[n]);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);dom.window.coreDesktop={renderDiagnostics:true,renderDiagnosticsDetail:true};vi.spyOn(console,'log').mockImplementation(()=>{});dom.window.Element.prototype.setPointerCapture=()=>{};dom.window.Element.prototype.hasPointerCapture=()=>false;dom.window.Element.prototype.releasePointerCapture=()=>{};host=document.createElement('div');document.body.append(host);root=createRoot(host);editor=new Editor(blank('fresh'));target=null})
afterEach(async()=>{await act(async()=>root.unmount());editor.dispose();interfacePreference.reset();dom.window.close();vi.restoreAllMocks();vi.unstubAllGlobals()})
async function renderUtility(tool:any){editor.set({tool});await act(async()=>root.render(<Harness/>))}
async function gesture(){await act(async()=>{utility.start(event(),{x:40,y:40},1);utility.end(event(),{x:40,y:40})})}
test('fresh canvas cuts an open stroke and subtracts a filled shape, each with one undo',async()=>{expect(Object.keys(editor.state.doc.nodes)).toHaveLength(0);const line=node('line',10,10,100,100);line.fills=[];editor.change('fixture',d=>{d.nodes[line.id]=line;d.pages[0].children.push(line.id)});target=line.id;await renderUtility('eraser');await gesture();expect(editor.state.doc.nodes[line.id].kind).toBe('vector');expect(editor.state.doc.nodes[line.id].network!.edges.length).toBeGreaterThan(1);expect(outcomes(CanvasAction.eraser).at(-1)?.actionOutcome).toBe(ActionOutcome.committed);editor.undo();expect(editor.state.doc.nodes[line.id].kind).toBe('line');const shape=node('rectangle');shape.fills=[paint('#ff0000')];editor.change('fixture',d=>{d.nodes[shape.id]=shape;d.pages[0].children.push(shape.id)});target=shape.id;await renderUtility('eraser');await gesture();expect(editor.state.doc.nodes[shape.id].kind).toBe('vector');expect(editor.state.doc.nodes[shape.id].fills[0].color).toBe('#ff0000');expect(outcomes(CanvasAction.eraser).at(-1)?.actionOutcome).toBe(ActionOutcome.committed);editor.undo();expect(editor.state.doc.nodes[shape.id].kind).toBe('rectangle')})
test('board creation commits and a cancelled second creation leaves no nodes',async()=>{await renderUtility('shape-whiteboard-square');await gesture();expect(Object.keys(editor.state.doc.nodes).length).toBeGreaterThan(0);expect(outcomes(CanvasAction.boardCreate).at(-1)?.actionOutcome).toBe(ActionOutcome.committed);const count=Object.keys(editor.state.doc.nodes).length;await renderUtility('shape-whiteboard-square');await act(async()=>{utility.start(event(),{x:40,y:40},1);utility.cancel()});expect(Object.keys(editor.state.doc.nodes)).toHaveLength(count);expect(outcomes(CanvasAction.boardCreate).at(-1)?.actionOutcome).toBe(ActionOutcome.cancelled)})
test('measure commits one persistent redline and undo removes it',async()=>{await renderUtility('measure');const before=editor.state.doc;await act(async()=>{utility.start(event(),{x:40,y:40},1);utility.end(event(90,80),{x:90,y:80})});expect(outcomes(CanvasAction.measure).at(-1)?.actionOutcome).toBe(ActionOutcome.committed);expect(editor.state.doc.fdCompatibility?.extensions?.['design.futureox/dev-measures']).toBeTruthy();editor.undo();expect(editor.state.doc).toEqual(before)})
test('scrollbar keyboard and thumb change view but never document revision',async()=>{const entry={id:'frame',parent:'page',matrix:[1,0,0,1,0,0] as [number,number,number,number,number,number],bounds:{x:0,y:0,width:2000,height:1600},depth:0,ancestors:[],locked:false};await act(async()=>root.render(<CanvasScrollbars editor={editor} entries={[entry]} view={view} size={size}/>));const el=host.querySelector('[role=scrollbar]')!;await act(async()=>el.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})));expect(editor.state.view.x).not.toBe(0);expect(editor.state.version).toBe(0);expect(outcomes(CanvasAction.scrollbar).at(-1)?.actionOutcome).toBe(ActionOutcome.observed);const thumb=el.querySelector('.canvas-scrollbar-thumb')!;await act(async()=>{fire(thumb,'pointerdown');fire(el,'pointermove',90);fire(el,'pointerup',90)});expect(outcomes(CanvasAction.scrollbar).at(-1)?.motionObserved).toBe(1)})
test('ruler guide drag rounds position, then undo restores blank canvas',async()=>{editor.set({rulers:true});await act(async()=>root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={()=>false}/>));const layer=host.querySelector('.canvas-guide-layer')!;vi.spyOn(layer,'getBoundingClientRect').mockReturnValue({left:0,top:0,right:800,bottom:600,width:800,height:600,x:0,y:0,toJSON(){}});await act(async()=>{fire(host.querySelector('[data-testid=horizontal-ruler]')!,'pointerdown',40,5);fire(layer,'pointermove',40,80.4);fire(layer,'pointerup',40,80.4)});expect(editor.state.doc.pages[0].guides?.[0].position).toBe(80);expect(outcomes(CanvasAction.guide).at(-1)?.actionOutcome).toBe(ActionOutcome.committed);editor.undo();expect(editor.state.doc.pages[0].guides?.length||0).toBe(0)})
test('layout padding gesture resolves snap and commits actual layout change',async()=>{const frame=node('frame',0,0,300,200);frame.layout={...defaultLayout(),mode:'horizontal'};editor.change('fixture',d=>{d.nodes[frame.id]=frame;d.pages[0].children.push(frame.id)});editor.select([frame.id]);await act(async()=>root.render(<CanvasLayoutHandles editor={editor} view={view} size={size} visible/>));const handle=host.querySelector('[data-testid^=layout-handle-]')!,layer=host.querySelector('.canvas-layout-handles')!;expect(handle).not.toBeNull();const version=editor.state.version;await act(async()=>{fire(handle,'pointerdown',40,40);fire(layer,'pointermove',60,60);fire(layer,'pointerup',60,60)});expect(editor.state.version).toBeGreaterThan(version);expect(outcomes(CanvasAction.layoutHandle).at(-1)?.actionOutcome).toBe(ActionOutcome.committed)})

test('eraser cannot remove locked targets',async()=>{const line=node('line');line.fills=[];line.locked=true;editor.change('fixture',d=>{d.nodes[line.id]=line;d.pages[0].children.push(line.id)});target=line.id;await renderUtility('eraser');const version=editor.state.version;await gesture();expect(editor.state.version).toBe(version);expect(editor.state.doc.nodes[line.id]).toBeDefined();expect(outcomes(CanvasAction.eraser).at(-1)?.actionOutcome).toBe(ActionOutcome.blocked)})
test('lasso selection and bend use real authored scene state, not handler returns',async()=>{const line=node('line',20,20,80,80);line.fills=[];editor.change('fixture',d=>{d.nodes[line.id]=line;d.pages[0].children.push(line.id)});await renderUtility('vector-lasso');await act(async()=>{utility.start(event(0,0),{x:0,y:0},1);for(const [x,y] of [[200,0],[200,200],[0,200],[0,0]])utility.move(event(x,y),{x,y});utility.end(event(0,0),{x:0,y:0})});expect(editor.state.selection).toContain(line.id);expect(outcomes(CanvasAction.lasso).at(-1)?.selectionChanged).toBe(1);target=line.id;await renderUtility('bend');const version=editor.state.version;await act(async()=>{utility.start(event(60,60),{x:60,y:60},1);utility.end(event(80,40),{x:80,y:40})});expect(editor.state.version).toBeGreaterThan(version);expect(outcomes(CanvasAction.bend).at(-1)?.actionOutcome).toBe(ActionOutcome.committed)})
test('smart selection gap handle snaps, commits and undo restores transforms',async()=>{const {CanvasSmartSelection}=await import('./CanvasSmartSelection');const nodes=[node('rectangle',20,20,40,40),node('rectangle',100,20,40,40),node('rectangle',180,20,40,40)];editor.change('fixture',d=>{for(const n of nodes){d.nodes[n.id]=n;d.pages[0].children.push(n.id)}});editor.select(nodes.map(n=>n.id));const before=editor.state.doc;await act(async()=>root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible/>));await hoverSmart(80,40);const layer=host.querySelector('.canvas-smart-selection')!,handle=host.querySelector('[data-testid=smart-gap-x]')!;expect(handle).not.toBeNull();await act(async()=>{fire(handle,'pointerdown',80,40);fire(layer,'pointermove',95.4,40);fire(layer,'pointerup',95.4,40)});expect(editor.state.doc.nodes[nodes[1].id].transform[4]-editor.state.doc.nodes[nodes[0].id].transform[4]).toBe(95);expect(outcomes(CanvasAction.smartSelection).at(-1)?.actionOutcome).toBe(ActionOutcome.committed);editor.undo();expect(editor.state.doc).toBe(before)})

test('Figma smart selection gap drag redistributes all gaps and keeps handles after release',async()=>{
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  const nodes = [node('rectangle', 20, 20, 40, 40), node('rectangle', 80, 20, 40, 40), node('rectangle', 140, 20, 40, 40)]
  editor.change('fixture', d => { for (const n of nodes) { d.nodes[n.id] = n; d.pages[0].children.push(n.id) } })
  editor.select(nodes.map(n => n.id))
  const before = editor.state.doc
  const render = () => act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await render()
  await hoverSmart(70, 40)
  const layer = host.querySelector('.canvas-smart-selection')!, handle = host.querySelector('[data-testid=smart-gap-x]')!
  expect(handle).not.toBeNull()
  expect(host.querySelectorAll('[data-testid=smart-gap-x]')).toHaveLength(2)
  await act(async () => {
    fire(handle, 'pointerdown', 70, 40)
    fire(layer, 'pointermove', 90, 40)
    fire(layer, 'pointerup', 90, 40)
  })
  const xs = nodes.map(n => editor.state.doc.nodes[n.id].transform[4])
  expect(xs).toEqual([20, 100, 180])
  expect(xs[1] - xs[0] - 40).toBe(40)
  expect(xs[2] - xs[1] - 40).toBe(40)
  expect(editor.state.selection).toEqual(nodes.map(n => n.id))
  await render()
  expect(host.querySelectorAll('[data-testid=smart-gap-x]')).toHaveLength(2)
  expect(outcomes(CanvasAction.smartSelection).at(-1)?.actionOutcome).toBe(ActionOutcome.committed)
  editor.undo()
  expect(editor.state.doc).toBe(before)
})

test('Sketch spacing controls hide when a selection fits inside a handle and return on zoom', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const shapes = [20, 60, 100].map(x => node('rectangle', x, 20, 20, 20))
  editor.change('row fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select(shapes.map(shape => shape.id))
  const render = (zoom: number) => act(async () =>
    root.render(<CanvasSmartSelection editor={editor} view={{ ...view, zoom }} size={size} visible />))
  const handles = () => host.querySelectorAll('[data-testid="smart-reorder"],[data-testid="smart-gap-x"]')
  await render(0.02)
  expect(handles()).toHaveLength(0)
  await render(1)
  expect(handles()).toHaveLength(0)
  await hoverSmart(40, 30)
  expect(handles()).toHaveLength(5)
  const dot = host.querySelector<SVGCircleElement>('[data-testid="smart-reorder"]')!
  expect(Number(dot.getAttribute('cx'))).toBe(view.x + 30)
  expect(editor.state.selection).toEqual(shapes.map(shape => shape.id))
})

test('a selected Sketch layer exposes and edits the rest of its evenly spaced row', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const shapes = [
    node('rectangle', 10, 12, 30, 40),
    node('rectangle', 50, 18, 50, 30),
    node('rectangle', 110, 4, 20, 60),
  ]
  editor.change('row fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select([shapes[0].id])
  const before = editor.state.doc
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(45, 30)
  const selectedDot = host.querySelector<SVGCircleElement>('[data-node-id="' + shapes[0].id + '"]')!
  expect(selectedDot).toBeTruthy()
  const dx = Number(selectedDot.getAttribute('cx')) - (view.x + 25 * view.zoom)
  const dy = Number(selectedDot.getAttribute('cy')) - (view.y + 32 * view.zoom)
  expect(Math.hypot(dx, dy)).toBeGreaterThan(5)
  const overlay = host.querySelector('.canvas-smart-selection')!
  const handle = host.querySelector('[data-testid="smart-gap-x"]')
  expect(handle).not.toBeNull()
  await act(async () => {
    fire(handle!, 'pointerdown', 45, 30)
    fire(overlay, 'pointermove', 50, 30)
    fire(overlay, 'pointerup', 50, 30)
  })
  expect(shapes.map(shape => editor.state.doc.nodes[shape.id].transform[4])).toEqual([10, 55, 115])
  expect(editor.state.selection).toEqual([shapes[0].id])
  editor.undo()
  expect(editor.state.doc).toBe(before)
})

// #5504: undo restores the selection but must clear inferred hover handles.
test('Sketch smart selection hover handles clear on undo instead of lingering outside the box', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const shapes = [
    node('rectangle', 10, 12, 30, 40),
    node('rectangle', 50, 18, 50, 30),
    node('rectangle', 110, 4, 20, 60),
  ]
  editor.change('row fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  await act(async () => editor.change('move row', doc => {
    for (const shape of shapes) doc.nodes[shape.id].transform = [1, 0, 0, 1, shape.transform[4] + 5, 12]
  }))
  editor.select([shapes[0].id])
  const render = () => act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await render()
  await hoverSmart(45, 30)
  const handles = () => host.querySelectorAll('[data-testid="smart-reorder"],[data-testid="smart-gap-x"]')
  expect(handles().length).toBeGreaterThan(0)
  await act(async () => editor.undo())
  await render()
  expect(handles()).toHaveLength(0)
})

test('smart selection gap handle supports negative spacing without clamping to zero and undoes in one step', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const nodes = [node('rectangle', 20, 20, 40, 40), node('rectangle', 80, 20, 40, 40), node('rectangle', 140, 20, 40, 40)]
  editor.change('fixture', d => {
    for (const n of nodes) {
      d.nodes[n.id] = n
      d.pages[0].children.push(n.id)
    }
  })
  editor.select(nodes.map(n => n.id))
  const before = editor.state.doc
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(70, 40)
  const layer = host.querySelector('.canvas-smart-selection')!
  const handle = host.querySelector('[data-testid="smart-gap-x"]')!
  expect(handle).not.toBeNull()
  // Initial gap is 20 (x=20..60, 80..120, 140..180); drag left by 30 changes
  // only the grabbed gap to -10; the trailing gap stays 20 -> x = 20, 50, 110.
  await act(async () => {
    fire(handle, 'pointerdown', 70, 40)
    fire(layer, 'pointermove', 40, 40)
    fire(layer, 'pointerup', 40, 40)
  })
  expect(nodes.map(n => editor.state.doc.nodes[n.id].transform[4])).toEqual([20, 50, 110])
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  expect(host.querySelector('[data-testid="smart-gap-x"]')).not.toBeNull()
  editor.undo()
  expect(editor.state.doc).toBe(before)
})

test('ruler context menu removes the editable guides of one axis in one undo',async()=>{
 interfacePreference.set({uiMode:'sketch'})
 editor.set({rulers:true})
 const frame=node('frame',50,60,120,90), locked=node('frame',210,60,120,90)
 locked.locked=true; locked.guides=[{id:uid(),axis:'y',position:40}]
 editor.change('fixture',d=>{d.nodes[frame.id]=frame;d.nodes[locked.id]=locked;d.pages[0].children.push(frame.id,locked.id)
  d.pages[0].guides=[{id:uid(),axis:'y',position:80},{id:uid(),axis:'y',position:200},{id:uid(),axis:'x',position:120}]
  d.nodes[frame.id].guides=[{id:uid(),axis:'y',position:100},{id:uid(),axis:'x',position:60}]})
 await act(async()=>root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={()=>false}/>))
 const layer=host.querySelector('.canvas-guide-layer')!
 vi.spyOn(layer,'getBoundingClientRect').mockReturnValue({left:0,top:0,right:800,bottom:600,width:800,height:600,x:0,y:0,toJSON(){}})
 await act(async()=>host.querySelector('[data-testid=horizontal-ruler]')!.dispatchEvent(new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:120,clientY:10,button:2})))
 const menu=document.querySelector('.guide-ruler-menu')!
 expect(menu.getAttribute('role')).toBe('menu')
 expect([...menu.querySelectorAll('button')].some(button=>button.textContent?.includes('重置标尺原点'))).toBe(true)
 const item=menu.querySelector('button')!
 expect(item.textContent).toContain('移除全部横向参考线（3）')
 await act(async()=>item.click())
 expect(editor.state.doc.pages[0].guides?.map(g=>g.axis)).toEqual(['x'])
 expect(editor.state.doc.nodes[frame.id].guides?.map(g=>g.axis)).toEqual(['x'])
 expect(editor.state.doc.nodes[locked.id].guides).toEqual(locked.guides)
 expect(editor.canUndo).toBe(true)
 expect(outcomes(CanvasAction.guide).at(-1)?.actionOutcome).toBe(ActionOutcome.committed)
 editor.undo()
 expect(editor.state.doc.pages[0].guides?.length).toBe(3);expect(editor.state.doc.nodes[frame.id].guides?.length).toBe(2)
})
test('ruler menu stays inert without guides of that axis and Escape closes it',async()=>{
 interfacePreference.set({uiMode:'sketch'})
 editor.set({rulers:true})
 editor.change('fixture',d=>{d.pages[0].guides=[{id:uid(),axis:'y',position:80}]})
 await act(async()=>root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={()=>false}/>))
 const layer=host.querySelector('.canvas-guide-layer')!
 vi.spyOn(layer,'getBoundingClientRect').mockReturnValue({left:0,top:0,right:800,bottom:600,width:800,height:600,x:0,y:0,toJSON(){}})
 const version=editor.state.version
 await act(async()=>host.querySelector('[data-testid=vertical-ruler]')!.dispatchEvent(new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:10,clientY:120,button:2})))
 const menu=document.querySelector('.guide-ruler-menu')!
 expect(menu.querySelector('button')!.disabled).toBe(true)
 await act(async()=>menu.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true})))
 expect(document.querySelector('.guide-ruler-menu')).toBeNull()
 expect(editor.state.version).toBe(version);expect(editor.state.doc.pages[0].guides?.length).toBe(1)
})

test('uneven multi-select shows Tidy Up immediately without hover and equal spacing reveals gap bands while dragging', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  const nodes = [node('rectangle', 0, 20, 40, 40), node('rectangle', 100, 20, 40, 40), node('rectangle', 180, 20, 40, 40)]
  editor.change('fixture', doc => {
    for (const shape of nodes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select(nodes.map(shape => shape.id))
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  // #6127: selection alone reveals Tidy Up; no pointer hover is required.
  const tidy = host.querySelector<HTMLButtonElement>('[data-testid="canvas-tidy-up"]')
  expect(tidy).not.toBeNull()
  expect(host.querySelector('[data-testid="smart-gap-x"]')).toBeNull()
  expect(tidy!.style.left).toBe('0px')
  expect(tidy!.style.transform).toContain('translate3d(')
  await act(async () => tidy!.click())
  expect(nodes.map(shape => editor.state.doc.nodes[shape.id].transform[4])).toEqual([0, 90, 180])
  expect(host.querySelector('[data-testid="canvas-tidy-up"]')).toBeNull()
  await hoverSmart(40, 40)
  expect(host.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(2)
  const layer = host.querySelector('.canvas-smart-selection')!
  const handle = host.querySelector('[data-testid="smart-gap-x"]')!
  await act(async () => {
    fire(handle, 'pointerdown', 70, 40)
    fire(layer, 'pointermove', 90, 40)
  })
  expect(host.querySelectorAll('[data-testid="smart-gap-band-x"]')).toHaveLength(2)
  expect(host.querySelector('text')?.textContent).toBe('70')
  await act(async () => fire(layer, 'pointerup', 90, 40))
  expect(host.querySelector('[data-testid="smart-gap-band-x"]')).toBeNull()
})

test('Tidy Up appears when a 3+ layer selection is made after mount without pointer movement', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  const nodes = [
    node('rectangle', 0, 20, 40, 40), node('rectangle', 100, 20, 40, 40),
    node('rectangle', 180, 20, 40, 40), node('rectangle', 260, 20, 40, 40),
  ]
  editor.change('fixture', doc => {
    for (const shape of nodes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select([nodes[0].id])
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  expect(host.querySelector('[data-testid="canvas-tidy-up"]')).toBeNull()
  await act(async () => { editor.select(nodes.map(shape => shape.id)) })
  expect(host.querySelector('[data-testid="canvas-tidy-up"]')).not.toBeNull()
})

test('layout padding hover draws the padding band and a value capsule', async () => {
  const frame = node('frame', 0, 0, 300, 200)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  editor.change('fixture', doc => {
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
  })
  editor.select([frame.id])
  await act(async () => root.render(<CanvasLayoutHandles editor={editor} view={view} size={size} visible />))
  const handle = host.querySelector('[data-testid="layout-handle-top"]')!
  expect(host.querySelector('[data-testid="layout-highlight-top"]')).toBeNull()
  await act(async () => fire(handle, 'pointerover', 150, 16))
  const band = host.querySelector('[data-testid="layout-highlight-top"]')
  expect(band).not.toBeNull()
  expect(band!.getAttribute('fill')).toBe('rgba(242,78,170,0.28)')
  const capsule = host.querySelector<HTMLElement>('[data-testid="layout-value-capsule"]')
  expect(capsule?.textContent).toBe('16')
  expect(capsule?.style.left).toBe('0px')
  expect(capsule?.style.transform).toContain('translate3d(')
  interfacePreference.set({ uiMode: 'sketch' })
  await act(async () => root.render(<CanvasLayoutHandles editor={editor} view={view} size={size} visible uiMode="sketch" />))
  await act(async () => fire(host.querySelector('[data-testid="layout-handle-top"]')!, 'pointerover', 150, 16))
  expect(host.querySelector('[data-testid="layout-highlight-top"]')?.getAttribute('fill')).toBe('url(#layout-band-hatch)')
})

test('figma ruler right-click opens the ruler menu and does not bubble to the canvas',async()=>{
 interfacePreference.set({uiMode:'figma'})
 editor.set({rulers:true})
 editor.change('fixture',d=>{d.pages[0].guides=[{id:uid(),axis:'y',position:140},{id:uid(),axis:'x',position:40}]})
 await act(async()=>root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={()=>false}/>))
 const layer=host.querySelector('.canvas-guide-layer')!
 vi.spyOn(layer,'getBoundingClientRect').mockReturnValue({left:0,top:0,right:800,bottom:600,width:800,height:600,x:0,y:0,toJSON(){}})
 let bubbled=0
 const hear=()=>{bubbled++}
 document.addEventListener('contextmenu',hear)
 const event=new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:120,clientY:10,button:2})
 await act(async()=>host.querySelector('[data-testid=horizontal-ruler]')!.dispatchEvent(event))
 document.removeEventListener('contextmenu',hear)
 expect(bubbled).toBe(0)
 expect(event.defaultPrevented).toBe(true)
 const menu=document.querySelector('.guide-ruler-menu')!
 const labels=[...menu.querySelectorAll('button')].map(button=>button.textContent??'')
 expect(labels[0]).toContain('移除全部横向参考线')
 expect(labels.some(label=>label.includes('移除全部纵向参考线'))).toBe(true)
 expect(labels.some(label=>label.includes('移除全部参考线'))).toBe(true)
 expect(labels.some(label=>label.includes('锁定参考线'))).toBe(true)
 expect(labels.some(label=>label.includes('重置标尺原点'))).toBe(true)
 expect(labels.some(label=>label.includes('添加横向参考线'))).toBe(true)
 expect(labels.some(label=>label.includes('添加纵向参考线'))).toBe(true)
})

test('#2619 bend prefers the selected editable vector when the pointer reports no hit target', async () => {
  const line = node('line', 20, 20, 80, 80)
  line.fills = []
  editor.change('fixture', d => { d.nodes[line.id] = line; d.pages[0].children.push(line.id) })
  editor.select([line.id])
  target = null
  await renderUtility('bend')
  const version = editor.state.version
  await act(async () => {
    utility.start(event(60, 60), { x: 60, y: 60 }, 1)
    utility.end(event(80, 40), { x: 80, y: 40 })
  })
  expect(editor.state.version).toBeGreaterThan(version)
  expect(editor.state.doc.nodes[line.id].network!.edges[0].c1).toBeDefined()
  expect(outcomes(CanvasAction.bend).at(-1)?.actionOutcome).toBe(ActionOutcome.committed)
})

test('#2743 hovering a smart gap handle previews the whole axis before dragging', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  const shapes = [node('rectangle', 20, 20, 40, 40), node('rectangle', 100, 20, 40, 40), node('rectangle', 180, 20, 40, 40)]
  editor.change('row fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select(shapes.map(shape => shape.id))
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(80, 40)
  const handle = host.querySelector('[data-testid="smart-gap-x"]')!
  expect(host.querySelectorAll('[data-testid="smart-gap-preview-x"]')).toHaveLength(0)
  await act(async () => {
    handle.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body }))
  })
  expect(host.querySelectorAll('[data-testid="smart-gap-preview-x"]')).toHaveLength(2)
  expect(host.querySelector('[data-testid="smart-gap-band-x"]')).toBeNull()
  await act(async () => {
    handle.dispatchEvent(new dom.window.MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }))
  })
  expect(host.querySelectorAll('[data-testid="smart-gap-preview-x"]')).toHaveLength(0)
})

test('single-layer Sketch spacing drag keeps all handles on the first frame and only moves the grabbed gap', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const shapes = [0, 60, 120, 180].map(x => node('rectangle', x, 20, 40, 40))
  editor.change('row fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select([shapes[1].id])
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(40, 40)
  const layer = host.querySelector('.canvas-smart-selection')!
  expect(host.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(3)
  const handle = host.querySelector('[data-testid="smart-gap-x"]')!
  await act(async () => { fire(handle, 'pointerdown', 50, 40) })
  await act(async () => { fire(layer, 'pointermove', 60, 40) })
  expect(shapes.map(shape => editor.state.doc.nodes[shape.id].transform[4])).toEqual([0, 70, 130, 190])
  expect(host.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(3)
  await act(async () => { fire(layer, 'pointerup', 60, 40) })
  expect(editor.state.selection).toEqual([shapes[1].id])
})

test('Sketch multi-gap drag updates the grabbed second gap without an index race', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const shapes = [0, 60, 120].map(x => node('rectangle', x, 20, 40, 40))
  editor.change('gap fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select(shapes.map(shape => shape.id))
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(80, 40)
  const layer = host.querySelector('.canvas-smart-selection')!
  const handles = host.querySelectorAll('[data-testid="smart-gap-x"]')
  expect(handles).toHaveLength(2)
  await act(async () => {
    fire(handles[1], 'pointerdown', 110, 40)
    fire(layer, 'pointermove', 120, 40)
    fire(layer, 'pointerup', 120, 40)
  })
  expect(shapes.map(shape => editor.state.doc.nodes[shape.id].transform[4])).toEqual([0, 60, 130])
})


test('single-layer Sketch spacing drag keeps all handles on the first frame and only moves the grabbed gap', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const shapes = [0, 60, 120, 180].map(x => node('rectangle', x, 20, 40, 40))
  editor.change('row fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select([shapes[1].id])
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(40, 40)
  const layer = host.querySelector('.canvas-smart-selection')!
  expect(host.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(3)
  const handle = host.querySelector('[data-testid="smart-gap-x"]')!
  await act(async () => { fire(handle, 'pointerdown', 50, 40) })
  await act(async () => { fire(layer, 'pointermove', 60, 40) })
  expect(shapes.map(shape => editor.state.doc.nodes[shape.id].transform[4])).toEqual([0, 70, 130, 190])
  expect(host.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(3)
  await act(async () => { fire(layer, 'pointerup', 60, 40) })
  expect(editor.state.selection).toEqual([shapes[1].id])
})

test('Sketch multi-gap drag updates the grabbed second gap without an index race', async () => {
  const { CanvasSmartSelection } = await import('./CanvasSmartSelection')
  interfacePreference.set({ uiMode: 'sketch' })
  const shapes = [0, 60, 120].map(x => node('rectangle', x, 20, 40, 40))
  editor.change('gap fixture', doc => {
    for (const shape of shapes) {
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(shape.id)
    }
  })
  editor.select(shapes.map(shape => shape.id))
  await act(async () => root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(80, 40)
  const layer = host.querySelector('.canvas-smart-selection')!
  const handles = host.querySelectorAll('[data-testid="smart-gap-x"]')
  expect(handles).toHaveLength(2)
  await act(async () => {
    fire(handles[1], 'pointerdown', 110, 40)
    fire(layer, 'pointermove', 120, 40)
    fire(layer, 'pointerup', 120, 40)
  })
  expect(shapes.map(shape => editor.state.doc.nodes[shape.id].transform[4])).toEqual([0, 60, 130])
})

test('#7760 child capture loss rolls back smart spacing and ignores a different pointer', async () => {
  const {CanvasSmartSelection} = await import('./CanvasSmartSelection')
  const nodes = [20,80,140].map(x => node('rectangle',x,20,40,40))
  editor.change('fixture',d=>{ for (const n of nodes) { d.nodes[n.id] = n; d.pages[0].children.push(n.id) } })
  editor.select(nodes.map(n=>n.id))
  const before = editor.state.doc
  await act(async()=>root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />))
  await hoverSmart(70,40)
  const handle = host.querySelector('[data-testid=smart-gap-x]')!
  const lost = (pointerId:number) => {
    const ev = new dom.window.Event('lostpointercapture', {bubbles:false})
    Object.defineProperty(ev,'pointerId',{value:pointerId})
    handle.dispatchEvent(ev)
  }
  await act(async()=>{fire(handle,'pointerdown',70,40);fire(handle,'pointermove',90,40);lost(2)})
  expect(editor.interactionActive).toBe(true)
  await act(async()=>lost(1))
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toEqual(before)
})
