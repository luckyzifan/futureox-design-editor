import {expect,test,vi,afterEach} from 'vitest'
import {blank,node,paint,defaultTextStyle,validateDocument,uid} from './model'
import {defaultColorSettings} from './color'
import {copyProperties,pasteProperties,readProperties} from './property-clipboard'
import {Editor} from './engine'
import {dispatchEditorCommand} from './editor-commands'
import {emptySystem} from './design-system'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
afterEach(()=>vi.unstubAllGlobals())
test('style clipboard copies reachable resources without copying source text, children, or geometry',()=>{
 const source=blank('Secret document'),a=node('text',123,456,200,50),unrelated=node('rectangle',0,0,1,1)
 a.text='PRIVATE TEXT';a.fills=[paint('#13579b')];a.fontSize=24;a.textStyle=defaultTextStyle();source.nodes={[a.id]:a,[unrelated.id]:unrelated};source.pages[0].children=[a.id,unrelated.id]
 const encoded=copyProperties(source,a.id),packet=readProperties(encoded)
 expect(encoded).not.toContain('PRIVATE TEXT');expect(encoded).not.toContain('Secret document');expect(encoded).not.toContain(unrelated.id)
 const target=blank(),b=node('text',10,20,300,60);b.text='保留我的文字 😀';target.nodes[b.id]=b;target.pages[0].children=[b.id]
 const editor=new Editor(target),before=editor.state.doc
 editor.change('paste',d=>pasteProperties(d,[b.id],packet));const result=editor.state.doc.nodes[b.id]
 expect(result.text).toBe(b.text);expect(result.transform).toEqual(b.transform);expect(result.width).toBe(300);expect(result.fontSize).toBe(24);expect(result.fills).toEqual(a.fills)
 expect(decodeDocumentBinary(encodeDocumentBinary(editor.state.doc))).toEqual(editor.state.doc)
 editor.undo();expect(editor.state.doc).toEqual(before);editor.dispose()
})
test('cross-document variable/style collisions remap and single-property paste preserves other appearance',()=>{
 const source=blank(),a=node('rectangle',0,0,30,40);source.schemaVersion=6;source.designSystem=emptySystem()
 source.designSystem.collections.colors={name:'Colors',modes:['Light','Dark'],defaultMode:'Light'};source.designSystem.activeModes.colors='Light'
 source.designSystem.variables.brand={name:'Brand',kind:'color',collection:'colors',values:{Light:'#ff0000',Dark:'#0000ff'}}
 a.variableModes={colors:'Dark'};a.bindings={'fills.0.color':'brand'};source.nodes[a.id]=a;source.pages[0].children=[a.id]
 const target=structuredClone(source);target.id=uid();target.designSystem!.variables.brand.values.Dark='#00ff00';target.nodes[a.id].opacity=.5
 const packet=readProperties(copyProperties(source,a.id,'fills'));pasteProperties(target,[a.id],packet);validateDocument(target)
 expect(target.designSystem!.variables.brand.values.Dark).toBe('#00ff00');expect(target.nodes[a.id].bindings!['fills.0.color']).not.toBe('brand');expect(target.nodes[a.id].opacity).toBe(.5)
 const editor=new Editor(target);expect(editor.state.doc.nodes[a.id].fills[0].color).toBe('#0000ff');editor.dispose()
})
test('polygon corner properties transfer to rectangle/frame radii without leaking cornerRadius',()=>{
 const d=blank(),a=node('polygon',0,0,50,50),b=node('rectangle',0,0,20,20);a.cornerRadius=8;d.schemaVersion=7;d.nodes[a.id]=a;d.nodes[b.id]=b;d.pages[0].children=[a.id,b.id]
 const packet=readProperties(copyProperties(d,a.id));pasteProperties(d,[b.id],packet);expect(d.nodes[b.id].cornerRadius).toBeUndefined();expect(d.nodes[b.id].radii).toEqual([8,8,8,8]);validateDocument(d)
})
test('#2644 property clipboard bridges corner radius cleanly between rectangle/frame and polygon/star', () => {
 const d = blank()
 d.schemaVersion = 7
 const poly = node('polygon', 0, 0, 60, 60); poly.cornerRadius = 16
 const rect = node('rectangle', 0, 0, 80, 40); rect.radii = [12, 12, 12, 12]
 const frame = node('frame', 0, 0, 120, 80); frame.radii = [18, 10, 0, 4]
 const star = node('star', 0, 0, 60, 60); star.cornerRadius = 5
 d.nodes = { [poly.id]: poly, [rect.id]: rect, [frame.id]: frame, [star.id]: star }
 d.pages[0].children = [poly.id, rect.id, frame.id, star.id]

 // polygon(cornerRadius: 16) -> rectangle(radii: [12,12,12,12]) applies 16 instead of wiping to [0,0,0,0]
 pasteProperties(d, [rect.id], readProperties(copyProperties(d, poly.id)))
 expect(d.nodes[rect.id].radii).toEqual([16, 16, 16, 16])
 expect(d.nodes[rect.id].cornerRadius).toBeUndefined()

 // rectangle(radii: [20,20,20,20]) -> star(cornerRadius: 5) applies cornerRadius=20 without leaking star.radii
 d.nodes[rect.id].radii = [20, 20, 20, 20]
 pasteProperties(d, [star.id], readProperties(copyProperties(d, rect.id)))
 expect(d.nodes[star.id].cornerRadius).toBe(20)
 expect(d.nodes[star.id].radii).toEqual([0, 0, 0, 0])

 // frame(non-uniform radii) -> polygon transfers max radius cleanly and promotes low-schema target
 const low = blank()
 const lowPoly = node('polygon', 0, 0, 50, 50)
 low.nodes[lowPoly.id] = lowPoly; low.pages[0].children = [lowPoly.id]
 pasteProperties(low, [lowPoly.id], readProperties(copyProperties(d, frame.id)))
 expect(low.nodes[lowPoly.id].cornerRadius).toBe(18)
 expect(low.nodes[lowPoly.id].radii).toEqual([0, 0, 0, 0])
 expect(low.schemaVersion).toBeGreaterThanOrEqual(7)
 validateDocument(low)

 // includeCorners: false preserves star.cornerRadius and rect.radii untouched
 pasteProperties(d, [star.id], readProperties(copyProperties(d, frame.id)), { includeCorners: false })
 expect(d.nodes[star.id].cornerRadius).toBe(20)
 validateDocument(d)
})
test('pasting a video fill preserves original local media and promotes the destination schema', () => {
  const source = blank(), original = node('rectangle')
  source.schemaVersion = 34
  original.fills = [{
    ...paint('#112233', 'image'),
    video: 'data:video/webm;base64,GkXfo59Cggh3ZWJt',
    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  }]
  source.nodes[original.id] = original
  source.pages[0].children.push(original.id)
  const target = blank(), destination = node('rectangle')
  target.nodes[destination.id] = destination
  target.pages[0].children.push(destination.id)
  pasteProperties(target, [destination.id], readProperties(copyProperties(source, original.id, 'fills')))
  expect(validateDocument(target).schemaVersion).toBe(34)
  expect(target.nodes[destination.id].fills).toEqual(original.fills)
})
test('async property paste rejects stale selection and leaves locked layers unchanged',async()=>{
 const d=blank(),a=node('rectangle',0,0,10,10),b=node('rectangle',20,0,10,10);a.fills=[paint('#abcdef')];d.nodes[a.id]=a;d.nodes[b.id]=b;d.pages[0].children=[a.id,b.id]
 const e=new Editor(d),packet=copyProperties(d,a.id);e.select([b.id]);const before=e.state.doc
 let resolve!:(v:any)=>void
 vi.stubGlobal('window',{coreDesktop:{version:1,clipboard:{read:()=>new Promise(r=>{resolve=r})}}})
 const pending=dispatchEditorCommand(e,'paste-properties');e.select([a.id]);resolve({status:'ok',text:packet});await pending
 expect(e.state.doc).toBe(before);expect(e.state.message).toContain('已变化')
 e.update([b.id],{locked:true});e.select([b.id]);vi.stubGlobal('window',{coreDesktop:{version:1,clipboard:{read:async()=>({status:'ok',text:packet})}}})
 const locked=e.state.doc;await dispatchEditorCommand(e,'paste-properties');expect(e.state.doc).toBe(locked);e.dispose()
})


