import { describe, expect, it, vi } from 'vitest'
import { zipSync } from 'fflate'
import { emptySystem } from '../../design-system'
import { blank, defaultTextStyle, node, paint, type DesignDocument } from '../../model'
import { PluginApiError } from './errors'
import { colorVariableAlphas } from './figma-variable-bind'
import { extractZipBounded } from './load-zip'
import {
  handleSketchOverrideHostOp,
  listSketchInstanceOverrides,
  readSketchSelectedLayerIds,
  readSketchSelectedOverrides,
} from './sketch-instance-overrides'
import { loadSketchPaletteColors, readSketchPaletteColors } from './sketch-palettes'
import { readTextRangeFontNames, styledTextSegments } from './text-segments'

function writeU16(buf: Uint8Array, offset: number, value: number) {
  buf[offset] = value & 0xff
  buf[offset + 1] = (value >>> 8) & 0xff
}

function writeU32(buf: Uint8Array, offset: number, value: number) {
  buf[offset] = value & 0xff
  buf[offset + 1] = (value >>> 8) & 0xff
  buf[offset + 2] = (value >>> 16) & 0xff
  buf[offset + 3] = (value >>> 24) & 0xff
}

function findSig(bytes: Uint8Array, sig: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i <= bytes.length - 4; i++) {
    if (view.getUint32(i, true) === sig) return i
  }
  return -1
}

