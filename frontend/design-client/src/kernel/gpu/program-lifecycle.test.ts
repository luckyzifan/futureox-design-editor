import {expect,test,vi} from 'vitest'
import {WebGpuDriver} from './webgpu'
import {ResidentPrograms} from './resident-programs'

test('GPU arena growth copies before destruction and survives shrink, reset and legacy packets',()=>{
  const usage={STORAGE:128,COPY_SRC:4,COPY_DST:8,VERTEX:32}
  vi.stubGlobal('GPUBufferUsage',usage)
  // Buffer lifecycle unit: no canvas context or pixel result is simulated.
  vi.stubGlobal('OffscreenCanvas',class { constructor(readonly width:number,readonly height:number){} })
  type Buffer={size:number;usage:number;data:Uint8Array;destroyed:boolean;destroy():void}
  let copies=0
  const device={
    createBuffer({size,usage}:{size:number;usage:number}):Buffer{return {size,usage,data:new Uint8Array(size),destroyed:false,destroy(){this.destroyed=true}}},
    createCommandEncoder(){const commands:(()=>void)[]=[];return {
      copyBufferToBuffer(a:Buffer,from:number,b:Buffer,to:number,bytes:number){
        expect(a.usage&usage.COPY_SRC).not.toBe(0);expect(b.usage&usage.COPY_DST).not.toBe(0)
        commands.push(()=>{expect(a.destroyed||b.destroyed).toBe(false);b.data.set(a.data.subarray(from,from+bytes),to);copies++})
      },finish(){return commands}}},
    queue:{submit(commands:(()=>void)[][]){for(const list of commands)for(const c of list)c()},
      writeBuffer(buffer:Buffer,offset:number,words:Uint32Array){expect(buffer.destroyed).toBe(false);expect(buffer.usage&usage.COPY_DST).not.toBe(0);buffer.data.set(new Uint8Array(words.buffer,words.byteOffset,words.byteLength),offset)}},
    pushErrorScope(){},
  }
  try {
    const driver=Object.assign(new WebGpuDriver(true),{device,programArena:new ResidentPrograms(32768,64),areaPipeline:{}}) as any
    const fixed=Float32Array.from({length:4096},(_,i)=>i+.25)
    const verify=(frame:number,legacy=false)=>{
      const source=new Float32Array(8192);source.set(fixed);source.set(Float32Array.from({length:4096},(_,i)=>frame*4096+i+.5),4096)
      const paths=[{first:0,count:1024,fingerprint:[1,0]},{first:1024,count:1024,fingerprint:[frame+2,0]}]
      driver.scenePrograms=legacy?undefined:paths;driver.begin(new Float32Array(0),source)
      const actual=new Uint32Array(driver.curves.data.buffer),expected=new Uint32Array(source.buffer)
      for(const path of paths){const at=legacy?path.first:driver.programOffsets.get(path.first);expect(actual.subarray(at*4,at*4+4096)).toEqual(expected.subarray(path.first*4,path.first*4+4096))}
    }
    for(let i=0;i<14;i++)verify(i)
    expect(copies).toBeGreaterThan(0)
    driver.curveShrink={frames:60,maxDemand:16};driver.shrinkCapacities();verify(14)
    verify(15,true);verify(16)
  } finally {vi.unstubAllGlobals()}
})

test('ResidentPrograms retains >8192 paths on 20k-node scenes and skips clean pages on arena reset',()=>{
  const arena=new ResidentPrograms()
  const count=12_000
  const curves=Float32Array.from({length:count*4},(_,i)=>i+0.5)
  const paths=Array.from({length:count},(_,i)=>({first:i,count:1,fingerprint:[i+1,42] as [number,number]}))
  const first=arena.plan(curves,paths,0)
  expect(first).toBeDefined()
  expect(first!.hits).toBe(0)
  expect(first!.uploads?.reduce((s,u)=>s+u.data.byteLength,0)).toBe(curves.byteLength)

  // Warm revisit of 12,000 paths uploads 0 bytes (previously fell back above 8,192 entries).
  const second=arena.plan(curves,paths,curves.length)
  expect(second).toBeDefined()
  expect(second!.hits).toBe(count)
  expect(second!.uploads).toEqual([])

  // Bounded arena eviction diffs against already-resident GPU words by 4 KiB pages.
  const bounded=new ResidentPrograms(4096,3)
  const blockA=Float32Array.from({length:2048},(_,i)=>i+1.25)
  const blockB=Float32Array.from({length:2048},(_,i)=>i+9.75)
  const frame1=new Float32Array(4096);frame1.set(blockA,0);frame1.set(blockB,2048)
  const p1=bounded.plan(frame1,[
    {first:0,count:512,fingerprint:[10,1]},
    {first:512,count:512,fingerprint:[20,1]},
  ],0)!
  const gpuDevice=new Uint32Array(4096)
  for(const u of p1.uploads!)gpuDevice.set(u.data,u.offset/4)

  // Exceed maxEntries=3 while keeping the first 2048 words identical at offset 0.
  const blockC=Float32Array.from({length:1024},(_,i)=>i+55.5)
  const blockD=Float32Array.from({length:1024},(_,i)=>i+77.5)
  const frame2=new Float32Array(4096);frame2.set(blockA,0);frame2.set(blockC,2048);frame2.set(blockD,3072)
  const p2=bounded.plan(frame2,[
    {first:0,count:512,fingerprint:[10,1]},
    {first:512,count:256,fingerprint:[30,1]},
    {first:768,count:256,fingerprint:[40,1]},
  ],4096,1024)!
  const uploadedBytes=p2.uploads!.reduce((s,u)=>s+u.data.byteLength,0)
  // First two 1024-word pages (blockA = 8192 bytes) are clean on GPU and skipped!
  expect(uploadedBytes).toBe(8192)
  for(const u of p2.uploads!)gpuDevice.set(u.data,u.offset/4)
  expect(gpuDevice.subarray(0,4096)).toEqual(new Uint32Array(frame2.buffer))
})
