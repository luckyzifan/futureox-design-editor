import { interfacePreference } from './interface-preference'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { activateDocumentFonts, kernelTextLayout, prepareDocumentForEditing } from './kernel/picking'
import { Editor } from './engine'
import { blank, node, stroke, defaultLayout, defaultTextStyle, validateDocument, type DesignDocument } from './model'
import { readSketchNodeBinding, setSketchNodeBinding, sketchOrdinaryGroupBinding } from './sketch-node-bindings'
import { allParents, worldMatrix } from './geometry'
import { parentBounds } from './canvas-view'
import { selectionMetric } from './selection-properties'
import { applyPasteOverPlan, planPasteOverSelection } from './paste-over-selection'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut, resolveEditorShortcut } from './editor-shortcuts'
import { canvasMenuItems } from './canvas-menu-model'
import { createClip } from './animation'
import { emptySystem } from './design-system'
import { stampKeys } from './components'
import { shortcutPreference } from './shortcut-preference'
import { resourceLimits } from './resource-budget'
const editors: Editor[] = []
function editor(doc: DesignDocument) { const e = new Editor(doc); editors.push(e); return e }
afterEach(() => { editors.splice(0).forEach(e => e.dispose()); vi.unstubAllGlobals(); shortcutPreference.set('figma-like') })
function fixture() {
  const d = blank(), parent = node('frame', 100, 200, 400, 300), a = node('rectangle', 20.25, 30.75, 30, 40), b = node('rectangle', 120.5, 60.25, 50, 60), outside = node('rectangle', 800, 20, 20, 20)
  parent.children = [a.id, b.id]; d.pages[0].children = [parent.id, outside.id]
  for (const n of [parent,a,b,outside]) d.nodes[n.id] = n
  const e = editor(d); e.select([a.id]); return { e, parent, a, b, outside }
}
function source() {
  const d = blank(), a = node('rectangle', 7.125, 15.375, 25, 35), b = node('ellipse', 60.25, 17.375, 12, 18)
  d.nodes[a.id] = a; d.nodes[b.id] = b; d.pages[0].children = [a.id,b.id]
  const e = editor(d); e.select([a.id,b.id]); return { e,a,b,packet:e.exportClipboard()! }
}
function clipboard(packet: string) { vi.stubGlobal('navigator', { clipboard: { readText: async () => 'FORMA-NODES-V1\n' + packet } }) }
const normal = (d: DesignDocument) => ({ ...d, animations: d.animations || [] })
test('Figma single target retains original, matches Inspector parent-local x/y, preserves world linear basis, one undo/redo and untouched identity', async () => {
  const f = fixture(), s = source()
  f.e.update([f.parent.id], { transform: [1.5,.7,-.3,2,100,200] }); f.e.update([f.a.id], { transform:[.8,.6,-.6,.8,20.25,30.75] })
  const before=f.e.state.doc, target=before.nodes[f.a.id], untouched=before.nodes[f.outside.id], history=f.e.canUndo
  clipboard(s.packet); await dispatchEditorCommand(f.e, 'paste-over-selection', { shortcutProfile:'figma-like' })
  expect(f.e.state.selection).toHaveLength(2); const [first,second]=f.e.state.selection, after=f.e.state.doc
  expect(after.nodes[f.a.id]).toBe(target); expect(after.nodes[f.outside.id]).toBe(untouched)
  expect(allParents(after).get(first)).toBe(f.parent.id); expect(after.nodes[f.parent.id].children).toEqual([f.a.id,first,second,f.b.id])
  const boxes=f.e.state.selection.map(id=>parentBounds(after.nodes[id]))
  expect(Math.min(...boxes.map(b=>b.x))).toBeCloseTo(parentBounds(target).x,10)
  expect(Math.min(...boxes.map(b=>b.y))).toBeCloseTo(parentBounds(target).y,10)
  worldMatrix(after,first).slice(0,4).forEach((v,i)=>expect(v).toBeCloseTo(s.e.state.doc.nodes[s.a.id].transform[i],10))
  // A single pasted root matches the actual Inspector metric, including parent scale.
  const single=JSON.parse(s.packet);single.roots=[s.a.id];clipboard(JSON.stringify(single));f.e.select([f.a.id]);await dispatchEditorCommand(f.e,'paste-over-selection')
  const n=f.e.state.doc.nodes[f.e.state.selection[0]]
  for(const axis of ['x','y'] as const)expect(selectionMetric(n,axis,f.e.state.doc)).toBeCloseTo(selectionMetric(target,axis,before),10)
  f.e.undo();expect(f.e.state.doc).toEqual(after);f.e.undo();expect(f.e.state.doc).toEqual(before);expect(f.e.canUndo).toBe(history)
  f.e.redo();expect(f.e.state.doc).toEqual(after);expect(editor(JSON.parse(JSON.stringify(after))).state.doc).toEqual(after)
})
test('Sketch per-target creates independent sibling graphs and a single undo, retaining both original targets', async () => {
  const f=fixture(),s=source();f.e.select([f.a.id,f.outside.id]);const before=f.e.state.doc;clipboard(s.packet)
  await dispatchEditorCommand(f.e,'paste-over-selection',{shortcutProfile:'sketch-like'})
  expect(f.e.state.selection).toHaveLength(4);expect(new Set(f.e.state.selection).size).toBe(4)
  const [a,b,c,d]=f.e.state.selection, after=f.e.state.doc
  expect(after.nodes[f.parent.id].children).toEqual([f.a.id,a,b,f.b.id]);expect(after.pages[0].children).toEqual([f.parent.id,f.outside.id,c,d])
  expect(after.nodes[f.a.id]).toBe(before.nodes[f.a.id]);expect(after.nodes[f.outside.id]).toBe(before.nodes[f.outside.id])
  f.e.undo();expect(f.e.state.doc).toEqual(before);expect(f.e.canUndo).toBe(false);f.e.redo();expect(f.e.state.doc).toEqual(after)
})
test('clipboard closed graph preserves variable aliases, prototype references and source text, across independent targets', async () => {
  const f=fixture(),s=source(),d=structuredClone(s.e.state.doc);d.schemaVersion=4
  d.designSystem=emptySystem();d.designSystem.collections.theme={name:'Theme',modes:['default'],defaultMode:'default'}
  d.designSystem.variables.amount={name:'Amount',collection:'theme',kind:'number',values:{default:.5}}
  d.nodes[s.a.id].bindings={opacity:'amount'}
  d.prototype={interactions:{[s.a.id]:[{trigger:'click',actions:[{kind:'navigate',target:s.b.id},{kind:'set-variable',target:'amount',value:1}]}]}}
  s.e.load(d);s.e.select([s.a.id,s.b.id]);const packet=s.e.exportClipboard()!,sourceBefore=s.e.state.doc;clipboard(packet);f.e.select([f.a.id,f.b.id]);const before=f.e.state.doc
  await dispatchEditorCommand(f.e,'paste-over-selection',{shortcutProfile:'sketch-like'})
  expect(f.e.state.selection).toHaveLength(4)
  for (const pair of [f.e.state.selection.slice(0,2),f.e.state.selection.slice(2,4)]) {
    const [a,b]=pair, actions=f.e.state.doc.prototype!.interactions[a][0].actions
    expect(actions[0].target).toBe(b);expect(actions[1].target).toBe(f.e.state.doc.nodes[a].bindings!.opacity)
    expect(f.e.state.doc.designSystem!.variables[actions[1].target!].values.default).toBe(.5)
  }
  expect(s.e.state.doc).toBe(sourceBefore);f.e.undo();expect(normal(f.e.state.doc)).toEqual(normal(before))
})
test('animated roots receive static placement wrappers without rewriting keyframes, remap clip/page IDs and reopen', async () => {
  const f=fixture(),s=source(),d=structuredClone(s.e.state.doc);d.animations=[createClip(d,d.pages[0].id,[s.a.id])]
  s.e.load(d);s.e.select([s.a.id]);const packet=s.e.exportClipboard()!,frames=s.e.state.doc.animations![0].tracks[0].keyframes
  clipboard(packet);const before=f.e.state.doc;await dispatchEditorCommand(f.e,'paste-over-selection')
  const after=f.e.state.doc,root=after.nodes[f.e.state.selection[0]],clip=after.animations![0]
  expect(root.kind).toBe('group');expect(root.children).toEqual([clip.tracks[0].nodeId]);expect(clip.tracks[0].keyframes).toEqual(frames)
  expect(clip.pageId).toBe(after.pages[0].id);expect(clip.id).not.toBe(d.animations![0].id)
  expect(editor(JSON.parse(JSON.stringify(after))).state.doc.animations).toEqual(after.animations)
  f.e.undo();expect(normal(f.e.state.doc)).toEqual(normal(before));f.e.redo();expect(f.e.state.doc).toEqual(after)
})
test('plain master creates an instance with valid imported definition and independent undo',async()=>{
  const f=fixture(),d=blank(),master=node('frame',10,20,80,60),child=node('rectangle',5,6,10,12)
  master.component={variants:{},properties:{}};master.children=[child.id];d.nodes[master.id]=master;d.nodes[child.id]=child;d.pages[0].children=[master.id];stampKeys(d,master.id)
  const s=editor(d);s.select([master.id]);clipboard(s.exportClipboard()!);const before=f.e.state.doc
  await dispatchEditorCommand(f.e,'paste-over-selection');const n=f.e.state.doc.nodes[f.e.state.selection[0]]
  expect(n.instance).toBeDefined();expect(f.e.state.doc.nodes[n.instance!.componentId].component).toBeDefined();expect(n.children).toHaveLength(1)
  f.e.undo();expect(f.e.state.doc).toEqual(before)
})
test('Figma paste-over expands to every outer selected target', async () => {
  const f=fixture(),s=source(); f.e.select([f.a.id,f.b.id]); const before=f.e.state.doc
  clipboard(s.packet); await dispatchEditorCommand(f.e,'paste-over-selection',{shortcutProfile:'figma-like'})
  expect(f.e.state.selection).toHaveLength(4)
  expect(new Set(f.e.state.selection).size).toBe(4)
  expect(f.e.state.doc.nodes[f.a.id]).toBe(before.nodes[f.a.id])
  expect(f.e.state.doc.nodes[f.b.id]).toBe(before.nodes[f.b.id])
  expect(f.e.state.doc.nodes[f.parent.id].children).toHaveLength(6)
  f.e.undo(); expect(f.e.state.doc).toEqual(before)
})
test.each(['locked','hidden','invalid','empty','instance-parent'] as const)('invalid %s target fails atomically, retaining history/selection/document',async kind=>{
  const f=fixture(),s=source()
  if(kind==='locked'||kind==='hidden')f.e.update([f.parent.id],kind==='locked'?{locked:true}:{visible:false})
  if(kind==='instance-parent') { const d=structuredClone(f.e.state.doc);d.nodes[f.parent.id].instanceOrigin={owner:f.parent.id,source:f.a.id} as never; expect(()=>planPasteOverSelection(d,d.pages[0].id,[f.a.id],s.packet,'sketch-like')).toThrow();return }
  f.e.select(kind==='invalid'?['missing']:kind==='empty'?[]:[f.a.id]);const before=f.e.state.doc,selection=[...f.e.state.selection],undo=f.e.canUndo
  clipboard(s.packet);await dispatchEditorCommand(f.e,'paste-over-selection')
  expect(f.e.state.doc).toBe(before);expect(f.e.state.selection).toEqual(selection);expect(f.e.canUndo).toBe(undo);expect(f.e.state.message).toMatch(/目标|锁定|隐藏|单选/)
})
test('prototype start node is imported only for the first target of a multi-target paste', async () => {
  const f=fixture(),s=source(),d=structuredClone(s.e.state.doc);d.schemaVersion=4;d.prototype={startNode:s.a.id,interactions:{}};s.e.load(d);s.e.select([s.a.id]);clipboard(s.e.exportClipboard()!);f.e.select([f.a.id,f.b.id]);const before=f.e.state.doc,sourceBefore=s.e.state.doc
  await dispatchEditorCommand(f.e,'paste-over-selection',{shortcutProfile:'sketch-like'})
  const after=f.e.state.doc,[first,second]=f.e.state.selection
  expect(f.e.state.selection).toHaveLength(2);expect(first).not.toBe(second)
  expect(after.prototype?.startNode).toBe(first)
  expect(after.nodes[f.a.id]).toBe(before.nodes[f.a.id]);expect(after.nodes[f.b.id]).toBe(before.nodes[f.b.id])
  expect(after.nodes[f.parent.id].children).toEqual([f.a.id,first,f.b.id,second]);expect(s.e.state.doc).toBe(sourceBefore)
  f.e.undo();expect(normal(f.e.state.doc)).toEqual(normal(before));expect(f.e.canUndo).toBe(false)
  f.e.redo();expect(f.e.state.doc).toEqual(after)
})
test('one target failing semantic preflight prevents every target write, including dependency imports',async()=>{
  const f=fixture(),s=source(),d=structuredClone(s.e.state.doc);d.schemaVersion=4
  d.designSystem=emptySystem();d.designSystem.collections.theme={name:'Theme',modes:['default'],defaultMode:'default'}
  d.designSystem.variables.amount={name:'Amount',collection:'theme',kind:'number',values:{default:.5}}
  d.nodes[s.a.id].bindings={opacity:'amount'};s.e.load(d);s.e.select([s.a.id]);const packet=s.e.exportClipboard()!
  f.e.update([f.b.id],{locked:true});f.e.select([f.a.id,f.b.id]);const before=f.e.state.doc,undo=f.e.canUndo,selection=[...f.e.state.selection]
  expect(()=>planPasteOverSelection(before,before.pages[0].id,[f.a.id,f.b.id],packet,'sketch-like')).toThrow()
  clipboard(packet);await dispatchEditorCommand(f.e,'paste-over-selection',{shortcutProfile:'sketch-like'})
  expect(f.e.state.doc).toBe(before);expect(f.e.canUndo).toBe(undo);expect(f.e.state.selection).toEqual(selection)
  expect(f.e.state.doc.designSystem).toBe(before.designSystem);expect(f.e.state.message).toMatch(/目标|锁定/)
})
test('auto-layout insertion uses absolute sizing and preserves original target geometry',async()=>{
  const f=fixture(),s=source();f.e.update([f.parent.id],{layout:{...defaultLayout(),mode:'horizontal'}});const before=f.e.state.doc;clipboard(s.packet)
  await dispatchEditorCommand(f.e,'paste-over-selection');expect(f.e.state.selection).toHaveLength(2)
  for(const id of f.e.state.selection)expect(f.e.state.doc.nodes[id].sizing).toMatchObject({absolute:true,width:'fixed',height:'fixed'})
  expect(f.e.state.doc.nodes[f.a.id].transform).toEqual(before.nodes[f.a.id].transform);expect(f.e.state.doc.nodes[f.b.id].transform).toEqual(before.nodes[f.b.id].transform)
})
test('host-derived target and expansion budgets reject before any graph changes',()=>{
  const limits=resourceLimits()
  const f=fixture(),s=source(),d=structuredClone(f.e.state.doc),ids:string[]=[]
  for(let i=0;i<Math.max(65,limits.maxBatchPasteRoots+1);i++){const n=node('rectangle',i*5,0,1,1);d.nodes[n.id]=n;d.pages[0].children.push(n.id);ids.push(n.id)}
  expect(()=>planPasteOverSelection(d,d.pages[0].id,ids,s.packet,'sketch-like')).toThrow(`${limits.maxBatchPasteRoots}`)
  const targets=ids.slice(0,limits.maxBatchPasteRoots)
  const serialized=' '.repeat(Math.floor(limits.maxClipboardPacketBytes/targets.length)+2)
  expect(()=>planPasteOverSelection(d,d.pages[0].id,targets,serialized,'sketch-like')).toThrow(Math.round(limits.maxClipboardPacketBytes/1024/1024)+' MiB')
  // Existing admitted content does not consume a separate 20k business quota.
  for(let i=0;i<20001;i++){const n=node('rectangle',0,0,1,1);d.nodes[n.id]=n;d.pages[0].children.push(n.id)}
  const planned=planPasteOverSelection(d,d.pages[0].id,[ids[0]],s.packet,'sketch-like')
  expect(Object.keys(planned.document.nodes)).toHaveLength(Object.keys(d.nodes).length+2)
  expect(Object.keys(d.nodes)).not.toHaveLength(Object.keys(planned.document.nodes).length)
})
test.each(['document','selection','page','session','interaction','busy'] as const)('async clipboard %s change refuses stale application',async kind=>{
  const f=fixture(),s=source();let resolve!:(value:string)=>void
  vi.stubGlobal('navigator',{clipboard:{readText:()=>new Promise<string>(r=>resolve=r)}})
  const pending=dispatchEditorCommand(f.e,'paste-over-selection')
  if(kind==='document')f.e.update([f.b.id],{name:'new revision'})
  if(kind==='selection')f.e.select([f.b.id])
  if(kind==='page')f.e.set({page:'different-page'})
  if(kind==='session')f.e.load(f.e.state.doc)
  if(kind==='interaction')f.e.begin('user gesture')
  if(kind==='busy')f.e.set({busy:true})
  const before=f.e.state.doc,selection=[...f.e.state.selection],undo=f.e.canUndo
  resolve('FORMA-NODES-V1\n'+s.packet);await pending
  expect(f.e.state.doc).toBe(before);expect(f.e.state.selection).toEqual(selection);expect(f.e.canUndo).toBe(undo);expect(f.e.state.message).toContain('变化')
  if(kind==='interaction'){expect(f.e.interactionActive).toBe(true);f.e.cancel()}
})
test('active user transaction is neither committed nor cancelled and does not read clipboard',async()=>{
  const f=fixture(),read=vi.fn();vi.stubGlobal('navigator',{clipboard:{readText:read}});f.e.begin('gesture');f.e.update([f.a.id],{width:60});const before=f.e.state.doc
  await dispatchEditorCommand(f.e,'paste-over-selection');expect(read).not.toHaveBeenCalled();expect(f.e.state.doc).toBe(before);expect(f.e.interactionActive).toBe(true);f.e.cancel();expect(f.e.state.doc.nodes[f.a.id].width).toBe(30)
})
test('both profiles route Shift Mod V to paste-over; paste-in-place remains a distinct menu operation',async()=>{
  const f=fixture(),s=source();clipboard(s.packet)
  const event={key:'v',code:'KeyV',ctrlKey:true,metaKey:false,altKey:false,shiftKey:true,repeat:false,isComposing:false,defaultPrevented:false,target:null,preventDefault:vi.fn()}
  await dispatchEditorShortcut(f.e,event,{profile:'figma-like',platform:'windows'})
  expect(f.e.state.doc.nodes[f.a.id]).toBeDefined();expect(allParents(f.e.state.doc).get(f.e.state.selection[0])).toBe(f.parent.id)
  const menu=canvasMenuItems(f.e,{profile:'sketch-like',platform:'mac'});expect(menu.find(i=>i.command==='paste-over-selection')?.shortcut).toBe('⇧⌘V');expect(menu.find(i=>i.command==='paste-in-place')?.shortcut).toBeUndefined()
  f.e.undo();f.e.importClipboard(s.packet);vi.stubGlobal('navigator',{});await dispatchEditorCommand(f.e,'paste-in-place')
  expect(allParents(f.e.state.doc).get(f.e.state.selection[0])).toBe(f.e.state.page)
})

