import { deflateSync } from 'fflate'
import { expect,test } from 'vitest'
import { WorkspacePager, type WorkspacePageEntry } from './workspace-pager'
const json=(id:string)=>JSON.stringify({id,payload:'abc'.repeat(1500)})
function entry(id:string):WorkspacePageEntry<string>{
 const text=json(id)
 return {revision:1,name:id,hash:id.padEnd(64,'0'),updatedAt:1000,bytes:text.length*2,snapshot:{bytes:text.length*2,read:()=>({json:text}),swapSource:{kind:'json',json:text}},prepared:id}
}
test('a later swap postMessage failure must settle or keep live an earlier pending project immediately',async()=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'Worker');let requests=0,terminations=0
 class FaultWorker {
  onmessage:((e:{data:{id:string;bytes:Uint8Array}})=>void)|null=null
  onerror=null;onmessageerror=null;dead=false
  terminate(){this.dead=true;terminations++}
  postMessage(message:{id:string;utf8:Uint8Array}){
   requests++
   if(requests===2)throw new Error('injected transport failure')
   queueMicrotask(()=>{if(!this.dead)this.onmessage?.({data:{id:message.id,bytes:deflateSync(message.utf8)}})})
  }
 }
 Object.defineProperty(globalThis,'Worker',{value:FaultWorker,writable:true,configurable:true})
 try{
  const p=new WorkspacePager<string>({ramMaxEntries:1,ramMaxBytes:1024*1024,swapMaxEntries:8,swapMaxBytes:512*1024})
  p.put('a',entry('a'));p.put('b',entry('b'));const a=p.get('a',1)!
  expect(a).toBeDefined();expect(requests).toBe(1)
  let settled=false,restored:string|undefined
  const reading=Promise.resolve(a.snapshot.read()).then(v=>{settled=true;restored=v?.json},()=>{settled=true})
  p.put('c',entry('c'));expect(requests).toBe(2)
  // A pending read must not hang for the sixty-second timeout after its worker is terminated.
  await Promise.race([reading,new Promise<void>(r=>setTimeout(r,150))])
  const prompt=settled
  if(!prompt)expect(terminations).toBeGreaterThan(0)
  expect(prompt).toBe(true)
  if(restored!==undefined)expect(restored).toBe(json('a'))
  // A subsequent healthy request must use a functioning worker and preserve bytes.
  p.put('d',entry('d'));const current=p.get('c',1)
  expect((await current?.snapshot.read())?.json).toBe(json('c'))
 }finally{if(original)Object.defineProperty(globalThis,'Worker',original);else delete (globalThis as {Worker?:unknown}).Worker}
})
