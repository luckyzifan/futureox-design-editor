import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, node, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromFiles } from './index'

const manifest = JSON.stringify({name:'Sketch text spacing regression',identifier:'qa.sketch.text-spacing',commands:[{name:'Probe',identifier:'probe',script:'code.js'}],menu:{items:['probe']}})
async function guest(ed:Editor, code:string) {
  const files = {'manifest.json':manifest,'code.js':`module.exports=function(){ const sketch=require('sketch');const layers=sketch.getSelectedDocument().selectedLayers.layers;${code} }`}
  const root='Spacing.sketchplugin/Contents/Sketch/'
  const bundle=await pluginBundleFromFiles(Object.entries(files).map(([name,text])=>({
    name,webkitRelativePath:root+name,size:new TextEncoder().encode(text).byteLength,text:async()=>text,
    arrayBuffer:async()=>new TextEncoder().encode(text).buffer,
  })))
  const out:unknown[]=[]
  const h=await openPlugin(ed,bundle,{command:'probe',onNotify:value=>out.push(JSON.parse(value))})
  h.close()
  return out[0]
}
it('reads the text family and signed kerning, preserves other text and survives save and undo',async()=>{
  const d=blank('Sketch text kerning')
  d.fonts={inter:{family:'Inter',style:'Regular',data:readFileSync(new URL('../../../public/fonts/inter/Inter-Regular.ttf',import.meta.url)).toString('base64')}}
  const target=node('text',0,0,200,30),control=node('text',0,50,200,30),shape=node('rectangle',0,80,20,10)
  target.text='ABC';control.text='xyz'
  target.textStyle={...defaultTextStyle(),fontId:'inter',letterSpacing:0.5}
  control.textStyle={...defaultTextStyle(),letterSpacing:0.75}
  for(const x of [target,control,shape]){d.nodes[x.id]=x;d.pages[0].children.push(x.id)}
  const ed=new Editor(d)
  try{
    ed.select([target.id])
    expect(await guest(ed,`
      const layer=layers[0]
      const before=layer.style.kerning;const family=layer.style.fontFamily
      layer.style.kerning=-0.6
      sketch.UI.message(JSON.stringify({before,family,after:layer.style.kerning}))
    `)).toEqual({before:0.5,family:'Inter',after:-0.6})
    expect(ed.authoredDocument.nodes[control.id].textStyle?.letterSpacing).toBe(0.75)
    const cold=decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument
    expect(cold.nodes[target.id].textStyle?.letterSpacing).toBe(-0.6)
    expect(cold.nodes[target.id].textStyle?.fontId).toBe('inter')
    ed.undo();expect(ed.authoredDocument.nodes[target.id].textStyle?.letterSpacing).toBe(0.5)
    ed.redo();expect(ed.authoredDocument.nodes[target.id].textStyle?.letterSpacing).toBe(-0.6)
    expect(await guest(ed,`layers[0].style.kerning=null;sketch.UI.message(JSON.stringify(layers[0].style.kerning))`)).toBe(0)
    ed.select([shape.id])
    expect(await guest(ed,`layers[0].style.kerning=8;sketch.UI.message(JSON.stringify([typeof layers[0].style.kerning,typeof layers[0].style.fontFamily]))`)).toEqual(['undefined','undefined'])
    expect(ed.authoredDocument.nodes[shape.id].textStyle).toBeUndefined()
  }finally{ed.dispose()}
})
