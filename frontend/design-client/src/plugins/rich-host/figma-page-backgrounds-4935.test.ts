import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, uid, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromZip } from './index'

const fixture=blank('Figma page backgrounds')
fixture.pages[0].background='#d9e5f0'
fixture.pages.push({...fixture.pages[0],id:uid(),background:'#ee5511'})
function bundle() {
  return pluginBundleFromZip(zipSync({
    'manifest.json':strToU8(JSON.stringify({name:'Inspect page paints',id:'local.page.paint',api:'1.0.0',main:'code.js'})),
    'code.js':strToU8(`(() => {
      const read = page => ({ exists: 'backgrounds' in page, paints: page.backgrounds ?? null })
      figma.notify(JSON.stringify(figma.root.children.map(read)))
      figma.closePlugin()
    })()`),
  }))
}
it.each(['fresh','fd-reopen'] as const)('reads real per-page canvas paint on %s', async mode=>{
  const before=encodeDocumentBinary(fixture)
  const ed=new Editor(mode==='fresh'?structuredClone(fixture):decodeDocumentBinary(before) as DesignDocument)
  try{
    const notices: string[]=[]
    const h=await openPlugin(ed,await bundle(),{onNotify:x=>notices.push(x)})
    h.close()
    expect(notices).toHaveLength(1)
    const got=JSON.parse(notices[0])
    const wanted=[[217,229,240],[238,85,17]].map(([r,g,b])=>({
      exists:true,paints:[{type:'SOLID',color:{r:r/255,g:g/255,b:b/255},opacity:1,visible:true,blendMode:'NORMAL'}],
    }))
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
    expect(ed.canUndo).toBe(false)
    expect(got).toEqual(wanted)
  }finally{ed.dispose()}
})

it('page background assignment fails explicitly without changing document or history', async () => {
  const before = encodeDocumentBinary(fixture)
  const editor = new Editor(structuredClone(fixture))
  try {
    const messages: string[] = []
    const plugin = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ name: 'Write canvas', id: 'local.page.write', api: '1.0.0', main: 'code.js' })),
      'code.js': strToU8(`
        const page = figma.currentPage
        let result = 'silent'
        try { page.backgrounds = [] } catch (error) { result = String(error.message) }
        figma.notify(result)
        figma.closePlugin()
      `),
    }))
    const handle = await openPlugin(editor, plugin, { onNotify: text => messages.push(text) })
    handle.close()
    expect(messages).toEqual([expect.stringMatching(/^unsupported_api: PageNode.backgrounds/)])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
  }
})
