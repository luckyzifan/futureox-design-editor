import type { Point } from './model'

export type DropImageSize = { width: number; height: number }
export type DropImagePlacement = Point & DropImageSize

/** Arrange multiple dropped images as a compact masonry grid. Equal-size
 * images form a regular grid; mixed aspect ratios fill the shortest column. */
export function arrangeDroppedImages(items: readonly DropImageSize[], origin: Point, gap = 20): DropImagePlacement[] {
  if (!items.length) return []
  if (items.length === 1) return [{ x: origin.x, y: origin.y, ...items[0] }]
  const columns = Math.min(items.length, Math.ceil(Math.sqrt(items.length)))
  const heights = Array.from({ length: columns }, () => 0)
  const widths = Array.from({ length: columns }, () => 0)
  const assigned: { column: number; y: number }[] = []
  for (const item of items) {
    let column = 0
    for (let i = 1; i < columns; i++) if (heights[i] < heights[column] - 1e-9) column = i
    assigned.push({ column, y: heights[column] })
    heights[column] += item.height + gap
    widths[column] = Math.max(widths[column], item.width)
  }
  const columnX: number[] = []
  let cursor = 0
  for (let i = 0; i < columns; i++) {
    columnX.push(cursor)
    cursor += widths[i] + gap
  }
  return items.map((item, index) => ({
    x: origin.x + columnX[assigned[index].column],
    y: origin.y + assigned[index].y,
    width: item.width,
    height: item.height,
  }))
}
