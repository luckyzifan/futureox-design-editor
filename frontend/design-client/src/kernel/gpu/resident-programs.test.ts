import {expect,test} from 'vitest'
import {ResidentPrograms} from './resident-programs'
import type {PathMesh} from './types'
const area=(first:number,count:number,hash:number):NonNullable<PathMesh['area']>=>({first,count,fingerprint:[hash,0]})
test('program offsets survive packet repacking, camera variants, and exact hash collisions',()=>{
  const arena=new ResidentPrograms(4096),device=new Uint32Array(4096)
  const run=(words:number[],paths:NonNullable<PathMesh['area']>[])=>{
    const source=new Uint32Array(words),plan=arena.plan(new Float32Array(source.buffer),paths)!
    if(plan.upload)device.set(plan.upload.data,plan.upload.offset/4)
    for(const p of paths){const at=plan.offsets.get(p.first)!*4;expect(device.subarray(at,at+p.count*4)).toEqual(source.subarray(p.first*4,(p.first+p.count)*4))}
    return plan
  }
  const a=[0x80000000,0x7fc00001,3,4],b=[5,6,7,8],c=[9,10,11,12]
  expect(run([...a,...b],[area(0,1,7),area(1,1,7)]).hits).toBe(0)
  const next=run([...b,...c,...a],[area(0,1,7),area(1,1,8),area(2,1,7)])
  expect(next.hits).toBe(2);expect(next.upload?.data.byteLength).toBe(16)
  expect(next.offsets.get(0)).toBe(1);expect(next.offsets.get(2)).toBe(0)
  expect(run([...a,...b],[area(0,1,7),area(1,1,7)]).upload).toBeUndefined()
  arena.reset();expect(run(a,[area(0,1,7)]).hits).toBe(0)
})
test('capacity rollover fully replaces aliases and unsupported packets fall back',()=>{
  const arena=new ResidentPrograms(16,3),device=new Uint32Array(16)
  for(let i=0;i<30;i++){
    const source=Float32Array.from({length:12},(_,j)=>i*16+j),paths=[area(0,1,i),area(1,2,i+1)]
    const p=arena.plan(source,paths)!;if(p.upload)device.set(p.upload.data,p.upload.offset/4)
    expect(arena.bytes).toBeLessThanOrEqual(64)
    for(const path of paths){const first=p.offsets.get(path.first)!;expect(device.subarray(first*4,(first+path.count)*4)).toEqual(new Uint32Array(source.buffer,path.first*16,path.count*4))}
  }
  expect(arena.plan(new Float32Array(4),[{first:0,count:1}])).toBeUndefined()
  expect(arena.plan(new Float32Array(4),[area(1,1,2)])).toBeUndefined()
  expect(arena.plan(new Float32Array(20),[area(0,5,2)])).toBeUndefined()
})

test('duplicate curve misses do not force a reset at the history limit', () => {
  const arena = new ResidentPrograms(16, 4)
  const warm = new Float32Array([1,2,3,4,5,6,7,8,9,10,11,12])
  const paths = [area(0,1,1), area(1,1,2), area(2,1,3)]
  const first = arena.plan(warm,paths)!
  const mixed = new Float32Array([1,2,3,4,9,8,7,-0,9,8,7,-0])
  const next = arena.plan(mixed,[area(0,1,1),area(1,1,4),area(2,1,4)],16)!
  expect(next.words.buffer).toBe(first.words.buffer)
  expect(next.upload?.data.byteLength).toBe(16)
  expect(next.offsets.get(1)).toBe(next.offsets.get(2))
  expect(arena.exactPlan(warm,paths)?.hits).toBe(3)
  mixed[11] = 0
  const changed = arena.plan(mixed,[area(0,1,1),area(1,1,4),area(2,1,4)],16)!
  expect(changed.offsets.get(1)).not.toBe(changed.offsets.get(2))
})

