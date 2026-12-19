import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { transformSync } from 'esbuild'
import { zipSync, strToU8 } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, node, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { activateDocumentFonts, kernelTextVerticalMeasurement } from '../../kernel/picking'
import { buildSketchPluginBundle, openPlugin, pluginBundleFromZip } from './index'

const editors: Editor[] = []
function open(doc: DesignDocument) {
  const ed=new Editor(doc)
  editors.push(ed)
  return ed
}
afterEach(()=>{ for(const ed of editors.splice(0)) ed.dispose() })
const bundle=(main:string)=>buildSketchPluginBundle(
  { identifier:'qa.sketch.text-fragments', commands:[{identifier:'run',name:'Run',script:'code.js'}] },
  new Map([['code.js', `const sketch=require('sketch'); function onRun(context) { ${main} }`]]),
)
type Fragment={rect:{x:number;y:number;width:number;height:number};baselineOffset:number;range:{location:number;length:number};text:string}
const cold=(ed:Editor)=>open(decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument)

it.each([false,true])('returns UTF-16 fragments with real baselines and parent-space transform after cold FD: rotate=%s',async rotate=>{
  const doc=blank('Sketch fragment metrics'), t=node('text',110,210,290,180)
  doc.schemaVersion=20
  t.text='A😀\u2028中文';t.fontSize=20
  t.textStyle={...defaultTextStyle(),align:'center',verticalAlign:'bottom',wrap:true}
  if (rotate)t.transform=[0,1,-1,0,110,210]
  doc.nodes[t.id]=t;doc.pages[0].children=[t.id]
  const reopened=cold(open(doc))
  activateDocumentFonts(reopened.state.doc)
  const expected=kernelTextVerticalMeasurement(reopened.state.doc.nodes[t.id],reopened.state.doc.fonts)
  expect(expected).not.toBeNull()
  const observed: Array<{fragments:Fragment[];converted:{x:number;y:number;width:number;height:number}}>=[]
  const run=await openPlugin(reopened,bundle(`
    const document=sketch.fromNative(context.document), t=document.getLayerWithID('${t.id}')
    figma.ui.postMessage({ fragments:t.fragments, converted:t.localRectToParentRect({x:3,y:4,width:10,height:20}) })
  `),{onPostMessage:m=>observed.push(m as (typeof observed)[number])})
  run.close()
  expect(observed).toHaveLength(1)
  expect(observed[0].converted).toEqual(rotate?{x:86,y:213,width:20,height:10}:{x:113,y:214,width:10,height:20})
  const lines=observed[0].fragments
  expect(lines.map(l=>[l.range.location,l.range.length,l.text])).toEqual([[0,3,'A😀'],[4,2,'中文']])
  expect(lines.every(l=>l.rect.x>0&&l.rect.width>0&&l.rect.height>0)).toBe(true)
  expect(lines[1].rect.y+lines[1].rect.height-lines[1].baselineOffset).toBeCloseTo(expected!.baselineY,8)
  expect(reopened.authoredDocument.nodes[t.id].text).toBe(t.text)
})

it.skipIf(!process.env.FUTUREOX_SKETCH_TEXT_FIXTURES).each([['baselines',2,0],['fragments',0,2],['fragmentsandbaselines',2,2]] as const)('official Text Utilities runs %s and retains geometry after FD reopen',async(command,baselines,fragments)=>{
  const doc=blank('Sketch text annotations'), target=node('text',20,40,160,80), control=node('rectangle',0,0,20,20)
  target.text='First\nSecond';target.fontSize=18
  doc.nodes[target.id]=target;doc.nodes[control.id]=control;doc.pages[0].children=[target.id,control.id]
  const e=open(doc);e.select([target.id,control.id])
  const source=process.env.FUTUREOX_SKETCH_TEXT_FIXTURES
  if(!source) throw new Error('FUTUREOX_SKETCH_TEXT_FIXTURES is required')
  const manifest=readFileSync(join(source,'manifest.json'),'utf8')
  const script=transformSync(readFileSync(join(source,'text-utilities.js'),'utf8'),{format:'cjs',target:'es2019',loader:'js'}).code
  const loaded=await pluginBundleFromZip(zipSync({'Text Utilities.sketchplugin/Contents/Sketch/manifest.json':strToU8(manifest),'Text Utilities.sketchplugin/Contents/Sketch/text-utilities.js':strToU8(script)}))
  const plugin=await openPlugin(e,loaded,{command})
  plugin.close()
  const result=cold(e).authoredDocument
  expect(result.nodes[target.id].text).toBe(target.text)
  expect(result.nodes[control.id]).toEqual(doc.nodes[control.id])
  const groups=Object.values(result.nodes)
  const annotation=(name:string)=>groups.find(n=>n.name===name)
  expect(annotation('Baselines')?.children.length??0).toBe(baselines)
  expect(annotation('Line Fragments')?.children.length??0).toBe(fragments)
  if(baselines) expect(annotation('Baselines')!.children.every(id=>result.nodes[id].height===0.5)).toBe(true)
  if(fragments) expect(annotation('Line Fragments')!.children.every(id=>result.nodes[id].height>0.5)).toBe(true)
})
