import { multiply } from './geometry'
import type { Matrix, Paint, PatternTile } from './model'

/** Strict-vector SVG placement of a tiled image fill.
 *
 * The kernel samples a tiled image as `fract((paintPoint - offset) / period)`
 * (see `design-geometry/src/pattern_fill.rs`). A `<pattern>` repeats exactly
 * that lattice, so an image paint whose period is authored on both axes has a
 * lossless SVG form: the cell content is the scaled image plus its transparent
 * spacing, and rotation/offset/alignment become the pattern matrix. Staggered
 * modes use a two-row (or two-column) cell: the half-period brick shift needs
 * a second period on the perpendicular axis so no copy is clipped at a tile
 * edge.
 *
 * A `0` period means "the decoded image's native extent" to the kernel. The
 * exporter has no decoded dimensions here, so that case is not expressible and
 * stays an explicit SVG issue (the export fails closed instead of guessing).
 */
export type SvgImageTileImage = { x: number; y: number; width: number; height: number }
export type SvgImageTile = {
  width: number
  height: number
  transform: Matrix
  images: SvgImageTileImage[]
}

const finite = (value: number) => Number.isFinite(value)
const positive = (value: number) => finite(value) && value > 0

/** True when the authored tile has an exact `<pattern>` form. */
export function svgTileExpressible(tile: PatternTile | undefined): boolean {
  if (!tile || tile.mode === 'none') return false
  if (tile.mode !== 'grid' && tile.mode !== 'stagger_horizontal' && tile.mode !== 'stagger_vertical') return false
  const align = (value: unknown) => value === 'start' || value === 'center' || value === 'end'
  const spacing = tile.spacing ?? [0, 0]
  return positive(tile.size[0]) && positive(tile.size[1]) &&
    finite(tile.offset[0]) && finite(tile.offset[1]) &&
    finite(tile.rotation ?? 0) &&
    positive(tile.scale ?? 1) &&
    spacing.every(value => finite(value) && value >= 0) &&
    (tile.alignment ?? ['start', 'start']).every(align)
}

function pin(align: string | undefined, fill: number, image: number): [number, number] {
  if (align === 'center') return [fill * 0.5, image * 0.5]
  if (align === 'end') return [fill, image]
  return [0, 0]
}

const clean = (value: number) => value === 0 ? 0 : value

/** Cell geometry in the paint's local space, or null when SVG cannot repeat
 * the authored tile exactly. `fill` is the node-local box the paint covers. */
export function svgImageTile(
  paint: Paint,
  node: { width: number; height: number },
): SvgImageTile | null {
  const tile = paint.tile
  if (paint.kind !== 'image' || !svgTileExpressible(tile)) return null
  const pattern = tile!
  const spacing: [number, number] = [Math.max(0, pattern.spacing?.[0] ?? 0), Math.max(0, pattern.spacing?.[1] ?? 0)]
  const scale = pattern.scale ?? 1
  const content: [number, number] = [pattern.size[0] * scale, pattern.size[1] * scale]
  const period: [number, number] = [content[0] + spacing[0], content[1] + spacing[1]]
  const fill: [number, number] = [node.width, node.height]
  const [fillX, imageX] = pin(pattern.alignment?.[0], fill[0], content[0])
  const [fillY, imageY] = pin(pattern.alignment?.[1], fill[1], content[1])
  const radians = ((pattern.rotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(radians), sin = Math.sin(radians)
  const dx = pattern.offset[0] - imageX, dy = pattern.offset[1] - imageY
  // paint local -> node local. Pattern content is authored in paint space.
  const local: Matrix = [
    clean(cos), clean(sin), clean(-sin), clean(cos),
    clean(fillX + cos * dx - sin * dy), clean(fillY + sin * dx + cos * dy),
  ]
  const uvToLocal = (uv: Matrix): Matrix => {
    const sw = fill[0] > 0 ? fill[0] : 1, sh = fill[1] > 0 ? fill[1] : 1
    return multiply(multiply([sw, 0, 0, sh, 0, 0], uv), [1 / sw, 0, 0, 1 / sh, 0, 0])
  }
  const transform = paint.transform ? multiply(uvToLocal(paint.transform), local) : local
  const image = { x: 0, y: 0, width: content[0], height: content[1] }
  if (pattern.mode === 'stagger_horizontal') {
    // The kernel shifts even bands (mod(g.y, 2) < 1) by half a cell and
    // leaves odd bands at the authored phase. The two-row cell therefore
    // carries three clipped copies on the even band and two on the odd band.
    const y = period[1]
    return {
      width: period[0] * 2,
      height: period[1] * 2,
      transform,
      images: [
        { ...image, x: -period[0] * 0.5 },
        { ...image, x: period[0] * 0.5 },
        { ...image, x: period[0] * 1.5 },
        { ...image, y },
        { ...image, x: period[0], y },
      ],
    }
  }
  if (pattern.mode === 'stagger_vertical') {
    // Same rule on the column parity: even columns shift down half a cell.
    const x = period[0]
    return {
      width: period[0] * 2,
      height: period[1] * 2,
      transform,
      images: [
        { ...image, y: -period[1] * 0.5 },
        { ...image, y: period[1] * 0.5 },
        { ...image, y: period[1] * 1.5 },
        { ...image, x },
        { ...image, x, y: period[1] },
      ],
    }
  }
  return { width: period[0], height: period[1], transform, images: [image] }
}