test('resident scene replays revalidate words, own their offsets and discard recycled layouts', () => {
  const arena = new ResidentPrograms(16, 4)
  const paths = [area(0,1,7),area(1,1,7)]
  const a = new Float32Array([1,2,3,4, 5,6,7,8])
  const b = new Float32Array([9,10,11,12, 13,14,15,16])
  const plan = arena.plan(a, paths)!
  plan.offsets.clear()
  arena.plan(b, paths)
  expect([...arena.exactPlan(a, paths)!.offsets]).toEqual([[0,0],[1,1]])
  const mixed = new Float32Array([...a.slice(0,4), 7,6,5,4])
  const update = arena.plan(mixed, paths, 16, 4, true)!
  expect(update.uploads?.[0].data.byteLength).toBe(16)
  expect(arena.exactPlan(a, paths)).toBeUndefined()
  expect(arena.exactPlan(mixed, paths)?.hits).toBe(2)
  expect(arena.plan(mixed, paths, 16, 4, false, 4)).toBeUndefined()
  expect(arena.plan(mixed, paths)?.uploads).toEqual([])
  expect(arena.sceneIndexBytes).toBeGreaterThan(0)
  arena.reset()
  expect(arena.sceneIndexBytes).toBe(0)
  expect(arena.exactPlan(mixed, paths)).toBeUndefined()
})

test('replays check all four words of the last curve, including subarray boundaries', () => {
  const arena = new ResidentPrograms(16, 4)
  const words = new Uint32Array(14)
  const view = new Float32Array(words.buffer, 4, 12)
  const paths = [area(0, 1, 7), area(1, 2, 8)]
  arena.plan(view, paths)
  words[0] = words[13] = 0x7fc00001
  for (let i = 9; i <= 12; i++) {
    expect(arena.exactPlan(view, paths)?.hits).toBe(2)
    words[i] = i & 1 ? 0x80000000 : 0x7fc00002
    expect(arena.exactPlan(view, paths)).toBeUndefined()
    words[i] = 0
  }
  expect(arena.exactPlan(view.subarray(0, 11), paths)).toBeUndefined()
})

test('exact hit inspection is read-only and preserves word-exact packed offsets',()=>{
  const arena=new ResidentPrograms(16,3), a=[0x80000000,0x7fc00001,3,4], b=[5,6,7,8]
  const source=new Uint32Array([...a,...b]), initial=arena.plan(new Float32Array(source.buffer),[area(0,1,7),area(1,1,7)])!
  const words=initial.words.slice(), buffer=initial.words.buffer, bytes=arena.bytes
  const packed=new Uint32Array([99,99,99,99,...b,...a,99,99,99,99])
  const values=new Float32Array(packed.buffer,16,8), paths=[area(0,1,7),area(1,1,7)]
  const plan=arena.exactPlan(values,paths)!
  expect([...plan.offsets]).toEqual([[0,1],[1,0]]);expect(plan.hits).toBe(2);expect(plan.hitBytes).toBe(32)
  expect(plan.upload).toBeUndefined();expect(plan.words.buffer).toBe(buffer);expect(plan.words).toEqual(words)
  expect(arena.bytes).toBe(bytes)
  // Same hash, signed zero and NaN payload changes must not become hits.
  for(const [index,word] of [[4,0],[5,0x7fc00002],[7,444]]){
    const changed=new Uint32Array(values.buffer,values.byteOffset,values.length).slice();changed[index]=word
    expect(arena.exactPlan(new Float32Array(changed.buffer),paths)).toBeUndefined()
    expect(initial.words).toEqual(words);expect(arena.bytes).toBe(bytes)
  }
  const next=arena.plan(new Float32Array(source.buffer),[area(0,1,7),area(1,1,7)])!
  expect(next.upload).toBeUndefined();expect(next.words.buffer).toBe(buffer)
})
test.each(['miss','invalid','conflict','maxWords','maxEntries'] as const)('exact %s inspection never resets or grows a bounded arena',kind=>{
  const arena=new ResidentPrograms(8,2),values=new Float32Array([1,2,3,4]),p=area(0,1,1)
  const initial=arena.plan(values,[p])!,words=initial.words.slice(),buffer=initial.words.buffer
  let requested=values,paths=[p]
  if(kind==='miss')paths=[area(0,1,2)]
  if(kind==='invalid')paths=[area(0,0,1)]
  if(kind==='conflict')paths=[p,area(0,1,2)]
  if(kind==='maxWords'){requested=new Float32Array(12);paths=[area(0,3,1)]}
  if(kind==='maxEntries'){requested=new Float32Array(12);paths=[area(0,1,1),area(1,1,2),area(2,1,3)]}
  expect(arena.exactPlan(requested,paths)).toBeUndefined()
  const after=arena.exactPlan(values,[p])!
  expect(after.words.buffer).toBe(buffer);expect(after.words).toEqual(words);expect(after.upload).toBeUndefined()
})

