import { validGridTrack, type GridTrack } from './model'

/** The field names and enum values here come from the embedded native FIG schema,
 * not the REST/plugin API. */
export type FigLayoutRecord = Record<string, unknown> & {
  stackMode?: string
  stackChildPrimaryGrow?: number
  size?: { x: number; y: number }
  minSize?: { value?: { x: number; y: number } }
  maxSize?: { value?: { x: number; y: number } }
}
export type ParsedFigGridTracks = {
  columns: number
  fillRows: boolean
  hasFlexRow: boolean
  gridColumns?: GridTrack[]
  gridRows?: GridTrack[]
  colIds: string[]
  rowIds: string[]
}

export function guidKeyOf(id: unknown): string | undefined {
  if (!id || typeof id !== 'object') return undefined
  const g = id as { sessionID?: unknown; localID?: unknown }
  if (typeof g.sessionID !== 'number' || typeof g.localID !== 'number') return undefined
  return `${g.sessionID}:${g.localID}`
}

const parsedGridTracksCache = new WeakMap<FigLayoutRecord, ParsedFigGridTracks | 'unsupported' | 'invalid'>()

export function cachedFigGridTracks(r: FigLayoutRecord): ParsedFigGridTracks | 'unsupported' | 'invalid' {
  const cached = parsedGridTracksCache.get(r)
  if (cached !== undefined) return cached
  const parsed = parseFigGridTracks(r)
  parsedGridTracksCache.set(r, parsed)
  return parsed
}

export function isFixedGridTrack(track: GridTrack): boolean {
  return track.mode === 'fixed' || (track.mode === 'hug' && track.min !== undefined && track.max !== undefined)
}
export function isFlexGridTrack(track: GridTrack): boolean {
  return track.mode === 'flex'
}

function parseFigGridTracks(r: FigLayoutRecord): ParsedFigGridTracks | 'unsupported' | 'invalid' {
  const colEntries = (r.gridColumns as { entries?: any[] } | undefined)?.entries
  const rowEntries = (r.gridRows as { entries?: any[] } | undefined)?.entries
  const colSizing = (r.gridColumnsSizing as { entries?: any[] } | undefined)?.entries
  const rowSizing = (r.gridRowsSizing as { entries?: any[] } | undefined)?.entries
  if (
    !Array.isArray(colEntries) || colEntries.length < 1 || colEntries.length > 64 ||
    !Array.isArray(rowEntries) || rowEntries.length < 1 || rowEntries.length > 64 ||
    !Array.isArray(colSizing) || colSizing.length !== colEntries.length ||
    !Array.isArray(rowSizing) || rowSizing.length !== rowEntries.length
  ) {
    return 'invalid'
  }
  const validBound = (bound: any) => {
    if (!bound || typeof bound !== 'object') return false
    if (bound.type === 'HUG') return true
    if (bound.type === 'FLEX') return typeof bound.value === 'number' && Number.isFinite(bound.value) && bound.value >= 0.01 && bound.value <= 1e5
    if (bound.type === 'FIXED') return typeof bound.value === 'number' && Number.isFinite(bound.value) && bound.value >= 0 && bound.value <= 1e5
    return false
  }
  const validTracks = (entries: any[]) =>
    entries.every(entry => validBound(entry?.trackSize?.minSizing) && validBound(entry?.trackSize?.maxSizing))
  if (!validTracks(colSizing) || !validTracks(rowSizing)) return 'invalid'

  const decodeAxis = (entries: any[], sizing: any[]): { tracks: GridTrack[]; ids: string[] } | null => {
    const ordered = entries
      .map((entry, idx) => ({ entry, idx, pos: typeof entry?.position === 'string' ? entry.position : '' }))
      .sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.idx - b.idx))
    const tracks: GridTrack[] = []
    const ids: string[] = []
    for (let i = 0; i < ordered.length; i++) {
      const gid = guidKeyOf(ordered[i].entry?.id)
      ids.push(gid ?? `__idx_${i}`)
      const szEntry = (gid ? sizing.find(s => guidKeyOf(s?.id) === gid) : undefined) ?? sizing[i]
      const minS = szEntry?.trackSize?.minSizing
      const maxS = szEntry?.trackSize?.maxSizing
      if (!minS || !maxS) return null
      const minT = String(minS.type), maxT = String(maxS.type)
      const minV = typeof minS.value === 'number' ? minS.value : 0
      const maxV = typeof maxS.value === 'number' ? maxS.value : 0
      const flexWeightValue = szEntry?.trackSize?.futureoxFlexWeight
      const flexWeight =
        typeof flexWeightValue === 'number' && Number.isFinite(flexWeightValue) && flexWeightValue >= 0.01 && flexWeightValue <= 1e5
          ? flexWeightValue
          : undefined
      let track: GridTrack
      if (minT === 'HUG' && maxT === 'HUG') track = { mode: 'hug' }
      else if (minT === 'FIXED' && maxT === 'FIXED' && flexWeight !== undefined) {
        track = { mode: 'flex', value: flexWeight, min: minV, max: maxV }
      } else if (minT === 'FIXED' && maxT === 'FIXED' && Math.abs(minV - maxV) <= 1e-4) track = { mode: 'fixed', value: maxV }
      else if (minT === 'FLEX' && maxT === 'FLEX' && Math.abs(minV - maxV) <= 1e-4) track = { mode: 'flex', value: maxV }
      else if (minT === 'FLEX' && maxT === 'FIXED') track = { mode: 'flex', value: minV, max: maxV }
      else if (minT === 'HUG' && maxT === 'FLEX') track = { mode: 'flex', value: maxV }
      else if (minT === 'FIXED' && maxT === 'FLEX') {
        track = minV === 0 ? { mode: 'flex', value: maxV } : { mode: 'flex', value: maxV, min: minV }
      } else if (minT === 'FIXED' && maxT === 'FIXED') track = { mode: 'hug', min: minV, max: maxV }
      else if (minT === 'FIXED' && maxT === 'HUG') track = { mode: 'hug', min: minV }
      else if (minT === 'HUG' && maxT === 'FIXED') track = { mode: 'hug', max: maxV }
      else return null
      if (!validGridTrack(track)) return null
      tracks.push(track)
    }
    return { tracks, ids }
  }
  const cols = decodeAxis(colEntries, colSizing)
  const rows = decodeAxis(rowEntries, rowSizing)
  if (!cols || !rows) return 'unsupported'

  const isUniformFlex = (tracks: GridTrack[]) =>
    tracks[0]?.mode === 'flex' && tracks[0].min === undefined && tracks[0].max === undefined &&
    tracks.every(t => t.mode === 'flex' && t.min === undefined && t.max === undefined &&
      Math.abs(t.value - (tracks[0] as { value: number }).value) <= 1e-6)
  const colsUniform = isUniformFlex(cols.tracks)
  const rowsUniformFlex = isUniformFlex(rows.tracks)
  const rowsUniformHug = rows.tracks.every(t => t.mode === 'hug' && t.min === undefined && t.max === undefined)
  const hasFlexRow = rows.tracks.some(isFlexGridTrack)

  return {
    columns: cols.tracks.length,
    fillRows: rowsUniformFlex,
    hasFlexRow,
    ...(colsUniform ? {} : { gridColumns: cols.tracks }),
    ...((rowsUniformFlex && rows.tracks.length <= 1) || rowsUniformHug ? {} : { gridRows: rows.tracks }),
    colIds: cols.ids,
    rowIds: rows.ids,
  }
}
