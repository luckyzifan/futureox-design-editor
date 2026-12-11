import {readFileSync} from 'node:fs'
import {expect,test} from 'vitest'
import {linearToStraightRgba8,minifiedPreviewRgba8,packReadbackRows,solidRgba8,unorm8ToFloat32} from './rgba8'
test('normalized uploads preserve all byte values and respect subarray offsets',()=>{
  const bytes=Uint8Array.from({length:258},(_,i)=>i-1).subarray(1,257)
  const expected=Float32Array.from(bytes,v=>v/255)
  expect(new Uint32Array(unorm8ToFloat32(bytes).buffer)).toEqual(new Uint32Array(expected.buffer))
})
test('half-byte solid paint agrees with the native premultiplied color contract',()=>{
  expect(solidRgba8([221/255,68/255,119/255],0.625).map(v=>Math.round(v*255))).toEqual([138,42,74,159])
})
test('all opaque gray levels survive solid-paint staging unchanged',()=>{
  for(let i=0;i<256;i++)expect(solidRgba8([i/255,i/255,i/255],1).map(v=>Math.round(v*255))).toEqual([i,i,i,255])
  expect(solidRgba8([1,0.5,0],0)).toEqual([0,0,0,0])
})
test('minified pixel preview preserves the CPU half-up ties at translucent boundaries',()=>{
  const bytes=new Uint8Array([36,72,108,136,0,0,0,0,12,34,56,255])
  expect(minifiedPreviewRgba8(bytes)).toBe(bytes)
  expect([...bytes]).toEqual([68,135,203,136,0,0,0,0,12,34,56,255])
})
test('straight 8-bit preview bytes match the mapped Uint8Array.from for every kind of input',()=>{
  // The expression the WebGL fallback used before; it stays here as the reference.
  const reference=(linear:Float32Array)=>Uint8Array.from(linear,v=>Math.round(Math.max(0,Math.min(1,v))*255))
  const edge=Float32Array.from([0,1,-0,0.5/255,0.5/255-1e-9,1.5/255,NaN,Infinity,-Infinity,-1,2,1e-45,3.4e-38,1-6e-8,0.99999994,0.2,0.5,254.5/255,1-0.5/255])
  expect(linearToStraightRgba8(edge)).toEqual(reference(edge))
  let seed=123456789
  const random=()=>((seed=(seed*1664525+1013904223)>>>0)/4294967296)
  const many=Float32Array.from({length:1<<16},()=>{const kind=random();return kind<0.1?NaN:kind<0.2?Infinity:kind<0.3?-Infinity:kind<0.6?-random()*4:random()*4})
  expect(linearToStraightRgba8(many)).toEqual(reference(many))
  expect(linearToStraightRgba8(many).buffer).toBeInstanceOf(ArrayBuffer)
  expect(linearToStraightRgba8(new Float32Array(0))).toEqual(new Uint8Array(0))
})
test('a padded readback row set is copied row by row and a tight one in a single copy',()=>{
  // The loop readSurface used before; it stays here as the reference.
  const reference=(raw:Uint8Array,stride:number,rowBytes:number,rows:number)=>{
    const packed=new Uint8Array(rowBytes*rows)
    for(let y=0;y<rows;y++)packed.set(raw.subarray(y*stride,y*stride+rowBytes),y*rowBytes)
    return packed
  }
  const raw=Uint8Array.from({length:1024*5},(_,i)=>(i*7+3)&255)
  for(const [stride,rowBytes,rows] of [[1024,1000,5],[1024,1024,5],[256,256,1],[512,260,2],[0,0,0]] as const)
    expect(packReadbackRows(raw,stride,rowBytes,rows)).toEqual(reference(raw,stride,rowBytes,rows))
  // Padding bytes never enter the packed range.
  expect([...packReadbackRows(raw,1024,1000,2)]).toEqual([...raw.slice(0,1000),...raw.slice(1024,2024)])
  expect(packReadbackRows(raw,1024,1024,2)).toEqual(raw.slice(0,2048))
})
test('the readback paths use the shared helpers, not a mapped constructor or an open row loop',()=>{
  const webgl=readFileSync(new URL('./webgl.ts',import.meta.url),'utf8'),webgpu=readFileSync(new URL('./webgpu.ts',import.meta.url),'utf8')
  expect(webgl).toMatch(/straightRgba = linearToStraightRgba8\(linear\)/)
  expect(webgl).not.toMatch(/Uint8Array\.from\(linear/)
  expect(webgpu).toMatch(/packed=packReadbackRows\(raw,stride,width\*bpp,height\)/)
})
