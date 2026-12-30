// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { Editor } from './engine'
import {
  buildUnifiedFontFamilies,
  familyPreviewCssStack,
  normalizeFamilyKey,
  previewCssFamilyForId,
  resolveActiveFamilyAndStyle,
  type LocalFontItem,
  type UnifiedFontFamily,
} from './font-family-groups'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { importSvg } from './import-svg'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { registerPendingEdit } from './pending-edits'
import { safeRegex } from './safe-regex'
import {
  previewLibraryResources,
  replaceLibraryInstances,
} from './sketch-library-replacement'
import { registerSketchLibrary, resetSketchLibraryRegistry } from './sketch-library-registry'
import {
  applySketchLibraryUpdatePackage,
  availableSketchLibraryUpdates,
  sketchLibraryChanges,
} from './sketch-library-updates'
import {
  hasValidEmbeddedRasterHeader,
  parseSvgFontWeight,
  parseSvgLetterSpacing,
  parseSvgPathSubpaths,
  svgPathMarkerPlacements,
  svgShadowOffsetForCtm,
} from './svg-import-helpers'

const editors: Editor[] = []
function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

const VALID_PNG_1X1_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
const VALID_GIF_1X1_B64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const VALID_WEBP_VP8L_B64 = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
const VALID_JPEG_HEADER_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='

function bytesToB64(bytes: readonly number[]): string {
  return Buffer.from(bytes).toString('base64')
}

function renderRgba(doc: DesignDocument, width = 120, height = 160): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(
      JSON.stringify({
        pageId: doc.pages[0].id,
        width,
        height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        rasterProfile: 'figma',
      }),
    )
  } finally {
    engine.free()
  }
}

function px(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const i = (y * width + x) * 4
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm')),
    font: readFileSync(resolve(process.cwd(), 'public/fonts/NotoSansSC.ttf')),
  })
})

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  resetSketchLibraryRegistry()
})

