/** Fixed-size CPU mirror of the persistent display transform buffer. Compare
 * after f32 conversion, retain signed zero, coalesce nearby writes with a fixed call cap. */
export class ResidentUniforms {
  readonly data: Float32Array<ArrayBuffer>
  private first = Infinity
  private last = -1
  private dirty?: Uint8Array
  private invalid = false
  constructor(private slots=4096) {
    this.data=new Float32Array(slots*64)
    if (import.meta.env.VITE_DESIGN_SPARSE_TRANSFORM_UPLOAD === '1') this.dirty = new Uint8Array(slots)
  }
  begin() {
    if (this.dirty && this.last >= 0) this.dirty.fill(0, this.first, this.last + 1)
    this.first=Infinity;this.last=-1
  }
  set(slot:number,values:readonly number[]) {
    if(!Number.isSafeInteger(slot)||slot<0||slot>=this.slots||values.length!==12)throw Error('Invalid resident transform slot')
    const offset=slot*64
    let changed=false
    for(let i=0;i<12;i++){
      const value=Math.fround(values[i])
      if(!Object.is(this.data[offset+i],value)){this.data[offset+i]=value;changed=true}
    }
    if(changed){if (this.dirty) this.dirty[slot] = 1;this.first=Math.min(this.first,slot);this.last=Math.max(this.last,slot)}
  }
  upload(write: (offset: number, data: Float32Array<ArrayBuffer>) => void, fullSlots?: number): number {
    const send = (first: number, end: number) => {
      const data = this.data.subarray(first * 64, end * 64)
      if (data.length) write(first * 256, data)
      return data.byteLength
    }
    try {
      if (this.invalid) {
        const bytes = send(0, this.slots)
        this.invalid = false
        return bytes
      }
      if (fullSlots !== undefined) return send(0, fullSlots)
      if (this.last < 0) return 0
      if (!this.dirty || this.last - this.first < 16) return send(this.first, this.last + 1)
      const spans: [number, number][] = []
      let start = this.first, previous = start
      for (let i = start + 1; i <= this.last; i++) {
        if (!this.dirty[i]) continue
        if (i - previous > 16) {
          if (spans.length === 7) return send(this.first, this.last + 1)
          spans.push([start, previous + 1])
          start = i
        }
        previous = i
      }
      let bytes = 0
      for (const [a, b] of spans) bytes += send(a, b)
      return bytes + send(start, this.last + 1)
    } catch (error) {
      // Some writes might already be queued. Restore the complete mirror
      // before any slot can be read again, even if the next frame is shorter.
      this.invalid = true
      throw error
    }
  }
  changed() {
    return this.last<0?undefined:{offset:this.first*256,data:this.data.subarray(this.first*64,(this.last+1)*64)}
  }
}
