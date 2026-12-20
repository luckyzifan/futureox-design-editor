import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, type DesignDocument } from '../../model'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromFiles, pluginBundleFromZip } from './index'

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII='
const assets = { png, jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==', webp: 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/vz0AAA=' } as const
const prefix='Asset.sketchplugin/Contents/'
const editors:Editor[]=[]
const editor=(document=blank('packaged images'))=>{const e=new Editor(document);editors.push(e);return e}
afterEach(()=>{for(const e of editors.splice(0))e.dispose()})
const source=`
  const sketch=require('sketch')
  function onRun(context) {
    const page=sketch.getSelectedDocument().selectedPage
    const image=context.plugin.urlForResourceNamed('art/mark.png')
    const group=new sketch.Group({parent:page,name:'Place',layers:[
      {type:'Image',name:'Logo',frame:{x:5,y:7,width:11,height:13},image}
    ]})
    figma.ui.postMessage({name:group.name})
  }
`
function fixture(code:string, asset: keyof typeof assets = 'png') {
  return {
    [prefix+'Sketch/manifest.json']:strToU8(JSON.stringify({identifier:'qa.sketch.resource',commands:[{identifier:'run',name:'Run',script:'code.js'}]})),
    [prefix+'Sketch/code.js']:strToU8(code),
    [prefix+'Resources/art/mark.'+asset]:Uint8Array.from(Buffer.from(assets[asset],'base64')),
    [prefix+'Resources/sample.pdf']:strToU8('%PDF-1.4'),
  }
}

it.each([['zip','png'],['folder','png'],['zip','jpeg'],['folder','jpeg'],['zip','webp'],['folder','webp']] as const)
('places a bundled raster image through %s (%s) and retains bytes and dimensions after cold FD',async (kind,asset)=>{
  const e=editor(), files=fixture(source.replace('art/mark.png','art/mark.'+asset),asset)
  const loaded=kind==='zip'?await pluginBundleFromZip(zipSync(files)):await pluginBundleFromFiles(Object.entries(files).map(([name,bytes])=>({
    name:name.split('/').at(-1)??name,webkitRelativePath:name,size:bytes.length,text:async()=>new TextDecoder().decode(bytes),
    arrayBuffer:async()=>Uint8Array.from(bytes).buffer,
  })))
  const result=await openPlugin(e,loaded);result.close()
  const d=editor(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument)) as DesignDocument).authoredDocument
  const image=Object.values(d.nodes).find(n=>n.name==='Logo')
  if (!image) throw new Error('Expected placed image node')
  expect(image).toMatchObject({width:11,height:13,transform:[1,0,0,1,5,7],fills:[{kind:'image',image:'data:image/'+asset+';base64,'+assets[asset]}]})
  expect(Object.values(d.nodes).find(n=>n.name==='Place')?.children).toEqual([image.id])
  const k=new VectorEngine()
  try {
    k.load_document(JSON.stringify(d))
    const width=24, px=k.render_rgba(JSON.stringify({pageId:d.pages[0].id,width,height:24,view:{x:0,y:0,zoom:1},transparent:true,rasterProfile:'analytic'}))
    const at=(x:number,y:number)=>Array.from(px.slice((y*width+x)*4,(y*width+x)*4+4))
    expect(at(9,11)).toEqual([255,255,255,255])
    expect(at(2,2)).toEqual([0,0,0,0])
  } finally { k.free() }

})

it('rasterizes a packaged PDF resource to a PNG layer and fails closed on corrupt PDF bytes',async()=>{
  const world=new Uint8Array(readFileSync(new URL('../../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/resources/plugin.sketchplugin/Contents/Resources/World.pdf',import.meta.url)))
  const valid=editor(), q=fixture(source.replace('art/mark.png','sample.pdf'))
  q[prefix+'Resources/sample.pdf']=world
  const loaded=await pluginBundleFromZip(zipSync(q))
  const run=await openPlugin(valid,loaded);run.close()
  const image=Object.values(valid.authoredDocument.nodes).find(n=>n.name==='Logo')
  if(!image)throw new Error('Expected rasterized PDF image layer')
  expect(image).toMatchObject({width:11,height:13,transform:[1,0,0,1,5,7]})
  expect(image.fills.at(-1)?.kind).toBe('image')
  expect(image.fills.at(-1)?.image?.startsWith('data:image/png;base64,iVBORw0KGgo')).toBe(true)

  const e=editor(), baseline=e.authoredDocument
  const broken=await pluginBundleFromZip(zipSync(fixture(source.replace('art/mark.png','sample.pdf'))))
  await expect(openPlugin(e,broken)).rejects.toThrow('PDF resource is invalid or unsupported')
  expect(e.authoredDocument).toEqual(baseline)
  const missing=await pluginBundleFromZip(zipSync(fixture(`function onRun(context){figma.ui.postMessage(context.plugin.urlForResourceNamed('missing.png'))}`)))
  const data:unknown[]=[];const p=await openPlugin(e,missing,{onPostMessage:m=>data.push(m)});p.close()
  expect(data).toEqual([null])
  expect(e.authoredDocument).toEqual(baseline)
})

it.each(['resources', 'legacy', 'relative', 'receiver', 'missing', 'legacy-missing'])('supplies local images atomically using %s', async kind => {
  const doc = blank('Sketch image data')
  const a = node('rectangle',0,0,12,12), b = node('ellipse',20,0,12,12)
  const other = node('rectangle',0,30,12,12)
  for (const n of [a,b,other]) { doc.nodes[n.id] = n; doc.pages[0].children.push(n.id) }
  const e = editor(doc)
  e.select([b.id,a.id])
  const before = e.authoredDocument
  const source = `
    const { DataSupplier } = require('sketch')
    exports.start = () => DataSupplier.registerDataSupplier('public.image', 'Swatches', 'Supply')
    exports.supply = context => {
      const image = ${kind === 'resources' ? "context.plugin.urlForResourceNamed('art/mark.png').path()" : kind === 'legacy' ? "context.api().resourceNamed('art/mark.png').path()" : "'art/mark.png'"}
      const second = ${kind === 'missing' ? "'unknown.png'" : kind === 'legacy-missing' ? "context.api().resourceNamed('unknown.png').path()" : "image"}
      DataSupplier.supplyData(context.data.key, [image, second])
    }
  `
  const files = fixture(kind === 'receiver' ? source.replaceAll('exports.', 'this.') : source)
  files[prefix+'Sketch/manifest.json'] = strToU8(JSON.stringify({
    identifier:'qa.sketch.dataset',suppliesData:true,commands:[{
      script:'code.js',handlers:{actions:{Startup:'start',Supply:'supply'}},
    }],
  }))
  const loaded = await pluginBundleFromZip(zipSync(files))
  if (kind === 'missing' || kind === 'legacy-missing') {
    await expect(openPlugin(e,loaded,{command:'Supply'})).rejects.toThrow('Sketch package resource is missing')
    expect(e.authoredDocument).toEqual(before)
    return
  }
  const opened = await openPlugin(e,loaded,{command:'Supply'})
  opened.close()
  expect(e.authoredDocument.nodes[a.id].fills.at(-1)?.image).toBe('data:image/png;base64,'+png)
  expect(e.authoredDocument.nodes[b.id].fills.at(-1)?.image).toBe('data:image/png;base64,'+png)
  expect(e.authoredDocument.nodes[other.id]).toEqual(before.nodes[other.id])
  e.undo()
  expect(e.authoredDocument.nodes).toEqual(before.nodes)
})
