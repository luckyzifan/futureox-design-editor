import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

it('reports clone through the in operator on live Figma scene nodes', async () => {
 const d=blank('Clone membership')
 const shape=node('rectangle'),master=node('frame')
 master.component={variants:{},properties:{}}
 d.nodes[shape.id]=shape;d.nodes[master.id]=master;d.pages[0].children=[shape.id,master.id]
 const e=new Editor(d)
 try {
  const before=encodeDocumentBinary(e.authoredDocument)
  const run=await openPlugin(e,{manifest:parsePluginManifest({id:'qa.clone.membership',
   name:'Clone membership',main:'main.js',api:'1.0.0',editorType:['figma'],documentAccess:'dynamic-page',networkAccess:{allowedDomains:['none']}}),ui:null,main:`
   const values = figma.currentPage.children.map(n => [n.type, 'clone' in n, typeof n.clone])
   figma.closePlugin(JSON.stringify(values))
  `})
  try {
   console.log('CLONE_MEMBERSHIP_TRACE',run.closeMessage)
   expect(JSON.parse(run.closeMessage)).toEqual([['RECTANGLE',true,'function'],['COMPONENT',true,'function']])
   expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
   expect(e.canUndo).toBe(false)
  } finally {run.close()}
 } finally {e.dispose()}
})