test('failed foreign-font preflight restores destination WASM font environment before the next text measurement',()=>{
  const bytes=readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url)).toString('base64')
  const f=fixture(),d=structuredClone(f.e.state.doc);d.fonts={destination:{family:'Destination',data:bytes}}
  const text=node('text',0,0,100,30);text.text='字体117';text.textStyle={...defaultTextStyle(),fontId:'destination'};d.nodes[text.id]=text;d.pages[0].children.push(text.id);f.e.load(d)
  const s=source(),foreign=structuredClone(s.e.state.doc);foreign.fonts={foreign:{family:'Foreign',data:bytes}};foreign.schemaVersion=4
  foreign.prototype={interactions:{[s.a.id]:[{trigger:'click',actions:[{kind:'navigate',target:s.b.id}]}]}}
  const packet=JSON.stringify({format:'forma-nodes',version:1,document:foreign,roots:[s.a.id]})
  activateDocumentFonts(f.e.state.doc);const before=kernelTextLayout(f.e.state.doc.nodes[text.id])
  expect(before.glyphs.length).toBeGreaterThan(0)
  expect(before.glyphs.every(g=>(g as unknown as {fontId:string}).fontId==='destination')).toBe(true)
  expect(()=>planPasteOverSelection(f.e.state.doc,f.e.state.page,[f.a.id],packet,'figma-like')).toThrow('选区外目标')
  const after=kernelTextLayout(f.e.state.doc.nodes[text.id]);expect(after).toEqual(before)
})

