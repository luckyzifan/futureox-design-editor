import { validColor } from './color'
import { defaultSizing, type DesignNode, type Network } from './model'
import { utf8ByteLength } from './shared/encoding'

const VALID_FONT_DIGEST_RE = /^[0-9a-f]{40}$/i
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/

export type RetainedFontSource = {
  style?: string
  digest?: string
  runs?: Record<string, string>
  runDigests?: Record<string, string>
}

export type ImportedFontSource = {
  style?: string
  runs: Record<string, string>
  digest?: string
  runDigests?: Record<string, string>
}

function validFontSourceName(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 &&
    !CONTROL_CHAR_RE.test(value) && utf8ByteLength(value) <= maxBytes
}

/** Merge retained Futureox font-digest sidecar fields onto imported FIG font
 * identities while strictly enforcing every kernel `design_system::validate`
 * invariant (never emit `digest` without `style`, never emit `runDigests` for
 * absent `runs`, and keep string lengths/counts bounded). */
export function mergeRetainedFontSource(
  importedFonts: ImportedFontSource,
  retained: RetainedFontSource | undefined,
  runCount: number,
): void {
  if (retained) {
    if (retained.style && validFontSourceName(retained.style, 512)) {
      importedFonts.style = retained.style
    }
    if (retained.digest && importedFonts.style && VALID_FONT_DIGEST_RE.test(retained.digest)) {
      importedFonts.digest = retained.digest
    }
    if (retained.runs) {
      for (const [index, name] of Object.entries(retained.runs)) {
        const numeric = Number(index)
        if (/^\d+$/.test(index) && numeric < runCount &&
            !Object.hasOwn(importedFonts.runs, index) && validFontSourceName(name, 512)) {
          importedFonts.runs[index] = name
        }
      }
    }
    if (retained.runDigests) {
      const merged: Record<string, string> = { ...(importedFonts.runDigests ?? {}) }
      for (const [index, digest] of Object.entries(retained.runDigests)) {
        if (Object.hasOwn(importedFonts.runs, index) && VALID_FONT_DIGEST_RE.test(digest)) {
          merged[index] = digest
        }
      }
      if (Object.keys(merged).length) importedFonts.runDigests = merged
    }
  }
  if (!validFontSourceName(importedFonts.style, 512)) {
    delete importedFonts.style
    delete importedFonts.digest
  } else if (importedFonts.digest !== undefined && !VALID_FONT_DIGEST_RE.test(importedFonts.digest)) {
    delete importedFonts.digest
  }
  const cleanRuns: Record<string, string> = {}
  let kept = 0
  for (const [index, name] of Object.entries(importedFonts.runs)) {
    if (kept >= 4096) break
    if (/^\d+$/.test(index) && validFontSourceName(name, 512)) {
      cleanRuns[index] = name
      kept++
    }
  }
  importedFonts.runs = cleanRuns
  if (importedFonts.runDigests) {
    const cleanDigests: Record<string, string> = {}
    for (const [index, digest] of Object.entries(importedFonts.runDigests)) {
      if (Object.hasOwn(cleanRuns, index) && VALID_FONT_DIGEST_RE.test(digest)) {
        cleanDigests[index] = digest
      }
    }
    if (Object.keys(cleanDigests).length) importedFonts.runDigests = cleanDigests
    else delete importedFonts.runDigests
  }
}

const guid = (g: any) => (typeof g === 'string' ? g : g ? `${g.sessionID}:${g.localID}` : '')
const SIZE_MODES = new Set(['fixed', 'hug', 'fill', 'relative'])
const GLASS_MATERIALS = new Set(['clear', 'tinted', 'custom'])
const finiteRatio = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100

type RetainedExtrusion = { depth: number; color?: string; lighting?: number }
type RetainedSizing = { width?: string; widthRatio?: number; height?: string; heightRatio?: number }
type RetainedGlassEffect = { material?: 'clear' | 'tinted' | 'custom'; tintColor?: string }
type RetainedNodeProperties = {
  pathOffset?: number
  extrusion?: RetainedExtrusion
  reverseFlow?: boolean
  stackingOrder?: 'first-on-top' | 'last-on-top' | null
  sizing?: RetainedSizing
  baselineOffsets?: Array<number | null>
  glassEffects?: Record<number, RetainedGlassEffect>
}

