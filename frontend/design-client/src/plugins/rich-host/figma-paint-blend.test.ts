import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { openPlugin, parsePluginManifest } from './index'

const editors: Editor[] = []
const mount = (doc=blank('Paint blend QA')) => {
  const e = new Editor(doc)
  editors.push(e)
  return e
}
afterEach(() => { for (const e of editors.splice(0)) e.dispose() })

async function run(ed:Editor,main:string) {
  const messages:unknown[]=[]
  const p=await openPlugin(ed,{
    manifest:parsePluginManifest({name:'Paint QA',id:'qa.paint.blend',main:'code.js',api:'1.0.0'}),
    main,ui:null,
  },{onPostMessage:value=>messages.push(value)})
  p.close()
  return messages
}

it('preserves regular and non-normal blends on shared styles, shapes and strokes after FD reopen', async()=>{
  const ed=mount()
  await run(ed,`
    const style=figma.createPaintStyle()
    style.name='Candidate'
    style.paints=[
      {type:'SOLID',color:{r:1,g:0,b:0}},
      {type:'SOLID',color:{r:0,g:1,b:0},opacity:.25,visible:false,blendMode:'MULTIPLY'},
      {type:'GRADIENT_LINEAR',gradientStops:[{position:0,color:{r:1,g:0,b:0,a:1}},{position:1,color:{r:0,g:0,b:1,a:1}}],blendMode:'SCREEN'}
    ]
    const rect=figma.createRectangle(); rect.name='Painted'; rect.fillStyleId=style.id
    rect.strokes=[{type:'SOLID',color:{r:0,g:0,b:0},blendMode:'DIFFERENCE'}]
    figma.closePlugin()
  `)
  const cold=mount(decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument)
  const data=await run(cold,`
    ;(async()=>{
      const style=(await figma.getLocalPaintStylesAsync()).find(s=>s.name==='Candidate')
      const rect=figma.currentPage.findOne(n=>n.name==='Painted')
      figma.ui.postMessage({palette:style.paints.map(p=>[p.blendMode,p.opacity,p.visible]),fills:rect.fills.map(p=>p.blendMode),stroke:rect.strokes[0].blendMode})
      figma.closePlugin()
    })()
  `)
  expect(data).toEqual([{palette:[['NORMAL',1,true],['MULTIPLY',.25,false],['SCREEN',1,true]],fills:['NORMAL','MULTIPLY','SCREEN'],stroke:'DIFFERENCE'}])
  const layer=Object.values(cold.authoredDocument.nodes).find(n=>n.name==='Painted')!
  expect(layer.strokes[0].paint.blend).toBe('difference')
  expect(Object.values(cold.authoredDocument.designSystem!.styles).find(v=>v.name==='Candidate')).toMatchObject({value:[{blend:'normal'},{blend:'multiply'},{blend:'screen'}]})
})

it('accepts Figma PASS_THROUGH on paints as NORMAL and rejects unrecognized paint modes without replacing earlier fills', async()=>{
  const ed=mount()
  expect(await run(ed,`
    const rect=figma.createRectangle()
    rect.fills=[{type:'SOLID',color:{r:1,g:0,b:0},blendMode:'OVERLAY'}]
    let badKept=null
    try { rect.fills=[{type:'SOLID',color:{r:0,g:1,b:0},blendMode:'INVALID_MODE'}]; badKept='accepted' }
    catch (_) { badKept=rect.fills[0].blendMode }
    rect.fills=[{type:'SOLID',color:{r:0,g:1,b:0},blendMode:'PASS_THROUGH'}]
    figma.ui.postMessage([badKept, rect.fills[0].blendMode])
  `)).toEqual([['OVERLAY','NORMAL']])
})

it('renders a locally authored paint blend as black, with independent normal and uncovered controls after FD reopen', async()=>{
  const ed=mount()
  await run(ed,`
    const paint=figma.createRectangle(), control=figma.createRectangle(), base=figma.createRectangle()
    const green={type:'SOLID',color:{r:0,g:1,b:0}}
    const red={type:'SOLID',color:{r:1,g:0,b:0}}
    // Paint modes composite paints on the same node; node blend modes are distinct.
    paint.resize(12,16);paint.fills=[green,{...red,blendMode:'MULTIPLY'}]
    control.x=12;control.resize(12,16);control.fills=[green,{...red,blendMode:'NORMAL'}]
    base.x=24;base.resize(12,16);base.fills=[green]
    figma.closePlugin()
  `)
  const cold=decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument
  const k=new VectorEngine()
  try {
    k.load_document(JSON.stringify(cold))
    const width=40
    const px=k.render_rgba(JSON.stringify({pageId:cold.pages[0].id,width,height:20,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'figma'}))
    const read=(x:number)=>Array.from(px.slice((8*width+x)*4,(8*width+x)*4+4))
    expect(read(6)).toEqual([0,0,0,255])
    expect(read(18)).toEqual([255,0,0,255])
    expect(read(30)).toEqual([0,255,0,255])
  } finally { k.free() }
})
