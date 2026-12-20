import type {PathMesh} from './types'
import {CURVE_PAGE_WORDS,diffWordPages} from './resident-geometry'
type Program=NonNullable<PathMesh['area']>
type Entry={offset:number;length:number}

/** Reserve at most one eighth of the host display allowance for historic
 * curves. Current geometry that cannot fit still takes the exact upload path. */
export function programHistoryWords(limitBytes: number, displayBytes: number) {
  if (!Number.isSafeInteger(limitBytes) || limitBytes < 1 || !Number.isSafeInteger(displayBytes) || displayBytes < 0)
    return 0
  return Math.floor(Math.max(0, Math.min(64*1024*1024, limitBytes/8, (limitBytes-displayBytes)/2))/4)
}
export type ProgramUpload={offset:number;data:Uint32Array<ArrayBuffer>}
export type ProgramPlan={
  offsets:Map<number,number>
  words:Uint32Array<ArrayBuffer>
  upload?:ProgramUpload
  uploads?:readonly ProgramUpload[]
  hits:number
  hitBytes:number
}

/** Exact device arena with an optional completed-slot replacement path. Stable offsets survive packet repacking and
 * camera revisits. Hashes select buckets; every reused IEEE word is checked.
 * Reset at a bounded arena/entry limit, never lower sampling quality. */
export class ResidentPrograms {
  private words=new Uint32Array(0)
  private length=0
  private entries=new Map<string,Entry[]>()
  private count=0
  constructor(private readonly maxWords=16*1024*1024,private readonly maxEntries=65536){}
  get bytes(){return this.words.byteLength}
  reset(){this.entries.clear();this.count=0;this.length=0;this.words=new Uint32Array(0)}
  private lookup(values:Float32Array,paths:Program[]) {
    const source=new Uint32Array(values.buffer,values.byteOffset,values.length)
    const unique=new Map<number,Program>()
    for(const p of paths){
      if(!p.fingerprint||p.fingerprint.length!==2||!p.fingerprint.every(Number.isSafeInteger)||
        !Number.isSafeInteger(p.first)||!Number.isSafeInteger(p.count)||p.first<0||p.count<=0||
        (p.first+p.count)*4>source.length)return undefined
      const old=unique.get(p.first)
      if(old&&(old.count!==p.count||old.fingerprint?.[0]!==p.fingerprint[0]||old.fingerprint?.[1]!==p.fingerprint[1]))return undefined
      unique.set(p.first,p)
    }
    const requests=[...unique.values()]
    const total=requests.reduce((sum,p)=>sum+p.count*4,0)
    if(total>this.maxWords||requests.length>this.maxEntries)return undefined
    const key=(p:Program)=>`${p.fingerprint![0]}:${p.fingerprint![1]}:${p.count}`
    const equal=(entry:Entry,p:Program)=>{
      const start=p.first*4
      for(let i=0;i<entry.length;i++)if(this.words[entry.offset+i]!==source[start+i])return false
      return true
    }
    const matches=requests.map(p=>this.entries.get(key(p))?.find(entry=>equal(entry,p)))
    return {source,requests,total,key,equal,matches}
  }
  /** Read-only exact hit proof. No arena reset, append, capacity growth or
   * upload is possible; hashes remain bucket selectors, never equality. */
  exactPlan(values:Float32Array,paths:Program[]):ProgramPlan|undefined {
    const found=this.lookup(values,paths)
    if(!found||found.matches.some(entry=>!entry))return undefined
    const offsets=new Map<number,number>()
    let hitBytes=0
    for(let i=0;i<found.requests.length;i++){
      const entry=found.matches[i]!
      offsets.set(found.requests[i].first,entry.offset/4);hitBytes+=entry.length*4
    }
    return {offsets,words:this.words.subarray(0,this.length),uploads:[],hits:found.requests.length,hitBytes}
  }
  // A long pan used to flush the entire arena on its first capacity miss.
  // Protect all programs referenced by this frame, including hash aliases.
  // Plan every equal-sized replacement before changing any word. If the
  // assignment does not fit, the ordinary bounded rebuild remains exact.
  private recycle(found: NonNullable<ReturnType<ResidentPrograms['lookup']>>, missing: number): ProgramPlan | undefined {
    if (!missing || missing > 64 || missing === found.requests.length) return
    const { source, requests, matches, key } = found
    const live = new Set(matches)
    const byLength = new Map<number, number[]>()
    const offsets = new Map<number,number>()
    let hits = 0, hitBytes = 0
    for (let i = 0; i < requests.length; ++i) {
      const match = matches[i], request = requests[i]
      if (match) {
        offsets.set(request.first, match.offset / 4)
        hits++
        hitBytes += match.length * 4
      } else {
        const length = request.count * 4
        const bucket = byLength.get(length)
        if (bucket) bucket.push(i)
        else byLength.set(length, [i])
      }
    }
    const plan: { slot: Entry; oldKey: string; next: Program }[] = []
    search: for (const [oldKey, bucket] of this.entries) {
      for (const slot of bucket) {
        if (live.has(slot)) continue
        const index = byLength.get(slot.length)?.pop()
        if (index === undefined) continue
        plan.push({slot, oldKey, next: requests[index]})
        if (plan.length === missing) break search
      }
    }
    if (plan.length !== missing) return
    plan.sort((a,b) => a.slot.offset - b.slot.offset)
    const uploads: ProgramUpload[] = []
    for (const { slot, oldKey, next } of plan) {
      const bucket = this.entries.get(oldKey)
      if (!bucket) throw Error('Missing resident program owner')
      bucket.splice(bucket.indexOf(slot), 1)
      if (!bucket.length) this.entries.delete(oldKey)
      const fingerprint = key(next), replacements = this.entries.get(fingerprint)
      if (replacements) replacements.push(slot)
      else this.entries.set(fingerprint, [slot])
      this.words.set(source.subarray(next.first * 4, next.first * 4 + slot.length), slot.offset)
      offsets.set(next.first, slot.offset / 4)
      const previous = uploads.at(-1)
      if (previous && previous.offset + previous.data.byteLength === slot.offset * 4)
        previous.data = this.words.subarray(previous.offset / 4, slot.offset + slot.length)
      else uploads.push({offset: slot.offset * 4, data: this.words.subarray(slot.offset, slot.offset + slot.length)})
    }
    return {offsets, words: this.words.subarray(0, this.length), uploads, hits, hitBytes}
  }