test('appending animation never mutates existing destination clip/history snapshots during Editor normalization',async()=>{
  const f=fixture(),s=source(),destination=structuredClone(f.e.state.doc),sourceDoc=structuredClone(s.e.state.doc)
  destination.animations=[createClip(destination,destination.pages[0].id,[f.b.id])];f.e.load(destination);f.e.select([f.a.id])
  sourceDoc.animations=[createClip(sourceDoc,sourceDoc.pages[0].id,[s.a.id])];s.e.load(sourceDoc);s.e.select([s.a.id]);clipboard(s.e.exportClipboard()!)
  const before=f.e.state.doc,snapshot=structuredClone(before),clip=before.animations![0],tracks=clip.tracks,unaffected=before.nodes[f.outside.id]
  await dispatchEditorCommand(f.e,'paste-over-selection')
  expect(f.e.state.doc.animations).toHaveLength(2);expect(before).toEqual(snapshot);expect(clip.tracks).toBe(tracks);expect(f.e.state.doc.nodes[f.outside.id]).toBe(unaffected)
  const after=f.e.state.doc;f.e.undo();expect(f.e.state.doc).toEqual(snapshot);f.e.redo();expect(f.e.state.doc).toEqual(after);expect(before).toEqual(snapshot)
})

test('root-level masks fail before changing existing siblings; grouped masks retain their internal boundary',async()=>{
  const f=fixture(),s=source();s.e.update([s.a.id],{mask:true});s.e.select([s.a.id,s.b.id]);clipboard(s.e.exportClipboard()!);const before=f.e.state.doc
  await dispatchEditorCommand(f.e,'paste-over-selection');expect(f.e.state.doc).toBe(before);expect(f.e.state.message).toContain('编组')
  s.e.group();clipboard(s.e.exportClipboard()!);await dispatchEditorCommand(f.e,'paste-over-selection')
  const root=f.e.state.doc.nodes[f.e.state.selection[0]];expect(root.kind).toBe('group');expect(root.children.some(id=>f.e.state.doc.nodes[id].mask)).toBe(true)
  expect(f.e.state.doc.nodes[f.b.id]).toBe(before.nodes[f.b.id]);expect(f.e.hit({x:245,y:275},true)).toBe(f.b.id)
})
test('post-layout validation failure leaves all destination graph/resource/animation snapshots and history unchanged',()=>{
  const f=fixture(),s=source(),d=structuredClone(f.e.state.doc);d.animations=[createClip(d,d.pages[0].id,[f.b.id])];f.e.load(d);f.e.select([f.a.id])
  const before=f.e.state.doc,snapshot=structuredClone(before),tracks=before.animations![0].tracks
  const plan=planPasteOverSelection(before,f.e.state.page,[f.a.id],s.packet,'figma-like');plan.document.nodes[plan.selection[0]].width=-10
  const result=f.e.change('invalid candidate',draft=>applyPasteOverPlan(draft,before,plan.document),plan.selection)
  expect(result.status).toBe('rejected');expect(f.e.state.doc).toBe(before);expect(before).toEqual(snapshot);expect(before.animations![0].tracks).toBe(tracks);expect(f.e.canUndo).toBe(false)
})
test('real DOM input owns shifted paste; native menu uses text paste, modal/IME/extra modifiers cannot mutate canvas',async()=>{
  const f=fixture(),s=source(),dom=new JSDOM('<!doctype html><input/><div id="canvas" tabindex="0"></div>',{url:'https://design.invalid'})
  vi.stubGlobal('window',dom.window);vi.stubGlobal('document',dom.window.document);vi.stubGlobal('navigator',dom.window.navigator)
  const performTextCommand=vi.fn(async()=>({status:'ok'}));dom.window.coreDesktop={version:1,performTextCommand}
  const input=dom.window.document.querySelector('input'),canvas=dom.window.document.querySelector('#canvas'),before=f.e.state.doc
  try {
    input.focus();await dispatchEditorCommand(f.e,'paste-over-selection');expect(performTextCommand).toHaveBeenCalledWith('paste');expect(f.e.state.doc).toBe(before)
    const listener=(event:KeyboardEvent)=>{void dispatchEditorShortcut(f.e,event,{profile:'sketch-like',platform:'windows',desktop:true})};dom.window.addEventListener('keydown',listener)
    for(const target of [input,canvas]) { target.focus();const event=new dom.window.KeyboardEvent('keydown',{key:'v',ctrlKey:true,shiftKey:true,isComposing:target===canvas,bubbles:true,cancelable:true});target.dispatchEvent(event);expect(event.defaultPrevented).toBe(false) }
    canvas.focus()
    // Alt+Shift+Mod+V is the newly supported Sketch Paste as Rich Text chord,
    // rather than an invalid modifier combination for Paste Over Selection.
    const rich = new dom.window.KeyboardEvent('keydown',{key:'v',code:'KeyV',ctrlKey:true,shiftKey:true,altKey:true,bubbles:true,cancelable:true})
    expect(resolveEditorShortcut(f.e,rich,{profile:'sketch-like',platform:'windows',desktop:true,uiMode:'sketch'})?.command).toBe('paste-as-rich-text')
    for(const extra of [{metaKey:true},{metaKey:true,altKey:true}]){
      const event=new dom.window.KeyboardEvent('keydown',{key:'v',ctrlKey:true,shiftKey:true,...extra,bubbles:true,cancelable:true})
      canvas.dispatchEvent(event);expect(event.defaultPrevented).toBe(false)
    }
    const modal=dom.window.document.createElement('div');modal.setAttribute('aria-modal','true');dom.window.document.body.append(modal);await dispatchEditorCommand(f.e,'paste-over-selection');expect(f.e.state.doc).toBe(before)
    dom.window.removeEventListener('keydown',listener)
  } finally {dom.window.close()}
})
test('copied embedded fonts remain active after successful paste, Undo and Redo',async()=>{
  const bytes=readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url)).toString('base64'),f=fixture(),d=blank(),text=node('text',10,20,100,30)
  text.text='字体117';text.textStyle={...defaultTextStyle(),fontId:'foreign'};d.fonts={foreign:{family:'Foreign',data:bytes}};d.nodes[text.id]=text;d.pages[0].children=[text.id]
  const s=editor(d);s.select([text.id]);clipboard(s.exportClipboard()!);const before=f.e.state.doc
  await dispatchEditorCommand(f.e,'paste-over-selection');const id=f.e.state.selection[0],after=f.e.state.doc,layout=kernelTextLayout(after.nodes[id]);expect(layout.glyphs.length).toBeGreaterThan(0)
  expect(layout.glyphs.every(g=>(g as unknown as {fontId:string}).fontId===after.nodes[id].textStyle!.fontId)).toBe(true)
  f.e.undo();expect(f.e.state.doc).toEqual(before);f.e.redo();expect(f.e.state.doc).toEqual(after);expect(kernelTextLayout(f.e.state.doc.nodes[id])).toEqual(layout)
})