test('#4487 P3 style/variable dependencies downgrade on unmanaged paste',()=>{
 const source=blank('P3 deps'),a=node('rectangle',0,0,20,20)
 source.schemaVersion=6;source.rasterProfile='figma'
 source.colorManagement={...defaultColorSettings(),documentSpace:'display-p3',compositingSpace:'display-p3'}
 source.designSystem=emptySystem()
 source.designSystem.collections.colors={name:'Colors',modes:['Light'],defaultMode:'Light'}
 source.designSystem.variables.brand={name:'Brand',kind:'color',collection:'colors',values:{Light:'color(display-p3 1 0 0)'}}
 source.designSystem.styles.brand={name:'Brand',kind:'paint',value:[{...paint('#ffffff'),color:'color(display-p3 0 1 0)'}]}
 a.bindings={'fills.0.color':'brand'};a.styleRefs={fills:'brand'}
 source.nodes[a.id]=a;source.pages[0].children=[a.id]
 const packet=readProperties(copyProperties(source,a.id,'fills'))
 const target=blank(),b=node('rectangle',10,10,20,20);target.nodes[b.id]=b;target.pages[0].children=[b.id]
 pasteProperties(target,[b.id],packet)
 const variableId=target.nodes[b.id].bindings!['fills.0.color'];const styleId=target.nodes[b.id].styleRefs!.fills
 expect(target.designSystem!.variables[variableId].values.Light).toBe('#ff0000')
 expect((target.designSystem!.styles[styleId].value as any)[0].color).toBe('#00ff00')
 expect(()=>validateDocument(target)).not.toThrow()
})
test('#4487 P3 property paste into an unmanaged document downgrades colors and validates',()=>{
 const source=blank('P3 property'),a=node('rectangle',0,0,20,20)
 source.schemaVersion=3;source.rasterProfile='figma'
 source.colorManagement={...defaultColorSettings(),documentSpace:'display-p3',compositingSpace:'display-p3'}
 a.fills=[{...paint('#ffffff'),color:'color(display-p3 1 0 0)'}]
 source.nodes[a.id]=a;source.pages[0].children=[a.id]
 const packet=readProperties(copyProperties(source,a.id,'fills'))
 const target=blank(),b=node('rectangle',10,10,20,20);target.nodes[b.id]=b;target.pages[0].children=[b.id]
 pasteProperties(target,[b.id],packet)
 expect(target.nodes[b.id].fills[0].color).toBe('#ff0000')
 expect(()=>validateDocument(target)).not.toThrow()
})