  plan(values:Float32Array,paths:Program[],gpuValidWords=0,pageWords=CURVE_PAGE_WORDS,recycle=false,historyWords=this.maxWords):ProgramPlan|undefined {
    const found=this.lookup(values,paths)
    if(!found)return undefined
    const {source,requests,total,key,equal}=found
    const limit = Number.isSafeInteger(historyWords) ? Math.min(this.maxWords, historyWords) : 0
    if (total > limit) return
    let {matches}=found
    let newWords=requests.reduce((sum,p,i)=>sum+(matches[i]?0:p.count*4),0)
    const newEntries=matches.filter(e=>!e).length
    let previousGpuWords:Uint32Array|undefined
    let previousGpuLen=0
    let didReset=false
    if(this.words.length>limit||this.length+newWords>limit||this.count+newEntries>this.maxEntries){
      if (recycle && this.words.length <= limit && gpuValidWords >= this.length && source.buffer !== this.words.buffer) {
        const replacement = this.recycle(found, newEntries)
        if (replacement) return replacement
      }
      didReset=true
      if(gpuValidWords>0&&this.length>0){
        previousGpuWords=this.words
        previousGpuLen=Math.min(this.length,gpuValidWords)
      }
      const capacity=Math.min(limit,Math.max(4096,2**Math.ceil(Math.log2(Math.max(1,total*2)))))
      this.entries.clear();this.count=0;this.length=0
      this.words=new Uint32Array(capacity);matches=requests.map(()=>undefined);newWords=total
    } else if(this.length+newWords>this.words.length){
      const capacity=Math.min(limit,Math.max(4096,2**Math.ceil(Math.log2(Math.max(total*2,this.length+newWords)))))
      const grown=new Uint32Array(capacity);grown.set(this.words.subarray(0,this.length));this.words=grown
    }
    const first=this.length,offsets=new Map<number,number>()
    const frameAdded=new Map<string,Entry[]>()
    let hits=0,hitBytes=0
    for(let i=0;i<requests.length;i++){
      const p=requests[i],fingerprint=key(p)
      // Pre-existing buckets were already checked in lookup(); only programs
      // appended earlier in this same frame can deduplicate a lookup miss.
      let entry=matches[i]||frameAdded.get(fingerprint)?.find(e=>equal(e,p))
      if(entry){hits++;hitBytes+=entry.length*4}
      else{
        entry={offset:this.length,length:p.count*4}
        this.words.set(source.subarray(p.first*4,(p.first+p.count)*4),this.length);this.length+=entry.length
        let bucket=this.entries.get(fingerprint)
        if(!bucket){bucket=[];this.entries.set(fingerprint,bucket)}
        bucket.push(entry)
        let added=frameAdded.get(fingerprint)
        if(!added){added=[];frameAdded.set(fingerprint,added)}
        added.push(entry)
        this.count++
      }
      offsets.set(p.first,entry.offset/4)
    }
    const activeWords=this.words.subarray(0,this.length)
    const upload=this.length>first?{offset:first*4,data:this.words.subarray(first,this.length)}:undefined
    const uploads:readonly ProgramUpload[]=didReset&&previousGpuWords
      ?diffWordPages(previousGpuWords,previousGpuLen,activeWords,0,pageWords)
        .map(([start,end])=>({offset:start*4,data:this.words.subarray(start,end)}))
      :upload?[upload]:[]
    return {offsets,words:activeWords,upload,uploads,hits,hitBytes}
  }
}

/** A failed queue write invalidates the whole resident proof. The driver
 * publishes validity only after the last transfer returns successfully. */
export function uploadProgramSpans(programs: ProgramPlan, valid: boolean, queue: GPUQueue, buffer: GPUBuffer) {
  const uploads = valid
    ? programs.uploads ?? (programs.upload ? [programs.upload] : [])
    : programs.words.byteLength ? [{ offset: 0, data: programs.words }] : []
  let bytes = 0
  for (const span of uploads) {
    queue.writeBuffer(buffer, span.offset, span.data)
    bytes += span.data.byteLength
  }
  return bytes
}
