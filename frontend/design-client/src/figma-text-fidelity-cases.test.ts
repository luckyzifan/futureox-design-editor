import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'vitest'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import type { DesignDocument, DesignNode } from './model'

type ManifestEntry = {
  id: string
  strictComparable: boolean
  mappingNote: string
  document: DesignDocument & { rasterProfile?: string }
  options: {
    pageId: string
    width: number
    height: number
    view: { x: number; y: number; zoom: number }
    transparent: boolean
    grid: boolean
    rasterProfile?: string
  }
}

type ScriptNodeSpec = {
  id: string
  kind: 'text'
  x: number
  y: number
  w: number
  h: number
  size: number
  characters: string
  lineHeight?: number
  letterSpacing?: number
  runs?: { start: number; end: number; size: number; color?: string }[]
}

const fidelityDir = fileURLToPath(new URL('../public/fidelity', import.meta.url))
const textPackDir = join(fidelityDir, 'text-2026-10-09')
const notoFont = new Uint8Array(
  readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
)

const ALLOWED_DOC_KEYS = new Set([
  'schemaVersion',
  'rasterProfile',
  'id',
  'name',
  'pages',
  'nodes',
  'fonts',
  'animations',
  'designSystem',
  'prototype',
  'colorManagement',
  'reviews',
  'fdCompatibility',
])
const ALLOWED_NODE_KEYS = new Set([
  'id',
  'kind',
  'name',
  'transform',
  'width',
  'height',
  'children',
  'visible',
  'locked',
  'opacity',
  'blend',
  'fills',
  'strokes',
  'effects',
  'radii',
  'smoothing',
  'clip',
  'mask',
  'points',
  'innerRadius',
  'text',
  'fontSize',
  'textStyle',
  'textRuns',
])
const ALLOWED_TEXT_STYLE_KEYS = new Set([
  'verticalAlign',
  'textCase',
  'paragraphSpacing',
  'paragraphIndent',
  'fontId',
  'fallbacks',
  'weight',
  'lineHeight',
  'lineHeightPixels',
  'lineBoxBaseline',
  'lineHeightAuto',
  'letterSpacing',
  'wrap',
  'wrapStyle',
  'truncation',
  'align',
  'direction',
  'features',
  'variations',
  'writingMode',
  'list',
  'listLevel',
  'listSpacing',
])
const ALLOWED_TEXT_RUN_KEYS = new Set([
  'paragraph',
  'textCase',
  'color',
  'underline',
  'italic',
  'strikethrough',
  'link',
  'start',
  'end',
  'fontId',
  'fontSize',
  'weight',
  'letterSpacing',
  'lineHeight',
])

function loadManifest(): ManifestEntry[] {
  return JSON.parse(readFileSync(join(textPackDir, 'cases.json'), 'utf8')) as ManifestEntry[]
}

function loadFigmaScriptSpecs(): { id: string; nodes: ScriptNodeSpec[] }[] {
  const source = readFileSync(join(textPackDir, 'create-in-figma.js'), 'utf8')
  const match = source.match(/const cases = (\[[\s\S]*?\n\]);/)
  if (!match) throw new Error('Failed to locate cases array in create-in-figma.js')
  return runInNewContext(`(${match[1]})`) as { id: string; nodes: ScriptNodeSpec[] }[]
}

function collectSnakeCasePaths(value: unknown, path = ''): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => collectSnakeCasePaths(entry, `${path}[${index}]`))
  }
  const hits: string[] = []
  for (const [key, child] of Object.entries(value)) {
    const next = path ? `${path}.${key}` : key
    if (key.includes('_')) hits.push(next)
    hits.push(...collectSnakeCasePaths(child, next))
  }
  return hits
}

function measureTextLayout(node: DesignNode) {
  const engine = new VectorEngine()
  try {
    engine.load_font(notoFont)
    return JSON.parse(engine.text_layout(JSON.stringify(node))) as {
      width: number
      height: number
      lines: { start: number; end: number; width: number; y: number; height: number }[]
      glyphs: { size: number; cluster: number; x: number; y: number; advance: number }[]
    }
  } finally {
    engine.free()
  }
}