test('paste-over remaps attached connector nodes and translates free endpoints through a rotated/scaled destination parent', () => {
  const sourceDoc = blank('connectors')
  sourceDoc.schemaVersion = 10
  const a = node('rectangle', 100, 100, 80, 60), b = node('rectangle', 250, 100, 80, 60), outside = node('rectangle', 420, 100, 60, 40)
  a.name = 'A'; b.name = 'B'; outside.name = 'Outside'
  const attached = node('vector', 180, 130, 70, 1), free = node('vector', 300, 300, 60, 40)
  attached.name = 'Attached'; free.name = 'Free'
  attached.connector = {
    style: 'straight',
    from: { nodeId: a.id, anchor: { x: 1, y: 0.5 }, point: { x: 180, y: 130 } },
    to: { nodeId: b.id, anchor: { x: 0, y: 0.5 }, point: { x: 250, y: 130 } },
  }
  free.connector = {
    style: 'elbow',
    from: { point: { x: 300, y: 300 } },
    to: { point: { x: 360, y: 340 } },
  }
  sourceDoc.nodes = Object.fromEntries([a, b, outside, attached, free].map(n => [n.id, n]))
  sourceDoc.pages[0].children = [a.id, b.id, outside.id, attached.id, free.id]
  const sourceEditor = editor(sourceDoc)
  sourceEditor.select([a.id, b.id, attached.id, free.id])
  const packet = sourceEditor.exportClipboard()!

  const targetDoc = blank('destination')
  const parent = node('frame', 0, 0, 500, 400)
  parent.transform = [1.5, 0.5, -0.5, 1.25, 320, 140]
  const target = node('rectangle', 40, 50, 30, 20)
  const sibling = node('rectangle', 200, 10, 10, 10)
  parent.children = [target.id, sibling.id]
  targetDoc.nodes = { [parent.id]: parent, [target.id]: target, [sibling.id]: sibling }
  targetDoc.pages[0].children = [parent.id]
  const destination = editor(targetDoc)
  destination.select([target.id])
  const before = destination.state.doc, snapshot = structuredClone(before)
  const plan = planPasteOverSelection(before, destination.state.page, [target.id], packet, 'sketch-like')
  const result = destination.change('paste connectors', draft => applyPasteOverPlan(draft, before, plan.document), plan.selection)
  expect(result.status).toBe('committed')
  const after = destination.state.doc
  validateDocument(after)
  expect(() => prepareDocumentForEditing(JSON.parse(JSON.stringify(after)))).not.toThrow()
  const copied = new Map(plan.selection.map(id => [after.nodes[id].name, after.nodes[id]]))
  const copiedA = copied.get('A')!, copiedB = copied.get('B')!
  const copiedAttached = copied.get('Attached')!, copiedFree = copied.get('Free')!
  expect(copiedA.id).not.toBe(a.id); expect(copiedAttached.id).not.toBe(attached.id)
  expect(copiedAttached.connector!.from.nodeId).toBe(copiedA.id)
  expect(copiedAttached.connector!.to.nodeId).toBe(copiedB.id)
  const copiedAWorld = worldMatrix(after, copiedA.id), sourceAWorld = worldMatrix(sourceDoc, a.id)
  const dx = copiedAWorld[4] - sourceAWorld[4], dy = copiedAWorld[5] - sourceAWorld[5]
  expect(copiedFree.connector!.from.point.x).toBeCloseTo(free.connector!.from.point.x + dx, 8)
  expect(copiedFree.connector!.from.point.y).toBeCloseTo(free.connector!.from.point.y + dy, 8)
  expect(copiedFree.connector!.to.point.x).toBeCloseTo(free.connector!.to.point.x + dx, 8)
  expect(copiedFree.connector!.to.point.y).toBeCloseTo(free.connector!.to.point.y + dy, 8)
  expect(copiedAttached.connector!.from.point.x).toBeCloseTo(attached.connector!.from.point.x + dx, 8)
  expect(copiedAttached.connector!.to.point.y).toBeCloseTo(attached.connector!.to.point.y + dy, 8)
  // Source orientation stays intact in world space even inside the rotated/scaled parent.
  worldMatrix(after, copiedA.id).slice(0, 4).forEach((value, index) => expect(value).toBeCloseTo([1, 0, 0, 1][index], 8))
  destination.undo()
  expect(destination.state.doc).toEqual(snapshot)
  destination.redo()
  expect(destination.state.doc).toEqual(after)
})

