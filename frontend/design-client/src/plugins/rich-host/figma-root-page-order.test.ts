import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { openPlugin, parsePluginManifest } from './index'
function run(e:Editor, main:string) {
  return openPlugin(e,{manifest:parsePluginManifest({id:'qa.root.page.order',name:'Root page order',
    main:'main.js',api:'1.0.0',editorType:['figma'],documentAccess:'dynamic-page',networkAccess:{allowedDomains:['none']}}),main,ui:null})
}
function scene(){
 const d=blank('Root page order')
 const p=d.pages[0];p.name='A'
 const q=blank('').pages[0];q.name='B'
 const r=blank('').pages[0];r.name='C'
 d.pages.push(q,r)
 const layer=node('rectangle');d.nodes[layer.id]=layer;p.children=[layer.id]
 return new Editor(d)
}
it('stages page moves at before-removal indices and appends with one Undo',async()=>{
 const e=scene()
 try{
  const before=encodeDocumentBinary(e.authoredDocument),p=e.state.page,visible=e.authoredDocument.pages[0].children[0]
  e.select([visible])
  const loaded=await run(e,`
   const root=figma.root
   const [a,b,c]=root.children
   const titles=()=>root.children.map(p=>p.name).join('')
   root.insertChild(0,c);if(titles()!=='CAB')throw Error('unexpected index 0')
   root.insertChild(2,c);if(titles()!=='ACB')throw Error('unexpected in-between index')
   root.appendChild(a);if(titles()!=='CBA')throw Error('unexpected end')
   root.insertChild(root.children.length,c);if(titles()!=='BAC')throw Error('unexpected length slot')
   figma.closePlugin(titles())
  `)
  try{
   expect(loaded.closeMessage).toBe('BAC')
   expect(e.authoredDocument.pages.map(p=>p.name)).toEqual(['B','A','C'])
   expect(e.state.page).toBe(p);expect(e.state.selection).toEqual([visible])
   e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  }finally{loaded.close()}
 }finally{e.dispose()}
})
it.each([
 'figma.root.insertChild(4,figma.currentPage)',
 'figma.root.insertChild(-1,figma.currentPage)',
 'figma.root.insertChild(1.5,figma.currentPage)',
 'figma.root.appendChild(figma.currentPage.children[0])',
])('rejects invalid page operations without document edits: %s', async op=>{
 const e=scene()
 try{
  const before=encodeDocumentBinary(e.authoredDocument)
  await expect(run(e,`${op};figma.closePlugin()`)).rejects.toThrow(/insertion index|non-negative integer|Expected a page/)
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{e.dispose()}
})
