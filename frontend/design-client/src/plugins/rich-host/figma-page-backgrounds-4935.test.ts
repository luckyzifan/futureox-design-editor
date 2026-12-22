import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, uid, type DesignDocument } from '../../model'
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

it('Polychrom-style multi-selection receives the real canvas paint in both selection orders without mutation', async () => {
  const doc = blank('Polychrom multi-select')
  doc.pages[0].background = '#d9e5f0'
  const white = node('rectangle', 0, 0, 120, 100)
  white.name = 'White 120x100'
  white.fills = [paint('#ffffff')]
  const black = node('rectangle', 120, 0, 70, 40)
  black.name = 'Black 70x40'
  black.fills = [paint('#000000')]
  doc.nodes = { [white.id]: white, [black.id]: black }
  doc.pages[0].children = [white.id, black.id]
  const before = encodeDocumentBinary(doc)
  const editor = new Editor(doc)
  try {
    const messages: unknown[] = []
    const bundle = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ name: 'Polychrom probe', id: 'local.polychrom.probe', api: '1.0.0', main: 'code.js' })),
      'code.js': strToU8(`(() => {
        const white = figma.getNodeById(${JSON.stringify(white.id)})
        const black = figma.getNodeById(${JSON.stringify(black.id)})
        function report(selection) {
          figma.currentPage.selection = selection
          const backgrounds = figma.currentPage.backgrounds
          const paint = backgrounds && backgrounds[0]
          if (!paint || paint.type !== 'SOLID' || paint.visible === false || paint.opacity !== 1) {
            figma.ui.postMessage({ type: 'Polychrom_SelectionChange', payload: { invalidBackground: true } })
            return
          }
          figma.ui.postMessage({
            type: 'Polychrom_SelectionChange',
            payload: {
              invalidBackground: false,
              background: paint,
              selection: figma.currentPage.selection.map(node => ({
                name: node.name,
                fills: node.fills.map(fill => ({ type: fill.type, visible: fill.visible, color: fill.color })),
              })),
            },
          })
        }
        report([])
        report([black])
        report([white, black])
        report([black, white])
        figma.closePlugin()
      })()`),
    }))
    const handle = await openPlugin(editor, bundle, { onPostMessage: message => messages.push(message) })
    handle.close()
    expect(messages).toHaveLength(4)
    const expectedBackground = {
      type: 'SOLID',
      color: { r: 217 / 255, g: 229 / 255, b: 240 / 255 },
      opacity: 1, visible: true, blendMode: 'NORMAL',
    }
    const shapes = messages.map((message: any) => message.payload)
    for (const payload of shapes) {
      expect(payload.invalidBackground).toBe(false)
      expect(payload.background).toEqual(expectedBackground)
    }
    expect(shapes.map((p: any) => p.selection.map((item: any) => item.name))).toEqual([
      [], ['Black 70x40'], ['White 120x100', 'Black 70x40'], ['Black 70x40', 'White 120x100'],
    ])
    expect(shapes[2].selection.map((item: any) => item.fills[0].color)).toEqual([
      { r: 1, g: 1, b: 1 }, { r: 0, g: 0, b: 0 },
    ])
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally {
    editor.dispose()
  }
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