test('paste-over preserves Sketch ordinary-group binding metadata on copied frames', () => {
  const sourceDoc = blank('ordinary group')
  const frame = node('frame', 10, 20, 80, 60)
  frame.name = 'Ordinary'
  sourceDoc.nodes[frame.id] = frame
  sourceDoc.pages[0].children = [frame.id]
  setSketchNodeBinding(sourceDoc, frame, sketchOrdinaryGroupBinding, 'true')
  const sourceEditor = editor(sourceDoc)
  sourceEditor.select([frame.id])
  const packet = sourceEditor.exportClipboard()!
  const targetDoc = blank('target'), parent = node('frame', 0, 0, 300, 200), target = node('rectangle', 10, 10, 20, 20)
  parent.children = [target.id]
  targetDoc.nodes = { [parent.id]: parent, [target.id]: target }
  targetDoc.pages[0].children = [parent.id]
  const destination = editor(targetDoc)
  destination.select([target.id])
  const before = destination.state.doc
  const plan = planPasteOverSelection(before, destination.state.page, [target.id], packet, 'sketch-like')
  const result = destination.change('paste ordinary group', draft => applyPasteOverPlan(draft, before, plan.document), plan.selection)
  expect(result.status).toBe('committed')
  const copied = plan.selection.map(id => destination.state.doc.nodes[id]).find(n => n.name === 'Ordinary')!
  expect(readSketchNodeBinding(destination.state.doc, copied, sketchOrdinaryGroupBinding)).toBe('true')
  destination.undo()
  expect(destination.state.doc).toEqual(before)
})

