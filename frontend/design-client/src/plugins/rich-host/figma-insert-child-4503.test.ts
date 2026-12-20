import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles } from './index'

async function launch(editor: Editor, code: string) {
  const manifest = JSON.stringify({name:'Figma indexed insertion',id:'876604317701356211',api:'1.0.0',
    main:'main.js',editorType:['figma'],documentAccess:'dynamic-page',networkAccess:{allowedDomains:['none']}})
  return openPlugin(editor, await pluginBundleFromFiles([['manifest.json',manifest],['main.js',code]].map(([name,value])=>({
    name,webkitRelativePath:name,size:new TextEncoder().encode(value).length,text:async()=>value,
    arrayBuffer:async()=>new TextEncoder().encode(value).buffer,
  }))))
}

it.each([false,true])('accepts the terminal Figma slot for an existing child (nested=%s)', async nested => {
  const doc=blank('Indexed reorder')
  const guard=node('rectangle',15,20,30,20), a=node('ellipse',42,27,31,23), b=node('rectangle',60,83,10,19)
  const frame=node('frame',350,300,160,170)
  Object.assign(doc.nodes,{[guard.id]:guard,[a.id]:a,[b.id]:b})
  const ids=[guard.id,a.id,b.id]
  if(nested){doc.nodes[frame.id]=frame;frame.children=ids;doc.pages[0].children=[frame.id]}
  else doc.pages[0].children=ids
  const editor=new Editor(doc)
  try{
    const before=encodeDocumentBinary(editor.authoredDocument)
    const p=nested?'figma.currentPage.children[0]':'figma.currentPage'
    const plugin=await launch(editor,`
      const parent=${p}, [guard,a,b]=parent.children
      parent.insertChild(parent.children.length,a)
      if (parent.children[2].id!==a.id) throw Error('first terminal insert did not land at the end')
      parent.insertChild(parent.children.length,b)
      parent.insertChild(parent.children.length,a)
      figma.closePlugin()
    `)
    try{
      const current=editor.authoredDocument
      const reopened=decodeDocumentBinary(encodeDocumentBinary(current)) as DesignDocument
      expect(nested?reopened.nodes[frame.id].children:reopened.pages[0].children).toEqual([guard.id,b.id,a.id])
      for(const n of [guard,a,b])expect(reopened.nodes[n.id].transform).toEqual(n.transform)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    }finally{plugin.close()}
  }finally{editor.dispose()}
})

it('rejects an index beyond the pre-removal end without editing the document', async () => {
  const doc=blank('Reject oversized index')
  const a=node('ellipse',8,19,35,20)
  doc.nodes[a.id]=a;doc.pages[0].children=[a.id]
  const editor=new Editor(doc)
  try{
    const before=encodeDocumentBinary(editor.authoredDocument)
    await expect(launch(editor,`
      const page=figma.currentPage
      page.insertChild(page.children.length+1,page.children[0])
      figma.closePlugin()
    `)).rejects.toThrow(/index must be between/)
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  }finally{editor.dispose()}
})

it('preserves an unselected trailing layer while moving existing siblings before it', async () => {
  const doc=blank('Figma pre-removal index with a trailing anchor')
  const a=node('ellipse',9,18,20,15), b=node('rectangle',28,32,23,17)
  const c=node('ellipse',52,40,13,12), anchor=node('rectangle',191,200,15,15)
  Object.assign(doc.nodes, Object.fromEntries([a,b,c,anchor].map(n=>[n.id,n])))
  doc.pages[0].children=[a.id,b.id,c.id,anchor.id]
  const editor=new Editor(doc)
  try{
    const before=encodeDocumentBinary(editor.authoredDocument)
    const plugin=await launch(editor,`
      const parent=figma.currentPage
      const [a,b,c,anchor]=parent.children
      const slot=parent.children.indexOf(anchor)
      for(const item of [c,a,b]) parent.insertChild(slot,item)
      figma.closePlugin()
    `)
    try{
      const after=decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
      expect(after.pages[0].children).toEqual([c.id,a.id,b.id,anchor.id])
      for(const n of [a,b,c,anchor])expect(after.nodes[n.id].transform).toEqual(n.transform)
      editor.undo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    }finally{plugin.close()}
  }finally{editor.dispose()}
})
