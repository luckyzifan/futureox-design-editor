import type { kernelTextLayout } from './kernel/picking'

type Layout = ReturnType<typeof kernelTextLayout>
type Glyph = Layout['glyphs'][number]
type Line = Layout['lines'][number]
type Span = Pick<Glyph, 'cluster' | 'clusterEnd' | 'pathTransform'> & {
  left: number; right: number; baselineY: number; top?: number; rtl: boolean
}

/** Lines are logical UTF-16 ranges, glyphs are in visual order. Keep the
 * first visual cluster on ties, including adjacent runs with different RTL. */
export function indexTextGeometry(layout: Layout | undefined, path: boolean) {
  const lines = layout?.lines ?? [], all = layout?.glyphs ?? []
  const starts = new Map<number, Line>()
  const ordered = lines.every((l, i) => !i || l.start >= lines[i-1].end && l.start > lines[i-1].start)
  for (const line of lines) if (!starts.has(line.start)) starts.set(line.start, line)
  function line(offset: number, affinity: 'upstream' | 'downstream' = 'downstream') {
    const start = starts.get(offset)
    if (start && affinity === 'downstream') return start
    let lo = 0, hi = lines.length
    if (ordered) {
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (lines[mid].end < offset) lo = mid + 1
        else hi = mid
      }
      if (lines[lo]?.start < offset) return lines[lo]
    } else {
      const match = lines.find(l => l.start < offset && offset <= l.end)
      if (match) return match
    }
    return start ?? lines.at(-1)
  }
  const rows = new Map<Line, Glyph[]>()
  if (!path && ordered) for (const g of all) {
    const l = line(g.cluster)
    if (!l || g.cluster < l.start || g.cluster >= l.end) continue
    const row = rows.get(l)
    if (row) row.push(g)
    else rows.set(l, [g])
  }
  const empty: Glyph[] = []
  function glyphs(l?: Line) {
    if (path || !l) return all
    if (ordered) return rows.get(l) ?? empty
    let row = rows.get(l)
    if (!row) {
      row = all.filter(g => g.cluster >= l.start && g.cluster < l.end)
      rows.set(l, row)
    }
    return row
  }
  function build(l?: Line) {
    const visual: Span[] = []
    for (const g of glyphs(l)) {
      const left = Math.min(g.x, g.x + g.advance), right = Math.max(g.x, g.x + g.advance)
      const prev = visual.at(-1)
      if (prev && prev.cluster === g.cluster && prev.clusterEnd === g.clusterEnd && prev.rtl === !!g.rtl) {
        prev.left = Math.min(prev.left, left)
        prev.right = Math.max(prev.right, right)
      } else {
        const row = path ? line(g.cluster) : l
        const top = row && (row.baselineOffset !== undefined ? row.baselineOffset - row.height : row.y - g.y)
        visual.push({cluster: g.cluster, clusterEnd: g.clusterEnd, left, right, rtl: !!g.rtl,
          baselineY: g.y, pathTransform: g.pathTransform, top})
      }
    }
    // Multiple glyphs may share a logical interval after case conversion.
    // On disjoint ranges use O(1) starts and binary search for interior offsets.
    const exact = new Map<number, Span>()
    const logical: Span[] = []
    let simple = true
    for (const c of visual) {
      const first = exact.get(c.cluster)
      if (first) {
        if (first.clusterEnd !== c.clusterEnd) simple = false
      } else {
        exact.set(c.cluster, c)
        logical.push(c)
      }
    }
    logical.sort((a, b) => a.cluster - b.cluster)
    simple &&= logical.every((c, i) => c.clusterEnd > c.cluster && (!i || logical[i-1].clusterEnd <= c.cluster))
    return (offset: number): { covering?: Span; previous?: Span } => {
      if (!simple) {
        let previous: Span | undefined
        for (const c of visual) {
          if (c.cluster <= offset && offset < c.clusterEnd) return { covering: c }
          if (c.clusterEnd <= offset && (!previous || c.clusterEnd > previous.clusterEnd)) previous = c
        }
        return { previous }
      }
      const covering = exact.get(offset)
      if (covering) return { covering }
      let lo = 0, hi = logical.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (logical[mid].cluster <= offset) lo = mid + 1
        else hi = mid
      }
      const c = logical[lo - 1]
      return c && offset < c.clusterEnd ? { covering: c } : { previous: c }
    }
  }
  const lookups = new Map<Line | undefined, ReturnType<typeof build>>()
  return {line, glyphs, lookup(l: Line | undefined, offset: number) {
    const key = path ? undefined : l
    let lookup = lookups.get(key)
    if (!lookup) { lookup = build(key); lookups.set(key, lookup) }
    return lookup(offset)
  }}
}

/** Only join touching, untransformed highlight boxes on the same baseline.
 * Negative advances, overlapping glyphs and path poses keep painter order. */
export function selectionRects(glyphs: Glyph[], range: readonly number[], at: (offset: number) => {flat: {y: number}; height: number}) {
  const boxes: { x: number; y: number; width: number; height: number; pose?: Glyph['pathTransform'] }[] = []
  for (const g of glyphs) {
    if (g.cluster >= range[1] || g.clusterEnd <= range[0]) continue
    const {flat: {y}, height} = at(g.cluster)
    const last = boxes.at(-1)
    if (last && !last.pose && !g.pathTransform && last.y === y && last.height === height &&
        g.advance > 0 && last.width > 0 && last.x + last.width === g.x) {
      last.width = g.x + g.advance - last.x
    } else boxes.push({x: g.x, y, width: g.advance, height, pose: g.pathTransform})
  }
  return boxes
}
