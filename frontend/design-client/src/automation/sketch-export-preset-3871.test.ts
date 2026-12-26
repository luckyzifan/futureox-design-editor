import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { readFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import { VectorEngine, transcode_export_png } from '../generated/design-kernel/design_kernel'
import type { KernelOptions } from '../kernel/client'
import { openPlugin } from '../plugins/rich-host'
import { buildSketchPluginBundle } from '../plugins/rich-host/sketch-plugin'
type WorkerRequest = { id: number; document?: string; options: KernelOptions; png: boolean; backend: string }
const cleanup: Array<() => void | Promise<void>> = []
const workers: ProductCpuWorker[] = [], requests: WorkerRequest[] = []
let defaultFont: Uint8Array, held = false
beforeAll(async () => { defaultFont = new Uint8Array(await readFile(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url))) })
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  workers.splice(0).forEach(worker => worker.terminate()); requests.splice(0); held = false
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})
/** Only the Web Worker message/lifetime boundary is replaced. The product
 * exportImage/KernelClient code and real WASM CPU raster/transcoder run unchanged.
 * No browser, socket, GPU, DOM renderer or SVG rasterizer is used here. */
class ProductCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  constructor() { this.engine.load_font(defaultFont); workers.push(this) }
  postMessage(request: WorkerRequest) {
    if ('command' in request && request.command === 'wasm-module') {
      expect(request).toEqual({ command: 'wasm-module', wasmModule: expect.any(WebAssembly.Module) })
      return
    }
    requests.push(request)
    if (held) return
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (!request.png || request.backend !== 'cpu' || !request.options.exportRegion) throw Error('Only the product CPU export path is allowed by this harness')
        if (request.document) this.engine.load_document(request.document)
        let bytes = this.engine.render_region_png(JSON.stringify({ pageId: request.options.pageId, ...request.options.exportRegion, rasterProfile: request.options.rasterProfile, colorOutput: request.options.colorOutput }))
        if (request.options.exportFormat) bytes = transcode_export_png(bytes, request.options.exportFormat, request.options.exportRegion.scale)
        this.onmessage?.({ data: { id: request.id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) { this.onmessage?.({ data: { id: request.id, error: String(error) } }) }
    })
  }
  terminate() { if (!this.terminated) { this.terminated = true; this.engine.free() } }
}
const installWorker = () => vi.stubGlobal('Worker', ProductCpuWorker)
const aId = '61628E95-05C6-4704-B7D0-963D8A7727F7'
const bId = '61628E95-05C6-4704-B7D0-963D8A7727F8'
const missingId = '61628E95-05C6-4704-B7D0-963D8A7727F9'
function fixture() {
  const doc = blank('Synthetic Sketch bundle export')
  const a = { ...node('rectangle', 4, 4, 60, 30), id: aId, name: 'Badge', fills: [paint('#d32e45')] }
  const b = { ...node('rectangle', 70, 4, 32, 16), id: bId, name: 'Badge', fills: [paint('#164fe4')] }
  for (const l of [a, b]) doc.nodes[l.id] = l
  doc.pages[0].children = [a.id, b.id]
  const ed = new Editor(doc)
  cleanup.push(() => ed.dispose())
  return ed
}
const digest = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
async function run(ed: Editor, source: string) {
  const bundle = buildSketchPluginBundle({ name: 'Local compat fixture', identifier: 'local.qa.sketch.preset', commands: [{ identifier: 'run', name: 'Run', script: 'cmd.js', handler: 'onRun' }] },
    new Map([['cmd.js', `const sketch = require('sketch'); const IDs = ${JSON.stringify([aId,bId,missingId])}; function report(value) { const s = JSON.stringify(value); for(let n=0;n<s.length;n+=220) console.log(s.slice(n,n+220)) } ${source}`]]))
  const before = ed.authoredDocument
  const result = await openPlugin(ed, bundle)
  try {
    expect(ed.authoredDocument).toBe(before)
    expect(result.logs.length).toBeGreaterThan(0)
    return JSON.parse(result.logs.join(''))
  } finally { result.close() }
}
function image(b: string) {
  const bytes = Buffer.from(b, 'base64')
  if (bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a') {
    const data: Buffer[] = []
    for (let offset=8; offset<bytes.length;) {
      const len=bytes.readUInt32BE(offset), type=bytes.toString('ascii',offset+4,offset+8)
      if (type==='IDAT') data.push(bytes.subarray(offset+8,offset+8+len))
      offset += 12+len
    }
    const raw = inflateSync(Buffer.concat(data))
    expect(raw.length).toBeGreaterThan(0)
    return {kind:'png',width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),sha:digest(bytes)}
  }
  const text=bytes.toString('utf8')
  expect(text).toMatch(/<svg\b/)
  expect(text).toMatch(/<path\b|<rect\b/)
  const viewBox=/<svg\b[^>]*viewBox="([^"]+)"/.exec(text)?.[1]
  return {kind:'svg',viewBox,sha:digest(bytes)}
}
it('compares real PNG/SVG generic, preset and isolated explicit-output behavior', async () => {
  installWorker()
  const path = await mkdtemp(join(tmpdir(),'futureox-qa-optin-output-'))
  cleanup.push(() => rm(path,{recursive:true,force:true}))
  const probePath = process.env.FUTUREOX_QA_OBSERVATION
  const r = await run(fixture(), `
    async function onRun() {
      const d=sketch.getSelectedDocument()
      const a=d.getLayerWithID(IDs[0])
      const b=d.getLayerWithID(IDs[1])
      const w={size:'150w',fileFormat:'png',prefix:'web-',suffix:''}
      const v={size:'1x',fileFormat:'svg',prefix:'',suffix:'-vector'}
      const pack=bytes=>figma.base64Encode(bytes)
      const run=async (layer, opts) => {
        try { return pack(await sketch.export(layer, opts)) }
        catch(e) { return {error:String(e.message)} }
      }
      const dir=${JSON.stringify(path)}
      report({
        png: await run(a,{formats:'png',scales:1,output:false}),
        png2: await run(a,{formats:'png',scales:2,output:false}),
        svg: await run(a,{formats:'svg',scales:1,output:false}),
        sibling: await run(b,{formats:'png',scales:1,output:false}),
        widthOnly: await run(a,{output:false,exportFormats:[w]}),
        genericWidth: await run(a,{output:false,formats:['png'],scales:['150w']}),
        heightOnly: await run(a,{output:false,formats:'png',scales:'45h'}),
        heightPreset: await run(a,{output:false,exportFormats:[{fileFormat:'png',size:'45h'}]}),
        precedence: await run(a,{output:false,formats:'svg',scales:2,exportFormats:[w]}),
        defaultPreset: await run(a,{output:false,exportFormats:[{}]}),
        invalidSize: await run(a,{output:false,exportFormats:[{size:'0w'}]}),
        aboveLegacyCap: await run(a,{output:false,exportFormats:[{size:'241w'}]}),
        capRefused: await run(a,{output:false,exportFormats:[{size:'7681w'}]}),
        unknownFormat: await run(a,{output:false,formats:'gif'}),
        noOutputOption: await run(a,{formats:'svg'}),
        vectorOnly: await run(a,{output:false,exportFormats:[v]}),
        conflictScalar: await run(a,{formats:'png',scales:2,output:false,exportFormats:[w,v]}),
        conflict: await run(a,{formats:['png'],scales:[2],output:false,exportFormats:[w,v]}),
        outputSingle: await run(a,{output:dir,exportFormats:[w]}),
        outputDual: await run(a,{formats:['png'],scales:[2],output:dir,exportFormats:[w,v]}),
      })
    }`)
  const images = Object.fromEntries(Object.entries(r as Record<string, string | {error: string}>).map(([k,v]) => [k,typeof v === 'string' ? image(v) : v]))
  const files = await readdir(path)
  const observed={images,files}
  console.log('OBSERVE ' + JSON.stringify(observed))
  if (probePath) await writeFile(probePath,JSON.stringify(observed,null,2)+'\n',{flag:'wx'})
  expect(images.png).toMatchObject({kind:'png',width:60,height:30})
  expect(images.png2).toMatchObject({kind:'png',width:120,height:60})
  expect(images.sibling).toMatchObject({kind:'png',width:32,height:16})
  expect(images.svg).toMatchObject({kind:'svg',viewBox:'0 0 60 30'})
  expect(images.widthOnly).toMatchObject({kind:'png',width:150,height:75})
  expect(images.vectorOnly).toEqual(images.svg)
  expect(images.genericWidth).toEqual(images.widthOnly)
  expect(images.precedence).toEqual(images.widthOnly)
  expect(images.heightOnly).toMatchObject({kind:'png',width:90,height:45})
  expect(images.heightPreset).toEqual(images.heightOnly)
  expect(images.defaultPreset).toEqual(images.png)
  for(const key of ['conflict','conflictScalar','outputSingle','outputDual','unknownFormat','noOutputOption']) expect(images[key]).toMatchObject({error:expect.stringContaining('unsupported_api')})
  expect(images.invalidSize).toMatchObject({error:expect.stringContaining('invalid_value')})
  expect(images.aboveLegacyCap).toMatchObject({kind:'png',width:241})
  expect(images.capRefused).toMatchObject({error:expect.stringContaining('scale')})
  expect(files).toEqual([])
})