test('#7917 the current copy restores same-page links without publishing them to the external clipboard', async () => {
  const d = blank(), button = node('rectangle', 0, 0, 30, 40), dest = node('frame', 100, 0, 80, 60)
  const anchor = node('rectangle', 200, 0, 40, 40)
  for (const n of [button, dest, anchor]) { d.nodes[n.id] = n; d.pages[0].children.push(n.id) }
  d.schemaVersion = 40
  d.prototype = { interactions: { [button.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: dest.id }] }] } }
  const e = editor(d)
  e.select([button.id])
  const packet = e.exportClipboard()
  if (!packet) throw Error('Missing clipboard')
  expect(packet).not.toContain(dest.id)
  clipboard(packet)
  e.select([anchor.id])
  await dispatchEditorCommand(e, 'paste-over-selection')
  const pasted = e.state.selection[0]
  expect(pasted).not.toBe(anchor.id)
  expect(e.state.doc.prototype?.interactions[pasted]?.[0].actions).toEqual([{ kind: 'navigate', target: dest.id }])
  const external = planPasteOverSelection(e.state.doc, e.state.page, [anchor.id], packet, 'figma-like')
  expect(external.document.prototype?.interactions[external.selection[0]]).toBeUndefined()
  e.undo()
  expect(e.state.doc.nodes[pasted]).toBeUndefined()
  expect(e.state.doc.prototype?.interactions[button.id]).toBeDefined()
})

