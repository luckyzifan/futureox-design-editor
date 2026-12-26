import type { RasterTile, TileFillPriority } from './tile-cache'
import type { CanvasCamera } from '../canvas-camera'
import type { ViewportRect } from './tile-scheduler'

/** Predict only demand, never a displayed pose, sampling density or cache key.
 * Two high-refresh intervals of sustained inward motion stay inside the
 * already admitted viewport. Reversals reset the estimate immediately. */
export class ZoomDemand {
  private last?: CanvasCamera
  private speed = 0
  private at = 0
  sample(view: CanvasCamera, hz: number | undefined, at: number, reset: boolean) {
    const prev = this.last, elapsed = at - this.at
    this.last = view
    this.at = at
    if (reset || !prev || !(view.zoom > prev.zoom && prev.zoom > 0) ||
        !hz || hz <= 60 || !(elapsed > 0 && elapsed <= 64)) {
      this.speed = 0
      return undefined
    }
    const ratio = view.zoom / prev.zoom
    const rate = Math.log(ratio) / elapsed
    const sustained = this.speed > 0
    this.speed = sustained ? .5 * this.speed + .5 * rate : rate
    if (!sustained || !(ratio < 1.5)) return undefined
    const gain = Math.min(1.5, Math.exp(this.speed * Math.min(32, 2000/hz)))
    const ax = (view.x - prev.x * ratio) / (1 - ratio)
    const ay = (view.y - prev.y * ratio) / (1 - ratio)
    return (bounds: ViewportRect) => {
      const width = bounds.width / gain, height = bounds.height / gain
      const x = bounds.x + (bounds.width - width) * Math.max(0,Math.min(1,ax / (bounds.width * view.zoom)))
      const y = bounds.y + (bounds.height - height) * Math.max(0,Math.min(1,ay / (bounds.height * view.zoom)))
      return {x,y,width,height}
    }
  }
}

/** Measured request work, not GPU completion or input-to-display latency.
 * Coverage tiers always win; aging prevents cheap refinements starving a
 * costly visible region. Entries belong to one content/device scope. */
export class NavigationCost {
  private scope = ''
  private costs = new Map<string, number>()
  // Retain only keys and small counters. Stable tile order needs neither
  // per-frame string hashing nor one new Map per demand.
  private previous: string[] = []
  private ages = new Uint8Array(256)
  private nextAges = new Uint8Array(256)
  private nextKeys: string[] = []
  reset(scope: string) {
    if (scope !== this.scope) {
      this.scope = scope
      this.costs.clear()
      this.previous.length = this.nextKeys.length = 0
    }
  }
  record(scope: string, key: string, milliseconds: number) {
    if (scope !== this.scope || !Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds > 120000) return
    const old = this.costs.get(key)
    this.costs.delete(key); this.costs.set(key, old === undefined ? milliseconds : old * .75 + milliseconds * .25)
    while (this.costs.size > 256) this.costs.delete(this.costs.keys().next().value!)
  }
  choose<T extends RasterTile>(ordered: readonly T[], priorities: ReadonlyMap<T, TileFillPriority>, forecast?: ViewportRect): T | undefined {
    // No array copies or Math.min(...hugeArray) on the per-tile hot path.
    let tier = Infinity, average: number | undefined
    for (const tile of ordered) {
      tier = Math.min(tier, priorities.get(tile) ?? 2)
      if (tier === 0) break
    }
    let selected: T | undefined, best = -Infinity, aged = false
    const keys = this.nextKeys
    let remap: Map<string,number> | undefined
    let winner = -1
    keys.length = 0
    for (const tile of ordered) {
      if ((priorities.get(tile) ?? 2) !== tier) continue
      const index = keys.length
      let age = 0
      if (index < 256) {
        if (tile.key === this.previous[index]) age = this.ages[index]
        else if (this.previous.length) {
          if (!remap) {
            remap = new Map()
            for (let i=0; i<this.previous.length; i++) remap.set(this.previous[i],this.ages[i])
          }
          age = remap.get(tile.key) ?? 0
        }
        keys.push(tile.key)
        this.nextAges[index] = Math.min(4,age+1)
      }
      if (aged) continue
      if (age >= 4) { selected = tile; winner = index; aged = true; continue }
      const measured = this.costs.get(tile.key)
      if (measured === undefined && average === undefined) {
        let total = 0
        for (const ms of this.costs.values()) total += ms
        average = this.costs.size ? total / this.costs.size : 1
      }
      let score = tile.width * tile.height / Math.max(1, measured ?? average ?? 1)
      if (forecast && tile.zoom > 0) {
        const z = tile.zoom, x = tile.x - (tile.phaseX ?? 0), y = tile.y - (tile.phaseY ?? 0)
        const w = Math.min(x+tile.width,(forecast.x+forecast.width)*z) - Math.max(x,forecast.x*z)
        const h = Math.min(y+tile.height,(forecast.y+forecast.height)*z) - Math.max(y,forecast.y*z)
        if (w>0 && h>0) score *= 1 + .25*w*h/(tile.width*tile.height)
      }
      if (score > best) { selected = tile; best = score; winner = index }
    }
    if (winner >= 0 && winner < 256) this.nextAges[winner] = 0
    this.nextKeys = this.previous
    this.previous = keys
    const previousAges = this.ages
    this.ages = this.nextAges
    this.nextAges = previousAges
    return selected
  }
}