test('a capacity miss replaces a completed cold slot, protecting exact hits and same-hash aliases', () => {
  const arena = new ResidentPrograms(16, 4)
  const device = new Uint32Array(16)
  const run = (values:number[], valid:number, recycle:boolean) => {
    const src = new Uint32Array(values)
    const paths = Array.from({length:src.length/4}, (_,i) => area(i,1,7))
    const plan = arena.plan(new Float32Array(src.buffer),paths,valid,4,recycle)
    if (!plan) throw Error('Expected a valid plan')
    for (const upload of plan.uploads ?? []) device.set(upload.data,upload.offset/4)
    for (const p of paths) {
      const index = plan.offsets.get(p.first)
      if (index === undefined) throw Error('Missing program')
      expect(device.slice(index*4,index*4+4)).toEqual(src.slice(p.first*4,p.first*4+4))
    }
    return plan
  }
  const a=[0x80000000,0x7fc00001,1,2], b=[4,5,6,7], c=[8,9,10,11], d=[12,13,14,15]
  run([...a,...b,...c,...d],0,false)
  const after = run([...c,...a,0,0x7fc00002,1,2],16,true)
  expect(after.hits).toBe(2)
  expect(after.uploads?.map(u=>[u.offset,u.data.byteLength])).toEqual([[16,16]])
  expect(after.offsets.get(0)).toBe(2)
  expect(after.offsets.get(1)).toBe(0)
  expect(run([...a,...d],16,true).hits).toBe(2)
  expect(run([...c,...b],0,true).hits).toBe(0)
})

test('recycling declines size mismatches without leaking a partial plan', () => {
  const arena = new ResidentPrograms(12, 3)
  arena.plan(Float32Array.from({length:12},(_,i)=>i),[area(0,1,1),area(1,1,2),area(2,1,3)])
  const values = Float32Array.from({length:12},(_,i)=>i<4?i:i+80)
  const result=arena.plan(values,[area(0,1,1),area(1,2,4)],12,4,true)
  expect(result?.hits).toBe(0)
  expect(result?.words).toEqual(new Uint32Array(values.buffer))
  expect(arena.bytes).toBeLessThanOrEqual(48)
})

test('the history cap responds to host display occupancy without truncating the requested geometry', async () => {
  const { programHistoryWords } = await import('./resident-programs')
  const mib = 1024*1024
  expect(programHistoryWords(128*mib,0)).toBe(4*mib)
  expect(programHistoryWords(128*mib,126*mib)).toBe(mib/4)
  expect(programHistoryWords(512*mib,513*mib)).toBe(0)
  expect(programHistoryWords(NaN,0)).toBe(0)
  const arena = new ResidentPrograms(8192)
  const values = new Float32Array(512).fill(2.5)
  arena.plan(values,[area(0,64,1)])
  expect(arena.bytes).toBe(16384)
  const compact = arena.plan(values,[area(0,64,1)],4096,1024,true,512)
  expect(compact?.words.byteLength).toBe(1024)
  expect(arena.bytes).toBe(2048)
  expect(arena.plan(values,[area(0,64,1)],512,1024,true,128)).toBeUndefined()
  expect(arena.exactPlan(values,[area(0,64,1)])?.hits).toBe(1)
})