function renderCase(document: object, options: object): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_font(notoFont)
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify(options))
  } finally {
    engine.free()
  }
}

function inkBounds(
  rgba: Uint8Array,
  width: number,
  height: number,
  xRange: [number, number],
  yRange: [number, number],
  predicate: (r: number, g: number, b: number, a: number) => boolean,
) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let count = 0
  for (let y = yRange[0]; y < yRange[1]; y++) {
    for (let x = xRange[0]; x < xRange[1]; x++) {
      const i = (y * width + x) * 4
      if (predicate(rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3])) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
        count++
      }
    }
  }
  return count
    ? { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1, count }
    : null
}

const isInk = (r: number, g: number, b: number) => r < 250 || g < 250 || b < 250
const isRunRed = (r: number, g: number, b: number) => r > 160 && g < 90 && b < 80
const isDefaultDark = (r: number, g: number, b: number) => r < 70 && g < 70 && b < 85

test('#872: text-2026-10-09 manifest uses strict camelCase keys and mirrors create-in-figma.js typography', () => {
  const manifest = loadManifest()
  const scriptCases = loadFigmaScriptSpecs()
  expect(manifest.map((entry) => entry.id)).toEqual(scriptCases.map((entry) => entry.id))

  // Scan every JSON file in public/fidelity to ensure no snake_case keys remain anywhere.
  const walkJson = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) return walkJson(full)
      return entry.name.endsWith('.json') ? [full] : []
    })
  for (const file of walkJson(fidelityDir)) {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    expect(collectSnakeCasePaths(parsed), file).toEqual([])
  }

  for (const [index, entry] of manifest.entries()) {
    const expected = scriptCases[index]
    const { document, options } = entry
    expect(Object.keys(document).every((key) => ALLOWED_DOC_KEYS.has(key)), entry.id).toBe(true)
    expect(document.schemaVersion, entry.id).toBeGreaterThanOrEqual(4)
    expect(document.rasterProfile, entry.id).toBe('figma')
    expect(options.rasterProfile, entry.id).toBe('figma')
    expect(options.width).toBe(320)
    expect(options.height).toBe(240)

    const root = document.nodes.root
    expect(root).toMatchObject({ kind: 'frame', width: 320, height: 240, clip: true })
    expect(root.children).toEqual(expected.nodes.map((spec) => spec.id))

    for (const node of Object.values(document.nodes)) {
      expect(
        Object.keys(node).every((key) => ALLOWED_NODE_KEYS.has(key)),
        `${entry.id}:${node.id}`,
      ).toBe(true)
    }

    for (const spec of expected.nodes) {
      const node = document.nodes[spec.id] as DesignNode
      expect(node, `${entry.id}:${spec.id}`).toBeDefined()
      expect(node.kind).toBe('text')
      expect(node.transform).toEqual([1, 0, 0, 1, spec.x, spec.y])
      expect(node.width).toBe(spec.w)
      expect(node.height).toBe(spec.h)
      expect(node.fontSize).toBe(spec.size)
      expect(node.text).toBe(spec.characters)
      expect(node.fills[0]).toMatchObject({ kind: 'solid', color: '#222438', opacity: 1, visible: true })

      expect(node.textStyle, `${entry.id}:${spec.id} textStyle`).toBeDefined()
      expect(
        Object.keys(node.textStyle!).every((key) => ALLOWED_TEXT_STYLE_KEYS.has(key)),
        `${entry.id}:${spec.id} textStyle keys`,
      ).toBe(true)
      // create-in-figma.js sets n.textAutoResize = 'NONE' and n.resize(spec.w, spec.h).
      expect(node.textStyle!.wrap, `${entry.id}:${spec.id} fixed-box wrap`).toBe(true)

      if (spec.lineHeight !== undefined) {
        expect(node.textStyle!.lineHeight).toBeCloseTo(spec.lineHeight / 100, 9)
        expect(node.textStyle!.lineBoxBaseline).toBe('figma-pixel-leading')
        expect(node.textStyle!.lineHeightAuto ?? false).toBe(false)
      } else {
        expect(node.textStyle!.lineHeightAuto).toBe(true)
        expect(node.textStyle!.lineBoxBaseline).toBe('figma-font-metrics')
      }

      expect(node.textStyle!.letterSpacing ?? 0).toBeCloseTo(spec.letterSpacing ?? 0, 9)

      if (spec.runs) {
        expect(node.textRuns).toHaveLength(spec.runs.length)
        for (const [runIndex, runSpec] of spec.runs.entries()) {
          const run = node.textRuns![runIndex]
          expect(Object.keys(run).every((key) => ALLOWED_TEXT_RUN_KEYS.has(key))).toBe(true)
          expect(run.start).toBe(runSpec.start)
          expect(run.end).toBe(runSpec.end)
          expect(run.fontSize).toBe(runSpec.size)
          expect(run.color).toBe(runSpec.color)
        }
      } else {
        expect(node.textRuns).toBeUndefined()
      }
    }
  }
})

