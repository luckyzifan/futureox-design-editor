/** Device-local descriptors. Resource identity (including the uniform buffer
 * and offset) is part of every key; pixel/uniform contents are never cached.
 * The bounded group map cannot retain unlimited retired texture descriptors. */
export class GpuBindingCache {
  private ids = new WeakMap<object, number>()
  private next = 0
  private views = new WeakMap<GPUTexture, GPUTextureView>()
  private groups = new Map<string, GPUBindGroup>()
  private mruKey?: string
  private mruGroup?: GPUBindGroup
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
    this.mruKey = undefined
    this.mruGroup = undefined
  }
  get size() { return this.groups.size }
  id(resource: object): number {
    let id = this.ids.get(resource)
    if (id === undefined) { id = ++this.next; this.ids.set(resource, id) }
    return id
  }
  view(texture: GPUTexture) {
    let view = this.views.get(texture)
    if (!view) { view = texture.createView(); this.views.set(texture, view); this.viewCreates++ }
    return view
  }
  lookup(key: string): GPUBindGroup | undefined {
    if (key === this.mruKey && this.mruGroup !== undefined) {
      this.groupHits++
      return this.mruGroup
    }
    const hit = this.groups.get(key)
    if (!hit) return undefined
    this.groups.delete(key)
    this.groups.set(key, hit)
    this.mruKey = key
    this.mruGroup = hit
    this.groupHits++
    return hit
  }
  insert(key: string, group: GPUBindGroup): GPUBindGroup {
    this.groupCreates++
    if (this.groups.size >= this.limit) {
      const oldest = this.groups.keys().next().value!
      this.groups.delete(oldest)
      if (oldest === this.mruKey) { this.mruKey = undefined; this.mruGroup = undefined }
    }
    this.groups.set(key, group)
    this.mruKey = key
    this.mruGroup = group
    return group
  }
  group(resources: readonly object[], offset: number, create: () => GPUBindGroup) {
    let key = ''
    for (let i = 0; i < resources.length; i++) {
      if (i > 0) key += '/'
      key += this.id(resources[i])
    }
    key += ':' + offset
    const hit = this.lookup(key)
    if (hit) return hit
    return this.insert(key, create())
  }
}
