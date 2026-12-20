import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, stroke, effect, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const editors: Editor[] = []
function open(doc: DesignDocument) {
  const editor=new Editor(doc)
  editors.push(editor)
  return editor
}
afterEach(()=>{ for(const editor of editors.splice(0)) editor.dispose() })
async function run(editor: Editor, main: string) {
  const messages: unknown[]=[]
  const result=await openPlugin(editor,{
    manifest:parsePluginManifest({ name:'Rescale QA', id:'qa.figma.rescale', api:'1.0.0', main:'code.js', editorType:['figma'] }),
    main,ui:null,
  },{onPostMessage:value=>messages.push(value)})
  result.close()
  return messages
}

it('exposes real resize and rescale methods through in, not on pages',async()=>{
  const editor=open(blank())
  expect(await run(editor,`
    const rect=figma.createRectangle()
    figma.ui.postMessage(['resize' in rect, 'resizeWithoutConstraints' in rect, 'rescale' in rect,
      'unknownTestField' in rect, 'rescale' in figma.currentPage, typeof rect.rescale])
    if ('resize' in rect) rect.resize(122,81)
    figma.ui.postMessage([rect.width,rect.height])
    figma.closePlugin()
  `)).toEqual([[true,true,true,false,false,'function'],[122,81]])
})

it('bakes size, descendants, strokes and effects around the local top left; undo, redo and cold FD agree',async()=>{
  const doc=blank(), frame=node('frame',0,0,120,90), rect=node('rectangle',10,20,40,18)
  frame.transform=[0,1,-1,0,110,210]
  frame.children=[rect.id]
  rect.strokes=[{...stroke(),width:2.5}]
  rect.effects=[{...effect('shadow'),radius:3,x:2,y:4}]
  doc.nodes[frame.id]=frame;doc.nodes[rect.id]=rect;doc.pages[0].children=[frame.id]
  const editor=open(doc)
  editor.select([rect.id])
  const before=editor.authoredDocument
  expect(await run(editor,`
    const n=figma.getNodeById('${frame.id}')
    if ('rescale' in n) n.rescale(2)
    n.name='Scaled frame'
    figma.ui.postMessage([n.width,n.height,n.children[0].width,n.children[0].height])
    figma.closePlugin()
  `)).toEqual([[240,180,80,36]])
  const after=editor.authoredDocument
  expect(after.nodes[frame.id]).toMatchObject({transform:frame.transform,width:240,height:180,name:'Scaled frame'})
  expect(after.nodes[rect.id]).toMatchObject({width:80,height:36,transform:[1,0,0,1,20,40],strokes:[{width:5}],effects:[{radius:6,x:4,y:8}]})
  expect(editor.state.selection).toEqual([rect.id])
  expect(decodeDocumentBinary(encodeDocumentBinary(after))).toMatchObject({nodes:after.nodes})
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  expect(editor.authoredDocument).toEqual(after)
})

it('rejects invalid factors without poisoning the turn, handles 1 as a no-op and can scale a newly created node',async()=>{
  const editor=open(blank())
  expect(await run(editor,`
    const rect=figma.createRectangle()
    rect.resize(40,18)
    for (const value of [0.009,-1,NaN,Infinity,'2']) {
      try { rect.rescale(value); figma.ui.postMessage('accepted') } catch (_) { figma.ui.postMessage('rejected') }
    }
    rect.rescale(1)
    figma.ui.postMessage([rect.width,rect.height])
    rect.rescale(2)
    rect.rescale(1.25)
    figma.ui.postMessage([rect.width,rect.height])
    figma.closePlugin()
  `)).toEqual(['rejected','rejected','rejected','rejected','rejected',[40,18],[100,45]])
})

it('scales nested text metrics and keeps the source editable after FD reopen',async()=>{
  const doc=blank('Text scale'), text=node('text',4,5,80,30)
  text.text='A中'; text.fontSize=20; text.textRuns=[{start:0,end:1,fontId:'default',fontSize:24}]
  doc.nodes[text.id]=text;doc.pages[0].children=[text.id]
  const editor=open(doc)
  await run(editor,`
    figma.getNodeById('${text.id}').rescale(1.5)
    figma.closePlugin()
  `)
  const cold=open(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument)
  expect(cold.authoredDocument.nodes[text.id]).toMatchObject({text:'A中',fontSize:30,textRuns:[{start:0,end:1,fontSize:36}]})
})
