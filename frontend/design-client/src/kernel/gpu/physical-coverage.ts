import { rectsCoverBounds } from '../tile-cache'
type PhysicalRect = { x:number;y:number;width:number;height:number;blend?:boolean }
/** Complete overwrite coverage of actual available, clipped draw rectangles.
 * This is not an Alpha test: a fully covered authored-transparent page is valid. */
export function physicalPixelCoverage(rows: readonly PhysicalRect[], width: number, height: number) {
  return rectsCoverBounds(rows, width, height)
}
/** Integer scissor ownership, not a sparse screen sample. A one-pixel gap
 * must keep native coverage false even if none of the diagnostic probes hit it. */
export function physicalCoverage(rows: readonly (PhysicalRect & { native: boolean })[], width: number, height: number) {
  const pixelCoverageComplete = rectsCoverBounds(rows, width, height)
  // Blended rows never own pixels. When every owner is native, both gates
  // have identical input and can share the first sweep, including holes.
  const mixed = rows.some(row => !row.blend && !row.native)
  const nativeCoverageComplete = mixed ? rectsCoverBounds(rows, width, height, true) : pixelCoverageComplete
  return { pixelCoverageComplete, nativeCoverageComplete }
}

/** Exact uncovered physical rectangles. Adjacent strips can stay separate:
 * this is a conservative admission proof, never a sampled quality estimate. */
export function physicalCoverageGaps(rows: readonly PhysicalRect[], width: number, height: number): PhysicalRect[] {
  // Every vertical strip uses the same top-to-bottom order. Keep the original
  // rectangles untouched and sort their references only once.
  const rects: PhysicalRect[] = []
  const edges = new Set([0, width])
  for (const row of rows) {
    if (row.blend || !(row.width > 0 && row.height > 0)) continue
    edges.add(Math.max(0, Math.min(width, row.x)))
    edges.add(Math.max(0, Math.min(width, row.x + row.width)))
    if (row.y < height && row.y + row.height > 0) rects.push(row)
  }
  const xs = [...edges].sort((a, b) => a - b)
  rects.sort((a, b) => a.y - b.y)
  const gaps: PhysicalRect[] = []
  for (let i = 1; i < xs.length; i++) {
    const left = xs[i - 1], right = xs[i]
    if (right <= left) continue
    let y = 0
    for (const row of rects) {
      if (!(row.x <= left && row.x + row.width >= right)) continue
      const top = Math.max(0, row.y)
      const bottom = Math.min(height, row.y + row.height)
      if (!(bottom > top)) continue
      if (top > y) gaps.push({ x: left, y, width: right - left, height: top - y })
      y = Math.max(y, bottom)
      if (y >= height) break
    }
    if (y < height) gaps.push({ x: left, y, width: right - left, height: height - y })
  }
  return gaps
}