describe('Issue #8075: rich plugin host boundary fixes', () => {
  it('propagates collectionRenameMode, collectionRemoveMode, and collectionAddMode transitively across extended collections', () => {
    const doc = blank('Extended Mode Rename')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 100, 100)
    frame.variableModes = { grand: 'Night' }
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    doc.designSystem = emptySystem()
    doc.designSystem.collections.base = {
      name: 'Base',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    doc.designSystem.collections.child = {
      name: 'Child',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'base',
      overrides: {
        v1: { Light: '#00000040', Dark: '#000000cc' },
      },
    }
    doc.designSystem.collections.grand = {
      name: 'Grand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'child',
      overrides: {
        v1: { Light: '#00000040', Dark: '#000000e6' },
      },
    }
    doc.designSystem.activeModes = { base: 'Light', child: 'Light', grand: 'Light' }
    doc.designSystem.variables.v1 = {
      name: 'OverlayTint',
      collection: 'base',
      kind: 'color',
      values: { Light: '#00000020', Dark: '#000000aa' },
    }

    // Renaming Dark -> Night on base must propagate to child and grandchild overrides/modes.
    const renamed = colorVariableAlphas(
      doc,
      [{ type: 'collectionRenameMode', id: 'base', mode: 'Dark', name: 'Night' }],
      'v1',
      frame.id,
      'srgb',
    )
    expect(renamed?.defaultAlpha).toBeCloseTo(0x20 / 255, 5)
    expect(renamed?.effectiveAlpha).toBeCloseTo(0xe6 / 255, 5)

    // Removing Light on base must propagate to grandchild defaultMode/overrides too.
    frame.variableModes = { grand: 'Light' }
    const removed = colorVariableAlphas(
      doc,
      [{ type: 'collectionRemoveMode', id: 'base', mode: 'Light' }],
      'v1',
      frame.id,
      'srgb',
    )
    expect(removed?.defaultAlpha).toBeCloseTo(0xaa / 255, 5)
    expect(removed?.effectiveAlpha).toBeCloseTo(0xe6 / 255, 5)

    // Adding a mode on base propagates to grandchild so selecting that mode doesn't lose inheritance.
    frame.variableModes = { grand: 'HighContrast' }
    const added = colorVariableAlphas(
      doc,
      [
        { type: 'collectionAddMode', id: 'base', mode: 'HighContrast' },
        { type: 'variableSet', id: 'v1', mode: 'HighContrast', value: '#000000ff' },
      ],
      'v1',
      frame.id,
      'srgb',
    )
    expect(added?.effectiveAlpha).toBeCloseTo(1, 5)
  })

  it('blocks Object.prototype keys in Sketch selection, fails closed on missing source overrideId, and guards template cycles', () => {
    const doc = blank('Sketch Selection & Overrides')
    const page1 = doc.pages[0].id
    const page2 = 'page-2'
    doc.pages.push({ id: page2, name: 'Page 2', children: [], background: '#ffffff' })

    const rect1 = node('rectangle', 0, 0, 50, 50)
    const rect2 = node('rectangle', 0, 0, 50, 50)
    doc.nodes[rect1.id] = rect1
    doc.nodes[rect2.id] = rect2
    doc.pages[0].children.push(rect1.id)
    doc.pages[1].children.push(rect2.id)

    expect(
      readSketchSelectedLayerIds(doc, page1, page1, ['toString', 'constructor', 'valueOf', rect2.id, rect1.id]),
    ).toEqual([rect1.id])
    expect(readSketchSelectedOverrides(doc, ['toString', 'constructor', '__proto__'])).toEqual([])

    // Symbol Source with one text child so listSketchSourceOverrides is valid.
    const sym = node('frame', 0, 0, 120, 40)
    sym.component = { variants: {}, properties: {} }
    const label = node('text', 0, 0, 100, 20)
    label.text = 'Hello'
    sym.children = [label.id]
    doc.nodes[sym.id] = sym
    doc.nodes[label.id] = label
    doc.pages[0].children.push(sym.id)

    const queueSourceOverride = vi.fn()
    try {
      handleSketchOverrideHostOp(
        'writeSketchSourceOverrideEditable',
        { id: sym.id, overrideId: 'does-not-exist_stringValue', editable: false },
        {
          sketchCompatibility: true,
          stagedView: () => ({ document: doc, pageId: page1, selection: [] }),
          requireDesignWrite: () => {},
          queueSourceOverride,
          queueInstanceOverride: () => {},
        },
      )
      expect.unreachable('should throw not_found for missing overrideId')
    } catch (error) {
      expect(error).toBeInstanceOf(PluginApiError)
      expect((error as PluginApiError).code).toBe('not_found')
    }
    expect(queueSourceOverride).not.toHaveBeenCalled()

    // Cyclic children inside a symbol template must not hang listSketchInstanceOverrides -> templateNestedSources.
    const cyclicSym = node('frame', 0, 0, 80, 80)
    cyclicSym.component = { variants: {}, properties: {} }
    const loopA = node('frame', 0, 0, 40, 40)
    const loopB = node('frame', 0, 0, 40, 40)
    loopA.instanceOrigin = { owner: 'other-owner', source: 'src-a', key: 'a' }
    loopB.instanceOrigin = { owner: 'other-owner', source: 'src-b', key: 'b' }
    loopA.children = [loopB.id]
    loopB.children = [loopA.id]
    cyclicSym.children = [loopA.id]
    const inst = node('frame', 100, 0, 80, 80)
    inst.instance = { componentId: cyclicSym.id, overrides: {}, propertyValues: {} }
    const matText = node('text', 0, 0, 40, 20)
    matText.text = 'Nested'
    matText.instanceOrigin = { owner: inst.id, source: label.id, key: 'missing-nested/leaf' }
    inst.children = [matText.id]
    doc.nodes[cyclicSym.id] = cyclicSym
    doc.nodes[loopA.id] = loopA
    doc.nodes[loopB.id] = loopB
    doc.nodes[inst.id] = inst
    doc.nodes[matText.id] = matText
    doc.pages[0].children.push(cyclicSym.id, inst.id)

    const rows = listSketchInstanceOverrides(doc, inst.id)
    expect(rows).toHaveLength(1)
  })

  it('parses 3/4/6/8-digit hex swatches in readSketchPaletteColors and rejects control chars/lone surrogates atomically in loadSketchPaletteColors', () => {
    const doc: DesignDocument = blank('Sketch Palettes Hex & Control')
    doc.designSystem = emptySystem()
    doc.designSystem.collections.SketchColors = {
      name: 'Colors',
      modes: ['Default'],
      defaultMode: 'Default',
    }
    doc.designSystem.activeModes = { SketchColors: 'Default' }
    doc.designSystem.variables.s8 = {
      name: 'Red 50%',
      collection: 'SketchColors',
      kind: 'color',
      values: { Default: '#ff000080' },
    }
    doc.designSystem.variables.s4 = {
      name: 'Short 4',
      collection: 'SketchColors',
      kind: 'color',
      values: { Default: '#0f08' },
    }
    doc.designSystem.variables.s3 = {
      name: 'Short 3',
      collection: 'SketchColors',
      kind: 'color',
      values: { Default: '#00f' },
    }

    const exported = readSketchPaletteColors(doc)
    expect(exported).toHaveLength(3)
    expect(exported[0].red).toBeCloseTo(1, 5)
    expect(exported[0].alpha).toBeCloseTo(0x80 / 255, 5)
    expect(exported[1].green).toBeCloseTo(1, 5)
    expect(exported[1].alpha).toBeCloseTo(0x88 / 255, 5)
    expect(exported[2].blue).toBeCloseTo(1, 5)
    expect(exported[2].alpha).toBeCloseTo(1, 5)

    // Wide-gamut swatch must still fail closed.
    doc.designSystem.variables.p3 = {
      name: 'Wide Gamut',
      collection: 'SketchColors',
      kind: 'color',
      values: { Default: 'color(display-p3 1 0 0)' },
    }
    expect(() => readSketchPaletteColors(doc)).toThrow(/wide-gamut/i)

    // Control characters and lone surrogates fail closed atomically without partial mutation.
    const cleanDoc = blank('Atomic Palette Load')
    expect(() =>
      loadSketchPaletteColors(cleanDoc, [
        { name: 'Valid First', red: 1, green: 0, blue: 0, alpha: 1 },
        { name: 'Bad\0\uD800Swatch', red: 0, green: 1, blue: 0, alpha: 1 },
      ]),
    ).toThrow(PluginApiError)
    expect(cleanDoc.designSystem).toBeUndefined()

    expect(() =>
      loadSketchPaletteColors(cleanDoc, [{ name: 'Lone\uDC00Low', red: 0, green: 0, blue: 1, alpha: 1 }]),
    ).toThrow(PluginApiError)
    expect(cleanDoc.designSystem).toBeUndefined()
  })

  it('normalizes overlapping/unsorted textRuns, preserves hidden/gradient fills, and reads node-level textStyle decoration', () => {
    const t = node('text', 0, 0, 200, 40)
    t.text = 'HelloWorld'
    t.textStyle = {
      ...defaultTextStyle(),
      underline: true,
    } as typeof t.textStyle
    const hiddenGrad = paint('#ff0000', 'linear')
    hiddenGrad.visible = false
    hiddenGrad.blend = 'multiply'
    hiddenGrad.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]
    t.fills = [hiddenGrad]
    t.textRuns = [
      { start: 0, end: 6, fontSize: 20 },
      { start: 3, end: 5, fontSize: 12 },
      { start: 5, end: 8, fontSize: 16, strikethrough: true },
    ]

    const segments = styledTextSegments(t, ['fontSize', 'fills', 'textDecoration'], 0, t.text.length) as Array<{
      start: number
      end: number
      characters: string
      fontSize: number
      fills: Array<{ type: string; visible: boolean; blendMode: string }>
      textDecoration: string
    }>
    const joined = segments.map(s => s.characters).join('')
    expect(joined).toBe('HelloWorld')
    for (let i = 1; i < segments.length; i++) {
      expect(segments[i].start).toBe(segments[i - 1].end)
    }
    expect(segments[0].fills[0].type).toBe('GRADIENT_LINEAR')
    expect(segments[0].fills[0].visible).toBe(false)
    expect(segments[0].fills[0].blendMode).toBe('MULTIPLY')
    // Run without explicit decoration inherits node-level underline.
    expect(segments[0].textDecoration).toBe('UNDERLINE')
    // Overlapping [3,5] run is preserved via splitting instead of dropped.
    expect(segments.find(s => s.start === 3 && s.end === 5)?.fontSize).toBe(12)
    // Explicit run strikethrough takes precedence across [5,8].
    expect(segments.find(s => s.start === 5 && s.end === 8)?.textDecoration).toBe('STRIKETHROUGH')

    // Unsorted runs also produce exact non-duplicated partitions and font names.
    t.textRuns = [
      { start: 5, end: 10, weight: 700 },
      { start: 0, end: 5, weight: 400 },
    ]
    const sortedSegs = styledTextSegments(t, ['fontWeight'], 0, t.text.length) as Array<{ characters: string }>
    expect(sortedSegs.map(s => s.characters).join('')).toBe('HelloWorld')
    expect(readTextRangeFontNames(t, 0, t.text.length)).toHaveLength(2)
  })

  it('rejects ZIP drive-letter paths, control characters, LFH/CD name mismatches, and EOCD/CD inconsistencies', () => {
    for (const badPath of ['C:/manifest.json', 'c:\\code.js', 'dir/file:stream.js', 'bad\x07name.js']) {
      const archive = zipSync({ [badPath]: new Uint8Array([123, 125]) }, { level: 0 })
      expect(() => extractZipBounded(archive)).toThrow(PluginApiError)
    }

    // Valid baseline archive extracts cleanly.
    const valid = zipSync({ 'code.js': new Uint8Array([97, 98, 99]) }, { level: 0 })
    expect(extractZipBounded(valid).get('code.js')).toEqual(new Uint8Array([97, 98, 99]))

    // Tamper LFH filename from "code.js" to "evil.js" while CD stays "code.js".
    const tamperedName = valid.slice()
    const lfhAt = findSig(tamperedName, 0x04034b50)
    expect(lfhAt).toBe(0)
    const evilBytes = new TextEncoder().encode('evil.js')
    tamperedName.set(evilBytes, lfhAt + 30)
    expect(() => extractZipBounded(tamperedName)).toThrow(/header mismatch/i)

    // Tamper LFH compression method mismatch.
    const tamperedMethod = valid.slice()
    writeU16(tamperedMethod, lfhAt + 8, 8)
    expect(() => extractZipBounded(tamperedMethod)).toThrow(/header mismatch/i)

    // Tamper EOCD diskEntries != entryCount.
    const tamperedDiskEntries = valid.slice()
    const eocdAt = findSig(tamperedDiskEntries, 0x06054b50)
    expect(eocdAt).toBeGreaterThan(0)
    writeU16(tamperedDiskEntries, eocdAt + 8, 2)
    expect(() => extractZipBounded(tamperedDiskEntries)).toThrow(PluginApiError)

    // Tamper cdSize to leave unconsumed trailing bytes (cursor !== cdEnd).
    const paddedCd = new Uint8Array(valid.length + 4)
    const cdAt = findSig(valid, 0x02014b50)
    const origCdSize = new DataView(valid.buffer, valid.byteOffset, valid.byteLength).getUint32(eocdAt + 12, true)
    paddedCd.set(valid.subarray(0, eocdAt), 0)
    paddedCd.set(valid.subarray(eocdAt), eocdAt + 4)
    writeU32(paddedCd, eocdAt + 4 + 12, origCdSize + 4)
    writeU32(paddedCd, eocdAt + 4 + 16, cdAt)
    expect(() => extractZipBounded(paddedCd)).toThrow(PluginApiError)
  })
})
