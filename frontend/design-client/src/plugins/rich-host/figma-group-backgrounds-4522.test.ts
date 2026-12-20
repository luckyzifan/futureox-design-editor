import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {blank,node,paint,type DesignDocument} from '../../model'
import {samplePluginBundle} from './bundles'
import {openPlugin} from './runtime'

it.each([false,true])('GroupNode.backgrounds reflects real fills, fresh or FD-reopened (%s)',async cold=>{
  const doc=blank('Group paint read');doc.schemaVersion=38
  const clear=node('group',10,20,50,70),painted=node('group',30,30,60,90),child=node('rectangle',4,5,12,18)
  painted.fills=[paint('#7543cb')];painted.children=[child.id]
  for(const n of [clear,painted,child])doc.nodes[n.id]=n
  doc.pages[0].children=[clear.id,painted.id]
  const e=new Editor(cold?decodeDocumentBinary(encodeDocumentBinary(doc)) as DesignDocument:doc)
  const before=encodeDocumentBinary(e.authoredDocument)
  try {
    const run=await openPlugin(e,{...samplePluginBundle(),main:`
      const [clear,painted]=figma.currentPage.children
      const c=painted.children[0]
      const oldRead=painted.backgrounds, fills=painted.fills
      const values=[clear.backgrounds.length,'backgrounds' in clear,
        JSON.stringify(oldRead)===JSON.stringify(fills),
        oldRead[0].type,'backgrounds' in c,typeof c.backgrounds]
      oldRead[0].visible=false
      oldRead[0].color.r=0
      values.push(painted.backgrounds[0].visible)
      values.push(painted.fills[0].color.r===fills[0].color.r)
      values.push(painted.backgrounds[0].color.r!==0)
      figma.closePlugin(JSON.stringify(values))
    `})
    try{
      expect(JSON.parse(run.closeMessage)).toEqual([0,true,true,'SOLID',false,'undefined',true,true,true])
      expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
      expect(e.canUndo).toBe(false)
    }finally{run.close()}
  }finally{e.dispose()}
})