describe('Issue #8206 (R84-G3): safeRegex, svg-import-helpers, sketch libraries, and font-family-groups', () => {
  describe('1. safe-regex.ts', () => {
    it('rejects empty and negated-empty character class ReDoS bypasses using ECMAScript closing rules', () => {
      const started = performance.now()
      expect(safeRegex('[^](a+)+]')).toBe(false)
      expect(safeRegex('[](a+)+]')).toBe(false)
      expect(safeRegex('[^]+[^]+')).toBe(false)
      expect(safeRegex('[^]+a+')).toBe(false)
      expect(safeRegex('[^](?:a|aa)+]')).toBe(false)
      expect(performance.now() - started).toBeLessThan(100)

      // Valid ECMAScript character classes remain accepted.
      expect(safeRegex('[]')).toBe(true)
      expect(safeRegex('[^]')).toBe(true)
      expect(safeRegex('[\\]]+')).toBe(true)
      expect(safeRegex('[^a]+a+')).toBe(true)
      expect(safeRegex('^([a-z]+)(\\d+)$')).toBe(true)
    })

    it('rejects lookahead overlap polynomial ReDoS bypasses while keeping disjoint/bounded lookaheads', () => {
      const bypasses = [
        'a+(?=a+b)c',
        '.*(?=.*a)b',
        'a+(?!a+b)c',
        'a+(?=aa+b)c',
        'a+(?:(?=a+b))c',
        'a+(?=(?:x|a+b))c',
        'a+(?=(?=a+b)c)',
        '\\w+(?=\\d+x)',
      ]
      for (const pattern of bypasses) {
        expect(safeRegex(pattern), pattern).toBe(false)
      }
      expect(safeRegex('a+(?=A+b)c', { ignoreCase: true })).toBe(false)

      // Safe lookaheads without overlapping repeating quantifiers remain accepted.
      expect(safeRegex('a+(?=b)c')).toBe(true)
      expect(safeRegex('a+(?=b+c)')).toBe(true)
      expect(safeRegex('^(?=.*[a-z]).+$')).toBe(true)
    })

    it('rejects unbounded or oversized finite quantifiers across literals, escapes, classes, and groups', () => {
      const oversized = [
        'a{100000000000000000000}',
        'a{1001}',
        'a{0,10000}',
        'a{10000,}',
        `a{0,${'9'.repeat(310)}}`,
        '\\d{100000}',
        '[a-z]{100000}',
        '(?:ab){5000}',
      ]
      for (const pattern of oversized) {
        expect(safeRegex(pattern), pattern).toBe(false)
      }

      expect(safeRegex('\\d{4}')).toBe(true)
      expect(safeRegex('[0-9a-f]{64}')).toBe(true)
      expect(safeRegex('a{1,100}')).toBe(true)
      expect(safeRegex('a{2,}')).toBe(true)
    })
  })

  describe('2. svg-import-helpers.ts', () => {
    it('svgShadowOffsetForCtm rejects NaN/non-finite inputs and matches Rust Transform::shadow_offset across flips', () => {
      expect(svgShadowOffsetForCtm([1, 0, 0, 1, 0, 0], Number.NaN, 10)).toEqual({ x: 0, y: 10 })
      expect(svgShadowOffsetForCtm([2, 0, 0, 8, 0, 0], Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ x: 0, y: 0 })
      expect(svgShadowOffsetForCtm([Number.POSITIVE_INFINITY, 0, 0, 1, 0, 0], 10, 10)).toEqual({ x: 0, y: 0 })
      expect(svgShadowOffsetForCtm([0, 0, 0, 0, 0, 0], 10, 10)).toEqual({ x: 0, y: 0 })

      // Verify end-to-end rendered shadow pixels under non-uniform scale(2, 8) and flipped scale(-2, 8):
      // Local rect [10..20] x [5..10] with feDropShadow dx=5 dy=5:
      // - scale(2, 8): rect at [20..40] x [40..80], shadow shifted by (+10, +40) -> [30..50] x [80..120]
      // - translate(100,0) scale(-2, 8): rect at [60..80] x [40..80], shadow shifted by (-10, +40) -> [50..70] x [80..120]
      const svgPos = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="160" viewBox="0 0 120 160">
        <defs><filter id="ds"><feDropShadow dx="5" dy="5" stdDeviation="0" flood-color="#ff0000" flood-opacity="1"/></filter></defs>
        <rect x="10" y="5" width="10" height="5" fill="#00ff00" transform="scale(2 8)" filter="url(#ds)"/>
      </svg>`
      const svgFlip = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="160" viewBox="0 0 120 160">
        <defs><filter id="ds"><feDropShadow dx="5" dy="5" stdDeviation="0" flood-color="#ff0000" flood-opacity="1"/></filter></defs>
        <rect x="10" y="5" width="10" height="5" fill="#00ff00" transform="translate(100 0) scale(-2 8)" filter="url(#ds)"/>
      </svg>`
      const rgbaPos = renderRgba(importSvg(svgPos).document, 120, 160)
      const rgbaFlip = renderRgba(importSvg(svgFlip).document, 120, 160)
      // Positive scale shadow at (45, 100), empty at (25, 100)
      expect(px(rgbaPos, 120, 45, 100)).toEqual([255, 0, 0, 255])
      expect(px(rgbaPos, 120, 25, 100)).toEqual([0, 0, 0, 0])
      // Flipped scale shadow at (55, 100), empty at (75, 100)
      expect(px(rgbaFlip, 120, 55, 100)).toEqual([255, 0, 0, 255])
      expect(px(rgbaFlip, 120, 75, 100)).toEqual([0, 0, 0, 0])
    })

    it('svgPathMarkerPlacements skips leading and trailing zero-length segments per SVG spec', () => {
      const leadingZero = parseSvgPathSubpaths('M 0 0 L 0 0 L 0 100')
      const placements = svgPathMarkerPlacements(leadingZero)
      expect(placements[0].slot).toBe('start')
      expect(placements[0].angleRad).toBeCloseTo(Math.PI / 2, 6)
      expect(placements[placements.length - 1].slot).toBe('end')
      expect(placements[placements.length - 1].angleRad).toBeCloseTo(Math.PI / 2, 6)

      const trailingZero = parseSvgPathSubpaths('M 0 0 L 0 100 L 0 100')
      const trailingPlacements = svgPathMarkerPlacements(trailingZero)
      expect(trailingPlacements[trailingPlacements.length - 1].angleRad).toBeCloseTo(Math.PI / 2, 6)
    })

    it('hasValidEmbeddedRasterHeader rejects truncated PNG/GIF, empty JPEG, and invalid VP8X chunk sizes', () => {
      // 24-byte truncated PNG (signature + IHDR len/type/width/height only)
      const truncatedPng24 = bytesToB64([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      ])
      expect(hasValidEmbeddedRasterHeader('png', truncatedPng24)).toBe(false)
      expect(hasValidEmbeddedRasterHeader('png', VALID_PNG_1X1_B64)).toBe(true)

      // 12-byte empty JPEG (SOI + EOI + padding)
      const emptyJpeg12 = bytesToB64([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0])
      expect(hasValidEmbeddedRasterHeader('jpeg', emptyJpeg12)).toBe(false)
      expect(hasValidEmbeddedRasterHeader('jpeg', VALID_JPEG_HEADER_B64)).toBe(true)

      // WebP VP8X with invalid chunkSize = 1 (spec requires chunkSize === 10)
      const badVp8x = bytesToB64([
        0x52, 0x49, 0x46, 0x46, // RIFF
        0x16, 0x00, 0x00, 0x00, // riffSize = 22
        0x57, 0x45, 0x42, 0x50, // WEBP
        0x56, 0x50, 0x38, 0x58, // VP8X
        0x01, 0x00, 0x00, 0x00, // invalid chunkSize = 1
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ])
      expect(hasValidEmbeddedRasterHeader('webp', badVp8x)).toBe(false)
      const validVp8x = bytesToB64([
        0x52, 0x49, 0x46, 0x46, // RIFF
        0x16, 0x00, 0x00, 0x00, // riffSize = 22
        0x57, 0x45, 0x42, 0x50, // WEBP
        0x56, 0x50, 0x38, 0x58, // VP8X
        0x0a, 0x00, 0x00, 0x00, // valid chunkSize = 10
        0x00, 0x00, 0x00, 0x00, // flags + reserved
        0x09, 0x00, 0x00, // canvas width - 1 = 9 -> 10
        0x09, 0x00, 0x00, // canvas height - 1 = 9 -> 10
      ])
      expect(hasValidEmbeddedRasterHeader('webp', validVp8x)).toBe(true)
      expect(hasValidEmbeddedRasterHeader('webp', VALID_WEBP_VP8L_B64)).toBe(true)

      // 10-byte truncated GIF (Logical Screen Descriptor requires 13 bytes)
      const truncatedGif10 = bytesToB64([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00])
      expect(hasValidEmbeddedRasterHeader('gif', truncatedGif10)).toBe(false)
      expect(hasValidEmbeddedRasterHeader('gif', VALID_GIF_1X1_B64)).toBe(true)
    })

    it('parseSvgLetterSpacing rejects non-positive fontSize and parseSvgFontWeight validates [1, 1000] symmetrically', () => {
      expect(parseSvgLetterSpacing('1em', -16)).toBe(0)
      expect(parseSvgLetterSpacing('1em', 0)).toBe(0)
      expect(parseSvgLetterSpacing('1em', Number.NaN)).toBe(0)
      expect(parseSvgLetterSpacing('1em', 16)).toBe(16)

      expect(parseSvgFontWeight('0.5', 400)).toBe(400)
      expect(parseSvgFontWeight('99999', 400)).toBe(400)
      expect(parseSvgFontWeight('1001', 500)).toBe(500)
      expect(parseSvgFontWeight('1', 400)).toBe(1)
      expect(parseSvgFontWeight('1000', 400)).toBe(1000)
    })
  })

  describe('3. sketch-library-replacement.ts', () => {
    const FROM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const TO_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

    async function makeStyleLib(id: string, name: string, opts: { withStroke?: boolean } = {}) {
      const doc = blank(name)
      doc.id = id
      doc.schemaVersion = 38
      const sys = (doc.designSystem = emptySystem())
      sys.styles.card = {
        name: 'Surface/Card',
        kind: 'paint',
        value: [paint('#336699')],
        strokes: opts.withStroke ? [stroke('#111111', 2)] : [],
        effects: [],
      }
      sys.styles.border = {
        name: 'Border/Primary',
        kind: 'paint',
        value: opts.withStroke ? [paint('#111111')] : [],
        strokes: opts.withStroke ? [stroke('#111111', 2)] : [],
      }
      sys.styles.grid = {
        name: 'Grid/Main',
        kind: 'grid',
        value: [{ axis: 'column', count: 12, gutter: 16, margin: 20, opacity: 0.2, alignment: 'stretch', color: '#ff0000', visible: true }],
      }
      return publishLibrary(doc, 1, true)
    }

    it('normalizes targetPackage.id case mismatch in previewLibraryResources and replaceLibraryInstances', async () => {
      const fromPkg = await makeStyleLib(FROM_ID, 'From Kit', { withStroke: true })
      const toPkg = await makeStyleLib(TO_ID, 'To Kit', { withStroke: true })
      const consumer = blank('Case Mismatch Consumer')
      consumer.schemaVersion = 38
      installLibrary(consumer, fromPkg)
      const rect = node('rectangle', 0, 0, 100, 60)
      rect.fills = [paint('#336699')]
      rect.strokes = [stroke('#111111', 2)]
      rect.styleRefs = { fills: `${FROM_ID}/card` }
      consumer.nodes[rect.id] = rect
      consumer.pages[0].children = [rect.id]

      const upperTo = TO_ID.toUpperCase()
      const rows = previewLibraryResources(consumer, FROM_ID, upperTo, 'all', undefined, toPkg)
      expect(rows).toHaveLength(1)
      expect(rows[0].problem).toBeUndefined()
      expect(rows[0].to).toBe(`${TO_ID}/card`)

      // Case-insensitive self-replacement must be rejected.
      expect(previewLibraryResources(consumer, FROM_ID, FROM_ID.toUpperCase(), 'all', undefined, fromPkg)).toEqual([])

      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      const editor = track(new Editor(validateDocument(consumer)))
      expect(replaceLibraryInstances(editor, editor.authoredDocument, FROM_ID, upperTo, rows, undefined, true, toPkg)).toBe(true)
      expect(editor.authoredDocument.nodes[rect.id].styleRefs?.fills).toBe(`${TO_ID}/card`)
    })

    it('flags incompatible strokeWeights.* and layoutGrids.* bindings instead of silently wiping them', async () => {
      const fromPkg = await makeStyleLib(FROM_ID, 'From Kit', { withStroke: true })
      const toPkgNoStroke = await makeStyleLib(TO_ID, 'To Kit No Stroke', { withStroke: false })
      const consumer = blank('Incompatible Bindings Consumer')
      consumer.schemaVersion = 38
      installLibrary(consumer, fromPkg)
      const sys = consumer.designSystem!
      sys.collections.local = { name: 'Local', modes: ['Default'], defaultMode: 'Default' }
      sys.activeModes.local = 'Default'
      sys.variables.numVar = { name: 'Num', kind: 'number', collection: 'local', values: { Default: 4 } }

      const cardWithStrokeWeights = node('rectangle', 0, 0, 100, 60)
      cardWithStrokeWeights.fills = [paint('#336699')]
      cardWithStrokeWeights.strokes = [stroke('#111111', 2)]
      cardWithStrokeWeights.strokeWeights = [4, 4, 4, 4]
      cardWithStrokeWeights.styleRefs = { fills: `${FROM_ID}/card` }
      cardWithStrokeWeights.bindings = { 'strokeWeights.top': 'numVar' }

      const borderWithStrokeWeights = node('rectangle', 120, 0, 100, 60)
      borderWithStrokeWeights.strokes = [stroke('#111111', 2)]
      borderWithStrokeWeights.strokeWeights = [4, 4, 4, 4]
      borderWithStrokeWeights.styleRefs = { strokes: `${FROM_ID}/border` }
      borderWithStrokeWeights.bindings = { 'strokeWeights.left': 'numVar' }

      const frameWithGridBinding = node('frame', 240, 0, 200, 100)
      frameWithGridBinding.styleRefs = { layoutGrids: `${FROM_ID}/grid` }
      frameWithGridBinding.bindings = { 'layoutGrids.0.count': 'numVar' }

      consumer.nodes[cardWithStrokeWeights.id] = cardWithStrokeWeights
      consumer.nodes[borderWithStrokeWeights.id] = borderWithStrokeWeights
      consumer.nodes[frameWithGridBinding.id] = frameWithGridBinding
      consumer.pages[0].children = [cardWithStrokeWeights.id, borderWithStrokeWeights.id, frameWithGridBinding.id]

      const rows = previewLibraryResources(consumer, FROM_ID, TO_ID, 'all', undefined, toPkgNoStroke)
      expect(rows.find(r => r.id === cardWithStrokeWeights.id && r.field === 'fills')?.problem).toBe('incompatible')
      expect(rows.find(r => r.id === borderWithStrokeWeights.id && r.field === 'strokes')?.problem).toBe('incompatible')
      expect(rows.find(r => r.id === frameWithGridBinding.id && r.field === 'layoutGrids')?.problem).toBe('incompatible')
    })
  })

  describe('4. sketch-library-updates.ts', () => {
    it('does not duplicate variant components nested inside a section under a componentSet as top-level roots', () => {
      const doc = blank('Variant Section Library')
      doc.schemaVersion = 38
      const setNode = node('frame', 0, 0, 200, 120)
      setNode.name = 'Button'
      setNode.componentSet = true
      const nestedSection = node('section', 0, 0, 180, 100)
      nestedSection.name = 'Group'
      const variant = node('frame', 10, 10, 80, 40)
      variant.name = 'State=Default'
      variant.component = { variants: { State: 'Default' }, properties: {} }
      nestedSection.children = [variant.id]
      setNode.children = [nestedSection.id]

      // Ordinary top-level page section containing a standalone component MUST remain a root.
      const pageSection = node('section', 250, 0, 200, 120)
      pageSection.name = 'Icons'
      const standalone = node('frame', 10, 10, 40, 40)
      standalone.name = 'Star'
      standalone.component = { variants: {}, properties: {} }
      pageSection.children = [standalone.id]

      doc.nodes = {
        [setNode.id]: setNode,
        [nestedSection.id]: nestedSection,
        [variant.id]: variant,
        [pageSection.id]: pageSection,
        [standalone.id]: standalone,
      }
      doc.pages[0].children = [setNode.id, pageSection.id]

      const changes = sketchLibraryChanges(undefined, doc)
      const componentChanges = changes.filter(c => c.kind === 'component')
      expect(componentChanges.map(c => c.id).sort()).toEqual([setNode.id, standalone.id].sort())
      expect(componentChanges.some(c => c.id === variant.id)).toBe(false)
    })

    it('rejects downgrades in availableSketchLibraryUpdates and flushes commitPendingEdits before applying updates', async () => {
      const libId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      const makeVersion = async (version: number, hex: string) => {
        const d = blank('Update Kit')
        d.id = libId
        d.schemaVersion = 38
        const s = (d.designSystem = emptySystem())
        s.styles.bg = { name: 'BG', kind: 'paint', value: [paint(hex)] }
        return publishLibrary(d, version, true)
      }
      const v2 = await makeVersion(2, '#222222')
      const v5 = await makeVersion(5, '#555555')
      const v6 = await makeVersion(6, '#666666')

      const consumer = blank('Downgrade Guard Consumer')
      consumer.schemaVersion = 38
      installLibrary(consumer, v5)

      // Registry has an older v2 release -> must NOT advertise downgrade as available update.
      registerSketchLibrary({ id: v2.id, name: v2.name, version: v2.version, digest: v2.digest, package: v2, enabled: true })
      expect(availableSketchLibraryUpdates(consumer)).toEqual([])

      // Registry has newer v6 release -> advertised cleanly.
      registerSketchLibrary({ id: v6.id, name: v6.name, version: v6.version, digest: v6.digest, package: v6, enabled: true })
      const updates = availableSketchLibraryUpdates(consumer)
      expect(updates).toHaveLength(1)
      expect(updates[0].installedVersion).toBe(5)
      expect(updates[0].latestVersion).toBe(6)

      // Pending edit blocking commit must fail closed in applySketchLibraryUpdatePackage.
      const editor = track(new Editor(validateDocument(consumer)))
      let commitAttempts = 0
      const unregisterBlocked = registerPendingEdit(editor, {
        dirty: () => true,
        commit: () => {
          commitAttempts += 1
          return false
        },
      })
      expect(applySketchLibraryUpdatePackage(editor, editor.authoredDocument, v6, { locale: 'en' })).toBe(false)
      expect(commitAttempts).toBe(1)
      expect(editor.authoredDocument.designSystem?.libraries[libId]?.version).toBe(5)
      unregisterBlocked()

      // Clean commit allows the update to apply.
      let cleanCommitted = false
      const unregisterClean = registerPendingEdit(editor, {
        dirty: () => !cleanCommitted,
        commit: () => {
          cleanCommitted = true
          return true
        },
      })
      expect(applySketchLibraryUpdatePackage(editor, editor.authoredDocument, v6, { locale: 'en' })).toBe(true)
      expect(cleanCommitted).toBe(true)
      expect(editor.authoredDocument.designSystem?.libraries[libId]?.version).toBe(6)
      unregisterClean()
    })
  })

  describe('5. font-family-groups.ts', () => {
    it('avoids previewCssFamilyForId collisions for >48-char IDs and punctuation variants', () => {
      const prefix = 'a'.repeat(50)
      expect(previewCssFamilyForId(`${prefix}1`)).not.toBe(previewCssFamilyForId(`${prefix}2`))
      expect(previewCssFamilyForId('font/a')).not.toBe(previewCssFamilyForId('font:a'))
      expect(previewCssFamilyForId('font/a')).not.toBe(previewCssFamilyForId('font_a'))
    })

    it('resolves hostFont via family.aliases, rejects NaN local.weight, avoids empty postscript shadowing, and escapes CSS controls', () => {
      const aliasFamily: UnifiedFontFamily = {
        key: normalizeFamilyKey('PingFang SC'),
        family: 'PingFang SC',
        aliases: ['苹方-简', 'PingFang'],
        sources: { builtin: false, document: false, local: true },
        variable: false,
        samplePostscript: 'PingFangSC-Regular',
        styles: [
          { key: 'local:pf-reg', label: 'Regular', weight: 400, italic: false, source: 'local', postscript: 'PingFangSC-Regular' },
          { key: 'local:pf-bold', label: 'Bold', weight: 700, italic: false, source: 'local', postscript: 'PingFangSC-Semibold' },
        ],
      }
      const hostFont: LocalFontItem = {
        id: 'sys-1',
        family: '苹方-简',
        style: 'Bold',
        postscript: '',
        index: 0,
        weight: Number.NaN,
      }
      const resolved = resolveActiveFamilyAndStyle([aliasFamily], 'default', 400, false, hostFont)
      expect(resolved.family?.family).toBe('PingFang SC')
      expect(resolved.style?.label).toBe('Bold')

      const built = buildUnifiedFontFamilies({
        localFonts: [
          {
            id: 'loc-1',
            family: 'Acme Custom Sans',
            style: 'Bold',
            postscript: '',
            index: 0,
            weight: Number.NaN,
          },
          {
            id: 'loc-2',
            family: 'Acme Custom Sans',
            style: 'Regular',
            postscript: 'AcmeCustomSans-Regular',
            index: 0,
            weight: 400,
          },
        ],
      })
      const acme = built.find(f => f.family === 'Acme Custom Sans')
      expect(acme).toBeDefined()
      expect(acme!.samplePostscript).toBe('AcmeCustomSans-Regular')
      expect(acme!.styles.every(s => Number.isFinite(s.weight))).toBe(true)
      expect(acme!.styles.find(s => s.label === 'Bold')?.weight).toBe(700)

      const evilFamily: UnifiedFontFamily = {
        ...aliasFamily,
        family: 'Evil\nFont\r\x00\x1bName',
        samplePostscript: 'Evil\nPS\x7f',
      }
      const stack = familyPreviewCssStack(evilFamily)
      expect(stack).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/)
      expect(stack).not.toContain('\n')
      expect(stack).not.toContain('\r')
    })
  })
})