test('#7917 mixed roots create separate instances and preserve links between copied roots across targets', () => {
  const f = fixture(), d = blank()
  const a = node('frame', 20, 30, 100, 80), b = node('frame', 200, 30, 90, 90)
  const link = node('rectangle', 500, 40, 30, 50)
  for (const n of [a, b, link]) {
    d.nodes[n.id] = n
    d.pages[0].children.push(n.id)
    if (n !== link) { n.component = { variants: {}, properties: {} }; stampKeys(d, n.id) }
  }
  d.schemaVersion = 40
  d.prototype = { interactions: { [link.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id }] }] } }
  const packet = JSON.stringify({ format: 'forma-nodes', version: 1, roots: [a.id, link.id, b.id], document: d })
  const { selection, document } = planPasteOverSelection(f.e.state.doc, f.e.state.page, [f.a.id, f.b.id], packet, 'sketch-like')
  expect(selection).toHaveLength(6)
  for (const [first, mid, last] of [selection.slice(0, 3), selection.slice(3)]) {
    expect(document.nodes[first].instance).toBeDefined()
    expect(document.nodes[last].instance).toBeDefined()
    expect(document.nodes[mid].kind).toBe('rectangle')
    expect(document.prototype?.interactions[mid]?.[0].actions[0].target).toBe(last)
  }
  expect(Object.values(document.nodes).filter(n => n.component)).toHaveLength(2)
  validateDocument(document)
})

