// Physical slots stay stable when an authored node is deleted. A bounded
// directory of edits shadows the original rank map without retaining any
// document or row objects. Ordered keys are built only on enumeration.
export class NodeRoster {
  private readonly initial: readonly string[]
  private readonly ranks: ReadonlyMap<string, number>
  private readonly appended: readonly string[]
  private readonly edits: ReadonlyMap<string, number>
  readonly size: number
  private ordered?: readonly string[]

  constructor(
    initial: readonly string[],
    ranks: ReadonlyMap<string, number>,
    appended: readonly string[] = [],
    edits: ReadonlyMap<string, number> = new Map(),
    size = initial.length,
  ) {
    this.initial = initial
    this.ranks = ranks
    this.appended = appended
    this.edits = edits
    this.size = size
  }

  get slots() { return this.initial.length + this.appended.length }
  get needsCompaction() { return this.edits.size + this.appended.length > 1024 }
  keyAt(slot: number) {
    return slot < this.initial.length ? this.initial[slot] : this.appended[slot - this.initial.length]
  }
  get(id: string) {
    const rank = this.edits.get(id)
    return rank === undefined ? this.ranks.get(id) : rank < 0 ? undefined : rank
  }
  has(id: string) { return this.get(id) !== undefined }
  get keys(): readonly string[] {
    if (!this.edits.size) return this.initial
    if (!this.ordered) {
      const keys: string[] = []
      for (let slot = 0; slot < this.slots; slot++) {
        const key = this.keyAt(slot)
        if (this.get(key) === slot) keys.push(key)
      }
      this.ordered = Object.freeze(keys)
    }
    return this.ordered
  }
  resize(removed: readonly string[], added: readonly string[]) {
    const edits = new Map(this.edits)
    for (const id of removed) edits.set(id, -1)
    let slot = this.slots
    for (const id of added) edits.set(id, slot++)
    return new NodeRoster(this.initial, this.ranks, this.appended.concat(added), edits,
      this.size - removed.length + added.length)
  }
}
