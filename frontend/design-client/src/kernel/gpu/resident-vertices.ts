import { ResidentGeometry } from './resident-geometry'

/** Two exact vertex ranges in one existing device allocation. Alternating
 * tiles can reuse A after B without retaining packet buffers or allocating
 * another GPUBuffer. Ordered queue writes precede draws using the new range. */
export class ResidentVertices {
  private first = new ResidentGeometry()
  private second?: ResidentGeometry
  private split = 0
  private activeOffset = 0

  get offset() { return this.activeOffset }
  get bytes() { return this.first.bytes + (this.second?.bytes ?? 0) }

  reset() {
    this.first.reset()
    this.second = undefined
    this.split = this.activeOffset = 0
  }

  upload(vertices: Float32Array, capacity: number, enabled: boolean, sparse: boolean,
    write: (offset: number, data: Uint32Array<ArrayBuffer>) => void) {
    // The driver owns the power-of-two capacity. Never enlarge it to get
    // a second slot. Keep empty and tiny streams on the single range path.
    const split = enabled && vertices.byteLength >= 4096 && vertices.byteLength <= capacity / 2
      ? capacity / 2 : 0
    if (split !== this.split) {
      this.reset()
      this.split = split
    }
    if (!split) return this.first.upload(vertices, sparse, write)

    const second = this.second ??= new ResidentGeometry()
    const useSecond = this.activeOffset === 0
    const current = useSecond ? this.first : second
    if (current.matches(vertices)) return 0
    const target = useSecond ? second : this.first
    const offset = useSecond ? split : 0
    try {
      const transferred = target.upload(vertices, sparse, (start, data) => write(start + offset, data))
      this.activeOffset = offset
      return transferred
    } catch (error) {
      this.reset()
      throw error
    }
  }
}
