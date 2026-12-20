// Supplement the product WebGPU window with the actual WebGL2 driver in a
// separate OffscreenCanvas. Never replace the application's rendering policy.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { bundleProbe } from '../../design-client/scripts/lib/rolldown-bundle.mjs'
import { withGhentWindow } from './ghent-window.mjs'

// The dormant driver imports raw shader files through Vite. Compile the
// same immutable sources for this probe, without writing into dist.
const src=fileURLToPath(new URL('../../design-client/src/kernel/gpu/',import.meta.url))
execFileSync('python3',[fileURLToPath(new URL('../../../design-studio/scripts/generate-rational-glsl.py',import.meta.url)), '--check'])
await withGhentWindow(async ({page})=>{
  const entry='virtual:parity-probe.ts'
  const contents=`import {WebGlDriver} from './webgl.ts'
import {parameters} from './types.ts'
export async function run() {
  const surface = {x:0,y:0,w:1,h:1}, taps = {...surface,w:2,h:2}
  const bytes = new WebGlDriver()
  let mixed, exact, renderer, tent, reversed, split
  try {
    const gl = bytes.canvas.getContext('webgl2')
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : bytes.description
    const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray([
      255,255,255,255, 0,0,0,255, 0,0,0,255, 255,255,255,255,
    ]),2,2))
    const target = bytes.create(1,1), plane=bytes.upload(bitmap)
    bitmap.close()
    await bytes.prepareScene({nodes:{},softwareRaster:true})
    const u=parameters(surface,taps,taps,taps)
    u[16]=24;u[38]=0.5;u[39]=1
    bytes.pass(target,u,[plane,plane,plane,plane])
    mixed=Array.from(await bytes.readSurface(target),v=>Math.round(v*255))
    await bytes.prepareScene({nodes:{},softwareRaster:false})
    u[39]=0
    const resolvePair=async values=>{
      const pixels=new Uint8ClampedArray(values.flatMap(c=>[c,c,c,255]))
      const image=await createImageBitmap(new ImageData(pixels,2,2))
      const src=bytes.upload(image)
      image.close()
      bytes.pass(target,u,[src,src,src,src])
      return Array.from(await bytes.readSurface(target),v=>Math.round(v*255))
    }
    tent=await resolvePair([212,255,212,255])
    reversed=await resolvePair([255,212,255,212])
    split=await resolvePair([212,255,255,212])
  } finally { bytes.dispose() }
  const managed=new WebGlDriver(true)
  try {
    const target=managed.create(1,1)
    const u=parameters(surface)
    u[16]=12;u.set([1.5,0.25,0.75,1],48)
    managed.pass(target,u,[])
    exact=Array.from(await managed.readSurface(target))
  } finally { managed.dispose() }
  return {renderer,mixed,exact,tent,reversed,split}
}`
  const bundle=await bundleProbe({
    input:entry, format:'iife', name:'probe', platform:'browser',
    moduleTypes:{'.glsl':'text','.wgsl':'text'}, define:{'import.meta.env':'{}'},
    plugins:[{
      name:'futureox-parity-probe',
      resolveId(source,importer){
        if(source===entry)return '\0'+entry
        if(importer==='\0'+entry&&source.startsWith('.'))return resolve(src,source)
        return null
      },
      load(id){return id==='\0'+entry?contents:null},
    }],
  })
  const data=await page.evaluate('(()=>{'+bundle+';return probe.run()})()')
  console.log(JSON.stringify(data))
  assert.match(data.renderer,/Metal|Apple/)
  assert.doesNotMatch(data.renderer,/software|SwiftShader/i)
  assert.equal(data.mixed[3],255)
  assert.ok(data.mixed.slice(0,3).every(c=>Math.abs(c-128)<=1))
  assert.deepEqual(data.exact,[1.5,0.25,0.75,1])
  assert.deepEqual(data.tent,[234,234,234,255])
  assert.deepEqual(data.reversed,data.tent)
  assert.deepEqual(data.split,[233,233,233,255])
})