test('#872: WASM kernel applies 140% lineHeight, Auto lineHeight, tracking, fixed-box wrap, and styled runs in text-2026-10-09', () => {
  const byId = new Map(loadManifest().map((entry) => [entry.id, entry]))

  // 1. Every entry's stored options must already render in the Figma raster profile.
  for (const entry of byId.values()) {
    const direct = renderCase(entry.document, entry.options)
    const explicitFigma = renderCase(entry.document, { ...entry.options, rasterProfile: 'figma' })
    expect(Buffer.compare(direct, explicitFigma), entry.id).toBe(0)
  }

  // 2. Fixed-box wrap (textAutoResize = 'NONE') wraps long content at spec.w instead of overflowing.
  {
    const latin = structuredClone(byId.get('text-latin-basic')!)
    latin.document.nodes.t.text = 'Handgloves wrapping check across fixed box width'
    latin.document.nodes.t.height = 160
    const wrapped = renderCase(latin.document, latin.options)
    const box = inkBounds(wrapped, 320, 240, [0, 320], [0, 240], isInk)!
    expect(box.maxX).toBeLessThan(24 + 270)
    expect(box.height).toBeGreaterThan(60)
  }

  // 3. Explicit 140% lineHeight (text-multiline) uses 18 * 1.4 = 25.2px line boxes instead of 1.35x (24.3px).
  {
    const multi = byId.get('text-multiline')!
    const actualLayout = measureTextLayout(multi.document.nodes.m1)
    expect(actualLayout.lines).toHaveLength(3)
    for (const line of actualLayout.lines) expect(line.height).toBeCloseTo(18 * 1.4, 6)
    expect(actualLayout.height).toBeCloseTo(18 * 1.4 * 3, 6)

    const actual = renderCase(multi.document, multi.options)
    const fallbackDoc = structuredClone(multi.document)
    delete fallbackDoc.nodes.m1.textStyle
    const fallbackLayout = measureTextLayout(fallbackDoc.nodes.m1)
    expect(fallbackLayout.height).toBeCloseTo(18 * 1.35 * 3, 6)
    const fallback = renderCase(fallbackDoc, multi.options)
    expect(Buffer.compare(actual, fallback)).not.toBe(0)
    const actualBox = inkBounds(actual, 320, 240, [0, 320], [0, 240], isInk)!
    const fallbackBox = inkBounds(fallback, 320, 240, [0, 320], [0, 240], isInk)!
    expect(actualBox.maxY).toBeGreaterThan(fallbackBox.maxY)
  }

  // 4. Figma Auto lineHeight (text-latin-basic, 28px) uses font metrics (41px) instead of 1.35x (37.8px).
  {
    const autoCase = byId.get('text-latin-basic')!
    const actualLayout = measureTextLayout(autoCase.document.nodes.t)
    expect(actualLayout.lines[0].height).toBe(41)

    const actual = renderCase(autoCase.document, autoCase.options)
    const fallbackDoc = structuredClone(autoCase.document)
    delete fallbackDoc.nodes.t.textStyle
    const fallbackLayout = measureTextLayout(fallbackDoc.nodes.t)
    expect(fallbackLayout.lines[0].height).toBeCloseTo(28 * 1.35, 6)
    expect(actualLayout.lines[0].height).toBeGreaterThan(fallbackLayout.lines[0].height + 2)
    expect(actualLayout.glyphs[0].y).not.toBeCloseTo(fallbackLayout.glyphs[0].y, 2)
    const fallback = renderCase(fallbackDoc, autoCase.options)
    expect(Buffer.compare(actual, fallback)).not.toBe(0)
  }

  // 5. Letter spacing (+2.5 and -0.75) widens l1 and tightens l2 relative to zero tracking.
  {
    const tracked = byId.get('text-letter-spacing')!
    const l1Layout = measureTextLayout(tracked.document.nodes.l1)
    const l2Layout = measureTextLayout(tracked.document.nodes.l2)
    const zeroDoc = structuredClone(tracked.document)
    zeroDoc.nodes.l1.textStyle = { ...zeroDoc.nodes.l1.textStyle!, letterSpacing: 0 }
    zeroDoc.nodes.l2.textStyle = { ...zeroDoc.nodes.l2.textStyle!, letterSpacing: 0 }
    const l1ZeroLayout = measureTextLayout(zeroDoc.nodes.l1)
    const l2ZeroLayout = measureTextLayout(zeroDoc.nodes.l2)
    expect(l1Layout.width - l1ZeroLayout.width).toBeCloseTo(2.5 * (l1Layout.glyphs.length - 1), 6)
    expect(l2Layout.width - l2ZeroLayout.width).toBeCloseTo(-0.75 * (l2Layout.glyphs.length - 1), 6)

    const actual = renderCase(tracked.document, tracked.options)
    const zero = renderCase(zeroDoc, tracked.options)

    const l1Tracked = inkBounds(actual, 320, 240, [0, 320], [0, 100], isInk)!
    const l1Zero = inkBounds(zero, 320, 240, [0, 320], [0, 100], isInk)!
    expect(l1Tracked.width).toBeGreaterThan(l1Zero.width + 25)

    const l2Tracked = inkBounds(actual, 320, 240, [0, 320], [100, 220], isInk)!
    const l2Zero = inkBounds(zero, 320, 240, [0, 320], [100, 220], isInk)!
    expect(l2Tracked.width).toBeLessThan(l2Zero.width - 4)
  }

  // 6. Styled runs ('BigRed small rest'): 30px #c0392b red prefix + 18px #222438 suffix.
  {
    const runsCase = byId.get('text-styled-runs')!
    const runsLayout = measureTextLayout(runsCase.document.nodes.r1)
    expect(runsLayout.lines[0].height).toBe(43)
    expect(runsLayout.glyphs.slice(0, 6).every((glyph) => glyph.size === 30)).toBe(true)
    expect(runsLayout.glyphs.slice(6).every((glyph) => glyph.size === 18)).toBe(true)

    const rgba = renderCase(runsCase.document, runsCase.options)
    const leftRed = inkBounds(rgba, 320, 240, [0, 120], [0, 240], isRunRed)
    const rightRed = inkBounds(rgba, 320, 240, [120, 320], [0, 240], isRunRed)
    const rightDark = inkBounds(rgba, 320, 240, [120, 320], [0, 240], isDefaultDark)

    expect(leftRed).not.toBeNull()
    expect(leftRed!.count).toBeGreaterThan(400)
    expect(rightRed).toBeNull()
    expect(rightDark).not.toBeNull()
    expect(rightDark!.count).toBeGreaterThan(100)
    expect(leftRed!.height).toBeGreaterThan(rightDark!.height + 10)
    expect(leftRed!.minY).toBeLessThan(rightDark!.minY)
  }
})
