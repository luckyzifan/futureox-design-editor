/** Device-local descriptors. Resource identity (including the uniform buffer
 * and offset) is part of every key; pixel/uniform contents are never cached.
 * The bounded group map cannot retain unlimited retired texture descriptors. */
export class GpuBindingCache {
  private ids = new WeakMap<object, number>()
  private next = 0
  private views = new WeakMap<GPUTexture, GPUTextureView>()
  private groups = new Map<string, GPUBindGroup>()
  private recentKey?: string
  private recentGroup?: GPUBindGroup
  viewCreates = 0
  groupCreates = 0
  groupHits = 0
  constructor(readonly limit = 2048) {}
  begin() { this.viewCreates = this.groupCreates = this.groupHits = 0 }
  clear() {
    this.groups.clear()
    this.views = new WeakMap()
    this.ids = new WeakMap()
    this.next = 0
    this.recentKey = undefined
    this.recentGroup = undefined
  }
  get size() { return this.groups.size }
  view(texture: GPUTexture) {
    let view = this.views.get(texture)
    if (!view) { view = texture.createView(); this.views.set(texture, view); this.viewCreates++ }
    return view
  }
  private idOf(resource: object): number {
    let id = this.ids.get(resource)
    if (id === undefined) { id = ++this.next; this.ids.set(resource, id) }
    return id
  }
  group(resources: readonly object[], offset: number, create: () => GPUBindGroup) {
    const n = resources.length
    let key: string
    if (n === 5) {
      key = `${this.idOf(resources[0])}/${this.idOf(resources[1])}/${this.idOf(resources[2])}/${this.idOf(resources[3])}/${this.idOf(resources[4])}:${offset}`
    } else if (n === 6) {
      key = `${this.idOf(resources[0])}/${this.idOf(resources[1])}/${this.idOf(resources[2])}/${this.idOf(resources[3])}/${this.idOf(resources[4])}/${this.idOf(resources[5])}:${offset}`
    } else if (n === 1) {
      key = `${this.idOf(resources[0])}:${offset}`
    } else if (n === 2) {
      key = `${this.idOf(resources[0])}/${this.idOf(resources[1])}:${offset}`
    } else {
      key = ''
      for (let i = 0; i < n; i++) {
        if (i) key += '/'
        key += this.idOf(resources[i])
      }
      key += ':' + offset
    }
    if (this.recentKey === key && this.recentGroup) {
      this.groupHits++
      return this.recentGroup
    }
    const hit = this.groups.get(key)
    const group = hit ?? create()
    if (hit) {
      this.groupHits++
      this.groups.delete(key)
    } else {
      this.groupCreates++
      if (this.groups.size >= this.limit) this.groups.delete(this.groups.keys().next().value!)
    }
    this.groups.set(key, group)
    this.recentKey = key
    this.recentGroup = group
    return group
  }
}