export function setupFigRetention(futureoxMeta: Record<string, any> | undefined, futureoxArchive: boolean) {
  // Retain source line boxes: the FIG wire cannot preserve Sketch first baselines.
  const retainedLineBoxes = (() => {
    const out = new Map<string, 'nearest-point' | 'sketch-font-leading' | 'sketch-fixed-advance' | 'futureox-default'>()
    if (!futureoxArchive) return out
    const raw = futureoxMeta?.futureox_text_line_box_baselines
    if (!raw || typeof raw !== 'object') return out
    for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 512)) {
      if (typeof key !== 'string' || key.length > 40 || !key.includes(':')) continue
      if (value === 'nearest-point' || value === 'sketch-font-leading' || value === 'sketch-fixed-advance' || value === 'futureox-default') {
        out.set(key, value)
      }
    }
    return out
  })()
  const retainedTextWeights = new Map<string, Array<number | null>>()
  const retainedParagraphFixed = new Map<string, Map<number, { min: number; max: number; runLineHeight?: number }>>()
  const retainedEffectFlags = new Map<string, Map<number, string>>()
  const retainedNetworkHandles = new Map<string, Map<number, number>>()
  const retainedFontSources = new Map<string, RetainedFontSource>()
  const retainedNodeProperties = new Map<string, RetainedNodeProperties>()
  if (futureoxArchive) {
    const weights = futureoxMeta?.futureox_text_weights
    if (weights && typeof weights === 'object') {
      for (const [key, value] of Object.entries(weights as Record<string, unknown>).slice(0, 512)) {
        if (key.length > 40 || !key.includes(':') || !Array.isArray(value) || !value.length || value.length > 65) continue
        const layer = value[0]
        if (typeof layer !== 'number' || !Number.isFinite(layer) || layer < 1 || layer > 1000) continue
        const parsed: Array<number | null> = [layer]
        let valid = true
        for (const item of value.slice(1)) {
          if (item === null) parsed.push(null)
          else if (typeof item === 'number' && Number.isFinite(item) && item >= 1 && item <= 1000) parsed.push(item)
          else { valid = false; break }
        }
        if (valid) retainedTextWeights.set(key, parsed)
      }
    }
    const paragraphs = futureoxMeta?.futureox_text_paragraph_fixed
    if (paragraphs && typeof paragraphs === 'object') {
      let count = 0
      for (const [key, value] of Object.entries(paragraphs as Record<string, unknown>)) {
        if (count >= 1024) break
        if (key.length > 48 || (key.match(/:/g)?.length ?? 0) < 2 || !Array.isArray(value) || (value.length !== 2 && value.length !== 3)) continue
        const split = key.lastIndexOf(':')
        const runIndex = Number(key.slice(split + 1))
        if (!Number.isInteger(runIndex) || runIndex < 0) continue
        const minimum = value[0], maximum = value[1], height = value[2]
        if (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0 || minimum > 10000) continue
        if (typeof maximum !== 'number' || !Number.isFinite(maximum) || maximum < 0 || maximum > 10000) continue
        if (maximum > 0 && minimum > maximum) continue
        if (value.length === 3 && (typeof height !== 'number' || !Number.isFinite(height) || height < 0.1 || height > 10)) continue
        const nodeKey = key.slice(0, split)
        let byRun = retainedParagraphFixed.get(nodeKey)
        if (!byRun) retainedParagraphFixed.set(nodeKey, byRun = new Map())
        byRun.set(runIndex, {
          min: minimum,
          max: maximum,
          ...(value.length === 3 ? { runLineHeight: height as number } : {}),
        })
        count++
      }
    }
    const effects = futureoxMeta?.futureox_effect_flags
    if (effects && typeof effects === 'object') {
      for (const [key, value] of Object.entries(effects as Record<string, unknown>).slice(0, 1024)) {
        if (key.length > 48 || (key.match(/:/g)?.length ?? 0) < 2 || typeof value !== 'string' ||
            value.length > 8 || !/^[bkotfn]+$/.test(value)) continue
        const split = key.lastIndexOf(':')
        const index = Number(key.slice(split + 1))
        if (!Number.isInteger(index) || index < 0) continue
        const nodeKey = key.slice(0, split)
        let byIndex = retainedEffectFlags.get(nodeKey)
        if (!byIndex) retainedEffectFlags.set(nodeKey, byIndex = new Map())
        byIndex.set(index, value)
      }
    }
    const handles = futureoxMeta?.futureox_network_handles
    if (handles && typeof handles === 'object') {
      let total = 0
      for (const [key, value] of Object.entries(handles as Record<string, unknown>).slice(0, 512)) {
        if (key.length > 40 || !key.includes(':') || !value || typeof value !== 'object') continue
        let byEdge = retainedNetworkHandles.get(key)
        for (const [edgeKey, bits] of Object.entries(value as Record<string, unknown>)) {
          if (total >= 2048) break
          if (!/^\d+$/.test(edgeKey) || typeof bits !== 'number' || !Number.isInteger(bits) || bits < 1 || bits > 3) continue
          if (!byEdge) retainedNetworkHandles.set(key, byEdge = new Map())
          byEdge.set(Number(edgeKey), bits)
          total++
        }
      }
    }
    const sources = futureoxMeta?.futureox_font_sources
    if (sources && typeof sources === 'object') {
      const validDigest = (value: unknown): value is string =>
        typeof value === 'string' && VALID_FONT_DIGEST_RE.test(value)
      for (const [key, value] of Object.entries(sources as Record<string, unknown>).slice(0, 512)) {
        if (key.length > 40 || !key.includes(':') || !value || typeof value !== 'object' || Array.isArray(value)) continue
        const raw = value as Record<string, unknown>
        const entry: RetainedFontSource = {}
        if (validFontSourceName(raw.style, 200)) entry.style = raw.style
        if (entry.style && validDigest(raw.digest)) entry.digest = raw.digest
        if (raw.runs && typeof raw.runs === 'object' && !Array.isArray(raw.runs)) {
          const runs: Record<string, string> = {}
          for (const [index, name] of Object.entries(raw.runs as Record<string, unknown>)) {
            if (/^\d+$/.test(index) && validFontSourceName(name, 200)) runs[index] = name
          }
          if (Object.keys(runs).length) entry.runs = runs
        }
        if (raw.runDigests && typeof raw.runDigests === 'object' && !Array.isArray(raw.runDigests)) {
          const runDigests: Record<string, string> = {}
          for (const [index, digest] of Object.entries(raw.runDigests as Record<string, unknown>)) {
            if (/^\d+$/.test(index) && validDigest(digest) &&
                (!entry.runs || Object.hasOwn(entry.runs, index))) {
              runDigests[index] = digest
            }
          }
          if (Object.keys(runDigests).length) entry.runDigests = runDigests
        }
        if (entry.digest || entry.runDigests) retainedFontSources.set(key, entry)
      }
    }
    const nodeProperties = futureoxMeta?.futureox_node_properties
    if (nodeProperties && typeof nodeProperties === 'object' && !Array.isArray(nodeProperties)) {
      for (const [key, value] of Object.entries(nodeProperties as Record<string, unknown>).slice(0, 4096)) {
        if (!/^\d+:\d+$/.test(key) || key.length > 40 || !value || typeof value !== 'object' || Array.isArray(value)) continue
        const raw = value as Record<string, unknown>, parsed: RetainedNodeProperties = {}
        if (typeof raw.pathOffset === 'number' && Number.isFinite(raw.pathOffset) && Math.abs(raw.pathOffset) <= 10000)
          parsed.pathOffset = raw.pathOffset
        if (raw.extrusion && typeof raw.extrusion === 'object' && !Array.isArray(raw.extrusion)) {
          const ext = raw.extrusion as Record<string, unknown>
          const depth = ext.depth
          const lighting = ext.lighting
          const color = ext.color
          if (typeof depth === 'number' && Number.isFinite(depth) && depth >= 0 && depth <= 2000 &&
              (lighting === undefined || (typeof lighting === 'number' && Number.isFinite(lighting) && lighting >= 0 && lighting <= 1)) &&
              (color === undefined || (typeof color === 'string' && color.length <= 256 && !/[\u0000-\u001f\u007f]/.test(color))) &&
              Object.keys(ext).every(k => k === 'depth' || k === 'color' || k === 'lighting')) {
            parsed.extrusion = { depth, ...(color !== undefined ? { color: color as string } : {}), ...(lighting !== undefined ? { lighting: lighting as number } : {}) }
          }
        }
        if (typeof raw.reverseFlow === 'boolean') parsed.reverseFlow = raw.reverseFlow
        if (Object.prototype.hasOwnProperty.call(raw, 'stackingOrder')) {
          const order = raw.stackingOrder
          if (order === null) parsed.stackingOrder = null
          else if (order === 'first-on-top' || order === 'last-on-top') parsed.stackingOrder = order
        }
        if (raw.sizing && typeof raw.sizing === 'object' && !Array.isArray(raw.sizing)) {
          const sz = raw.sizing as Record<string, unknown>, out: RetainedSizing = {}
          const width = sz.width, widthRatio = sz.widthRatio
          if (typeof width === 'string' && SIZE_MODES.has(width) &&
              (width !== 'relative' || finiteRatio(widthRatio)) &&
              (widthRatio === undefined || finiteRatio(widthRatio))) {
            out.width = width
            if (finiteRatio(widthRatio)) out.widthRatio = widthRatio
          }
          const height = sz.height, heightRatio = sz.heightRatio
          if (typeof height === 'string' && SIZE_MODES.has(height) &&
              (height !== 'relative' || finiteRatio(heightRatio)) &&
              (heightRatio === undefined || finiteRatio(heightRatio))) {
            out.height = height
            if (finiteRatio(heightRatio)) out.heightRatio = heightRatio
          }
          if (Object.keys(out).length) parsed.sizing = out
        }
        if (Array.isArray(raw.baselineOffsets) && raw.baselineOffsets.length > 0 && raw.baselineOffsets.length <= 4096) {
          let valid = true, any = false
          const offsets: Array<number | null> = []
          for (const item of raw.baselineOffsets) {
            if (item === null) offsets.push(null)
            else if (typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= 4096) {
              offsets.push(item); any = true
            } else { valid = false; break }
          }
          if (valid && any) parsed.baselineOffsets = offsets
        }
        if (raw.glassEffects && typeof raw.glassEffects === 'object' && !Array.isArray(raw.glassEffects)) {
          const glassMap: Record<number, RetainedGlassEffect> = {}
          for (const [idxKey, entry] of Object.entries(raw.glassEffects as Record<string, unknown>).slice(0, 64)) {
            if (!/^\d+$/.test(idxKey) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
            const rec = entry as Record<string, unknown>
            const item: RetainedGlassEffect = {}
            if (typeof rec.material === 'string' && GLASS_MATERIALS.has(rec.material)) {
              item.material = rec.material as RetainedGlassEffect['material']
            }
            if (typeof rec.tintColor === 'string' && validColor(rec.tintColor, true)) {
              item.tintColor = rec.tintColor
            }
            if (item.material !== undefined || item.tintColor !== undefined) {
              glassMap[Number(idxKey)] = item
            }
          }
          if (Object.keys(glassMap).length) parsed.glassEffects = glassMap
        }
        if (Object.keys(parsed).length) retainedNodeProperties.set(key, parsed)
      }
    }
  }
  const applyFigRetention = (n: DesignNode, r: any) => {
    if (!futureoxArchive) return
    const key = guid(r.guid)
    const weights = retainedTextWeights.get(key)
    if (weights && n.textStyle) {
      if (typeof weights[0] === 'number') n.textStyle.weight = weights[0]
      if (n.textRuns) {
        for (let i = 0; i < n.textRuns.length && i + 1 < weights.length; i++) {
          const weight = weights[i + 1]
          if (weight === null) delete n.textRuns[i].weight
          else if (typeof weight === 'number') n.textRuns[i].weight = weight
        }
      }
    }
    const paragraphs = retainedParagraphFixed.get(key)
    if (paragraphs && n.textRuns) {
      for (const [runIndex, paragraph] of paragraphs) {
        const run = n.textRuns[runIndex]
        if (!run) continue
        const base = run.paragraph ?? {
          align: n.textStyle?.align ?? 'start',
          minimumLineHeight: 0,
          maximumLineHeight: 0,
          spacing: n.textStyle?.paragraphSpacing ?? 0,
          indent: n.textStyle?.paragraphIndent ?? 0,
        }
        run.paragraph = {
          ...base,
          align: base.align ?? n.textStyle?.align ?? 'start',
          minimumLineHeight: paragraph.min,
          maximumLineHeight: paragraph.max,
          spacing: base.spacing ?? n.textStyle?.paragraphSpacing ?? 0,
          indent: base.indent ?? n.textStyle?.paragraphIndent ?? 0,
        }
        if (paragraph.runLineHeight === undefined) delete run.lineHeight
        else run.lineHeight = paragraph.runLineHeight
      }
    }
    const effectFlags = retainedEffectFlags.get(key)
    if (effectFlags && n.effects) {
      for (const [index, flags] of effectFlags) {
        const item = n.effects[index]
        if (!item) continue
        if (flags.includes('b')) item.sketchBackdrop = true
        else delete item.sketchBackdrop
        if (flags.includes('k')) item.shadowKnockout = true
        else delete item.shadowKnockout
        if (flags.includes('o')) item.sketchShadowOffset = true
        else delete item.sketchShadowOffset
        if (flags.includes('t')) item.showShadowBehindNode = true
        else if (flags.includes('f')) item.showShadowBehindNode = false
        else if (flags.includes('n')) delete item.showShadowBehindNode
      }
    }
    const handles = retainedNetworkHandles.get(key)
    if (handles) {
      const networks: Network[] = []
      if (n.network) networks.push(n.network)
      const corner = (n as any).vectorGeometry?.cornerSource?.network as Network | undefined
      if (corner) networks.push(corner)
      for (const network of networks) {
        const points = new Map(network.vertices.map(vertex => [vertex.id, vertex]))
        for (const [index, bits] of handles) {
          const edge = network.edges[index]
          if (!edge) continue
          if (bits & 1) {
            if (!edge.c1) {
              const point = points.get(edge.from)
              if (point) edge.c1 = { x: point.x, y: point.y }
            }
          } else delete edge.c1
          if (bits & 2) {
            if (!edge.c2) {
              const point = points.get(edge.to)
              if (point) edge.c2 = { x: point.x, y: point.y }
            }
          } else delete edge.c2
        }
      }
    }
    const fields = retainedNodeProperties.get(key)
    if (fields) {
      if (fields.pathOffset !== undefined && fields.pathOffset !== 0 &&
          !['text', 'frame', 'group', 'section', 'slice'].includes(n.kind)) n.pathOffset = fields.pathOffset
      const spatial = n.spatial
      if (fields.extrusion && spatial?.pose) {
        n.spatial = { ...spatial, pose: { ...spatial.pose, extrusion: { ...fields.extrusion } } }
      }
      if (n.layout) {
        if (fields.reverseFlow !== undefined) n.layout.reverseFlow = fields.reverseFlow
        if (fields.stackingOrder !== undefined) {
          if (fields.stackingOrder === null) delete n.layout.stackingOrder
          else n.layout.stackingOrder = fields.stackingOrder
        }
      }
      if (fields.sizing) {
        const sizing = n.sizing ?? (n.sizing = defaultSizing())
        if (fields.sizing.width !== undefined) {
          sizing.width = fields.sizing.width as typeof sizing.width
          if (fields.sizing.widthRatio !== undefined) sizing.widthRatio = fields.sizing.widthRatio
        }
        if (fields.sizing.height !== undefined) {
          sizing.height = fields.sizing.height as typeof sizing.height
          if (fields.sizing.heightRatio !== undefined) sizing.heightRatio = fields.sizing.heightRatio
        }
      }
      if (fields.baselineOffsets && n.kind === 'text' && n.textRuns) {
        for (let i = 0; i < fields.baselineOffsets.length && i < n.textRuns.length; i++) {
          const offset = fields.baselineOffsets[i]
          if (offset === null) delete n.textRuns[i].baselineOffset
          else n.textRuns[i].baselineOffset = offset
        }
      }
      if (fields.glassEffects && n.effects) {
        for (const [idxStr, entry] of Object.entries(fields.glassEffects)) {
          const fx = n.effects[Number(idxStr)]
          if (!fx || fx.kind !== 'glass' || !fx.glass) continue
          if (entry.material !== undefined) fx.glass.material = entry.material
          if (entry.tintColor !== undefined) fx.glass.tintColor = entry.tintColor
        }
      }
    }
  }
  return { retainedLineBoxes, retainedFontSources, applyFigRetention }
}
