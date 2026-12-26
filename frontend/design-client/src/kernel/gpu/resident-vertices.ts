import { ResidentGeometry } from './resident-geometry'

type Bank = { offset: number; size: number; mirror: ResidentGeometry }
const maxBanks = 4
const minBankBytes = 4096

/** Exact vertex ranges in a single device allocation. Entries are ordered
 * least-recently used first. Spare quarters can hold additional tiles while
 * larger packets keep the original two-half layout. No extra GPU allocation. */
export class ResidentVertices {
  private readonly banks: Bank[] = []
  private readonly single = new ResidentGeometry()
  private capacity = 0
  private activeOffset = 0

  get offset() { return this.activeOffset }
  get bytes() { return this.banks.reduce((sum, bank) => sum + bank.mirror.bytes, this.single.bytes) }

  reset() {
    this.single.reset()
    this.banks.length = 0
    this.capacity = this.activeOffset = 0
  }

  private select(size: number): Bank {
    for (let offset = 0; offset + size <= this.capacity; offset += size) {
      if (!this.banks.some(bank => offset < bank.offset + bank.size && bank.offset < offset + size)) {
        return { offset, size, mirror: new ResidentGeometry() }
      }
    }
    // Prefer a cold bank of the right size. Its mirror can still suppress
    // identical spans. A half-size packet may have to evict two quarters.
    const index = this.banks.findIndex(bank => bank.size === size)
    if (index >= 0) return this.banks.splice(index, 1)[0]
    const offset = Math.floor(this.banks[0].offset / size) * size
    for (let i = this.banks.length - 1; i >= 0; i--) {
      const bank = this.banks[i]
      if (offset < bank.offset + bank.size && bank.offset < offset + size) this.banks.splice(i, 1)
    }
    return { offset, size, mirror: new ResidentGeometry() }
  }

  upload(vertices: Float32Array, capacity: number, enabled: boolean, sparse: boolean,
    write: (offset: number, data: Uint32Array<ArrayBuffer>) => void) {
    if (this.capacity !== capacity) {
      this.reset()
      this.capacity = capacity
    }
    if (!vertices.byteLength) {
      this.activeOffset = 0
      return 0
    }
    // The driver supplies a power-of-two capacity. Unbanked packets own
    // the entire address space and cannot borrow an overlapping bank.
    if (!enabled || vertices.byteLength < minBankBytes || vertices.byteLength > capacity / 2 ||
        !Number.isSafeInteger(capacity) || !Number.isInteger(Math.log2(capacity))) {
      this.banks.length = 0
      this.activeOffset = 0
      return this.single.upload(vertices, sparse, write)
    }
    if (this.single.bytes) this.single.reset()
    for (let i = this.banks.length - 1; i >= 0; i--) {
      const bank = this.banks[i]
      if (!bank.mirror.matches(vertices)) continue
      if (i !== this.banks.length - 1) this.banks.push(this.banks.splice(i, 1)[0])
      this.activeOffset = bank.offset
      return 0
    }
    const size = vertices.byteLength <= capacity / maxBanks ? capacity / maxBanks : capacity / 2
    const bank = this.select(size)
    try {
      const transferred = bank.mirror.upload(vertices, sparse, (start, data) => write(start + bank.offset, data))
      this.activeOffset = bank.offset
      this.banks.push(bank)
      return transferred
    } catch (error) {
      this.reset()
      throw error
    }
  }
}