test('#7917 nested else-if actions cannot reference a pasted component definition child', () => {
  const f = fixture(), d = blank(), master = node('frame', 0, 0, 80, 80), child = node('rectangle', 2, 3, 4, 5)
  master.component = { variants: {}, properties: {} }
  master.children = [child.id]
  d.nodes = { [master.id]: master, [child.id]: child }
  d.pages[0].children = [master.id]
  stampKeys(d, master.id)
  d.schemaVersion = 40
  d.prototype = { interactions: { [master.id]: [{ trigger: 'click', actions: [{
    kind: 'if', expression: { kind: 'literal', value: false }, thenActions: [{ kind: 'back' }],
    elseActions: [], elseIf: [{ condition: { kind: 'literal', value: true }, actions: [{ kind: 'navigate', target: child.id }, { kind: 'back' }] }],
  }] }] } }
  const packet = JSON.stringify({ format: 'forma-nodes', version: 1, roots: [master.id], document: d })
  const { document, selection } = planPasteOverSelection(f.e.state.doc, f.e.state.page, [f.a.id], packet, 'figma-like')
  expect(document.prototype?.interactions[selection[0]][0].actions[0].elseIf?.[0].actions).toEqual([{ kind: 'back' }])
})

test('#7917 a singular destination rejects the entire batch with a localized message', () => {
  const f = fixture(), s = source(), d = structuredClone(f.e.state.doc)
  d.nodes[f.parent.id].transform = [0, 0, 0, 1, 0, 0]
  const before = structuredClone(d)
  const old = interfacePreference.getSnapshot()
  try {
    interfacePreference.set({ locale: 'en' })
    expect(() => planPasteOverSelection(d, f.e.state.page, [f.outside.id, f.b.id], s.packet, 'sketch-like')).toThrow(/invert/i)
    expect(() => planPasteOverSelection(d, f.e.state.page, [], s.packet, 'sketch-like')).toThrow(/select/i)
    expect(d).toEqual(before)
  } finally { interfacePreference.set(old) }
})

test('#7917 trim and text motion alone require placement wrappers with localized names', () => {
  const f = fixture(), d = blank(), shape = node('line', 0, 0, 40, 20), label = node('text', 50, 0, 100, 20)
  shape.strokes = [stroke('#123456', 2)]
  label.text = 'Example'
  d.nodes = { [shape.id]: shape, [label.id]: label }
  d.pages[0].children = [shape.id, label.id]
  d.schemaVersion = 40
  const clip = createClip(d, d.pages[0].id, d.pages[0].children, false)
  clip.tracks = []
  const easing = { kind: 'linear' } as const
  clip.motion = {
    pathTrims: [{ nodeId: shape.id, start: [], end: [{ timeMs: 0, value: 0, easing }] }],
    textAnimations: [{ nodeId: label.id, effects: [{ property: 'opacity', unit: 'word', amount: 1, durationMs: 300, staggerMs: 40, reverse: false, exit: false, easing }] }],
  }
  d.animations = [clip]
  const packet = JSON.stringify({ format: 'forma-nodes', version: 1, roots: d.pages[0].children, document: d })
  const old = interfacePreference.getSnapshot()
  try {
    interfacePreference.set({ locale: 'en' })
    const { document, selection } = planPasteOverSelection(f.e.state.doc, f.e.state.page, [f.a.id], packet, 'sketch-like')
    const motion = document.animations?.[0].motion
    expect(selection.map(id => document.nodes[id].children)).toEqual([[motion?.pathTrims?.[0].nodeId], [motion?.textAnimations?.[0].nodeId]])
    for (const id of selection) expect(document.nodes[id].name).toMatch(/animation transform/i)
  } finally { interfacePreference.set(old) }
})

test('#7917 page switches discard only outbound links and a stale copy cannot restore them', () => {
  const d = blank()
  d.schemaVersion = 40
  const one = node('rectangle', 0, 0, 10, 10), two = node('frame', 50, 0, 30, 30)
  const outside = node('frame', 120, 0, 40, 40), anchor = node('rectangle', 80, 30, 10, 20)
  const other = blank().pages[0]
  d.pages.push(other)
  for (const n of [one, two, outside, anchor]) d.nodes[n.id] = n
  d.pages[0].children = [one.id, two.id, outside.id]
  other.children = [anchor.id]
  d.prototype = { interactions: {
    [one.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: outside.id }, { kind: 'navigate', target: two.id }] }],
  } }
  const e = editor(d)
  e.select([one.id, two.id])
  const packet = e.exportClipboard()
  if (!packet) throw Error('Missing clipboard')
  e.switchPage(other.id)
  expect(e.hasMatchingSessionClipboard(packet)).toBe(true)
  const plan = planPasteOverSelection(e.state.doc, e.state.page, [anchor.id], packet, 'figma-like', e)
  expect(plan.document.prototype?.interactions[plan.selection[0]][0].actions).toEqual([{ kind: 'navigate', target: plan.selection[1] }])
  e.load(structuredClone(d))
  expect(e.hasMatchingSessionClipboard(packet)).toBe(false)
  const stale = planPasteOverSelection(e.state.doc, e.state.page, [outside.id], packet, 'sketch-like', e)
  expect(stale.document.prototype?.interactions[stale.selection[0]][0].actions).toEqual([{ kind: 'navigate', target: stale.selection[1] }])
})
