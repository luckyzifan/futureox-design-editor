import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, strToU8, zipSync } from 'fflate'
import { figArchive, importFig } from './import-fig'
import { mergeRetainedFontSource, type ImportedFontSource } from './import-fig-retention'
import { validateDocument } from './model'
import { translateRuntimeError } from './runtime-error-i18n'
import { translateProfessional } from './professional-dialog-messages'

const native = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const nativeCanvas = figArchive(native)['canvas.fig']
const schemaLength = new DataView(nativeCanvas.buffer, nativeCanvas.byteOffset, nativeCanvas.byteLength).getUint32(12, true)
const schemaPart = nativeCanvas.slice(16, 16 + schemaLength)
const encoder = compileSchema(decodeBinarySchema(inflateSync(schemaPart)))
const guid = (localID: number) => ({ sessionID: 1, localID })

function buildFigCanvas(nodeChanges: Record<string, unknown>[]): Uint8Array {
  const message = encoder.encodeMessage({ blobs: [], nodeChanges })
  const parts = [schemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((n, part) => n + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += part.length + 4
  }
  return bytes
}

describe('#7563 shared text style font identities in TS FIG importer and page picking', () => {
  test('importFig preserves figStyleFontFaces, figStyleFontFamilies, and fontSources for all styleType=TEXT records', () => {
    const styleSpecs = [
      ['Body Regular', 'Regular', 'EuclidCircularA-Regular'],
      ['Caption Regular', 'Regular', 'EuclidCircularA-Regular'],
      ['Title Medium', 'Medium', 'EuclidCircularA-Medium'],
      ['Heading Bold', 'Bold', 'EuclidCircularA-Bold'],
      ['Quote Italic', 'Italic', 'EuclidCircularA-Italic'],
    ] as const

    const bytes = buildFigCanvas([
      { guid: guid(1), type: 'DOCUMENT', name: 'Doc', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
      {
        guid: guid(3), type: 'TEXT', name: 'Sample', parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 120, y: 24 }, fontSize: 16,
        fontName: { family: 'Euclid Circular A', style: 'Medium', postscript: 'EuclidCircularA-Medium' },
        styleIdForText: guid(102),
        textData: { characters: 'Hello' },
      },
      ...styleSpecs.map(([name, style, postscript], i) => ({
        guid: guid(100 + i),
        type: 'NONE',
        styleType: 'TEXT',
        name,
        parentIndex: { guid: guid(1), position: `s${i}` },
        fontSize: 16,
        fontName: { family: 'Euclid Circular A', style, postscript },
      })),
    ])

    const { document: doc } = importFig(bytes)
    validateDocument(doc)

    const styles = doc.designSystem?.styles ?? {}
    const containers = doc.designSystem?.sketchContainers as Record<string, Record<string, any>> | undefined
    const families = containers?.figStyleFontFamilies ?? {}
    const faces = containers?.figStyleFontFaces ?? {}
    const fontSources = doc.designSystem?.fontSources ?? {}

    for (const [name, expectedStyle, expectedPs] of styleSpecs) {
      const styleEntry = Object.entries(styles).find(([, s]) => s.name === name)
      expect(styleEntry, `missing style ${name}`).toBeTruthy()
      const styleId = styleEntry![0]
      expect(families[styleId]).toBe('Euclid Circular A')
      expect(faces[styleId]).toMatchObject({
        family: 'Euclid Circular A',
        style: expectedStyle,
        postscript: expectedPs,
      })
      expect(fontSources[styleId]?.style).toBe(expectedPs)
    }
  })
})

describe('#7631 FIG omitted blendMode defaults to pass-through while explicit NORMAL stays normal', () => {
  test('omitted blendMode on VECTOR, TEXT, RECTANGLE, FRAME imports as pass-through', () => {
    const bytes = buildFigCanvas([
      { guid: guid(1), type: 'DOCUMENT', name: 'Doc', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
      { guid: guid(10), type: 'VECTOR', name: 'OmittedVector', parentIndex: { guid: guid(2), position: 'a' }, size: { x: 20, y: 20 } },
      { guid: guid(11), type: 'TEXT', name: 'OmittedText', parentIndex: { guid: guid(2), position: 'b' }, size: { x: 60, y: 20 }, fontSize: 14, textData: { characters: 'A' } },
      { guid: guid(12), type: 'RECTANGLE', name: 'OmittedRect', parentIndex: { guid: guid(2), position: 'c' }, size: { x: 20, y: 20 } },
      { guid: guid(13), type: 'FRAME', name: 'OmittedFrame', parentIndex: { guid: guid(2), position: 'd' }, size: { x: 40, y: 40 } },
      { guid: guid(14), type: 'VECTOR', name: 'ExplicitNormal', parentIndex: { guid: guid(2), position: 'e' }, size: { x: 20, y: 20 }, blendMode: 'NORMAL' },
      { guid: guid(15), type: 'RECTANGLE', name: 'ExplicitMultiply', parentIndex: { guid: guid(2), position: 'f' }, size: { x: 20, y: 20 }, blendMode: 'MULTIPLY' },
    ])

    const { document: doc } = importFig(bytes)
    validateDocument(doc)
    const byName = (name: string) => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('OmittedVector').blend).toBe('pass-through')
    expect(byName('OmittedText').blend).toBe('pass-through')
    expect(byName('OmittedRect').blend).toBe('pass-through')
    expect(byName('OmittedFrame').blend).toBe('pass-through')
    expect(byName('ExplicitNormal').blend).toBe('normal')
    expect(byName('ExplicitMultiply').blend).toBe('multiply')
  })
})

describe('#8006 retained font source merging enforces kernel validation invariants', () => {
  const validDigest = '0123456789abcdef0123456789abcdef01234567'

  test('mergeRetainedFontSource drops orphan digest, restores valid run names before runDigests, and strips invalid entries', () => {
    const orphanDigestTarget: ImportedFontSource = { runs: {} }
    mergeRetainedFontSource(orphanDigestTarget, { digest: validDigest }, 0)
    expect(orphanDigestTarget.digest).toBeUndefined()
    expect(orphanDigestTarget.style).toBeUndefined()

    const inheritedRunTarget: ImportedFontSource = { style: 'Brand-Regular', runs: {} }
    mergeRetainedFontSource(
      inheritedRunTarget,
      {
        style: 'Brand-Regular',
        digest: validDigest,
        runs: { '0': 'Brand-Bold', '9': 'OutOfRange-Bold' },
        runDigests: { '0': validDigest, '1': validDigest, '9': validDigest },
      },
      2,
    )
    expect(inheritedRunTarget.digest).toBe(validDigest)
    expect(inheritedRunTarget.runs).toEqual({ '0': 'Brand-Bold' })
    expect(inheritedRunTarget.runDigests).toEqual({ '0': validDigest })

    // Invalid oversized or control-char names are dropped cleanly without leaving dangling digests.
    const badNamesTarget: ImportedFontSource = {
      style: 'x'.repeat(600),
      digest: validDigest,
      runs: { '0': 'bad\u0000font', '1': 'Valid-Font' },
      runDigests: { '0': validDigest, '1': 'not-hex', '2': validDigest },
    }
    mergeRetainedFontSource(badNamesTarget, undefined, 2)
    expect(badNamesTarget.style).toBeUndefined()
    expect(badNamesTarget.digest).toBeUndefined()
    expect(badNamesTarget.runs).toEqual({ '1': 'Valid-Font' })
    expect(badNamesTarget.runDigests).toBeUndefined()
  })

  test('importFig on a Futureox archive with malformed futureox_font_sources produces valid fontSources', () => {
    const canvas = buildFigCanvas([
      { guid: guid(1), type: 'DOCUMENT', name: 'Doc', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' } },
      {
        guid: guid(10), type: 'TEXT', name: 'Label', parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 100, y: 24 }, fontSize: 16,
        textData: { characters: 'Hello' },
      },
    ])
    const archive = zipSync({
      'canvas.fig': canvas,
      'meta.json': strToU8(JSON.stringify({
        generator: 'futureox-design',
        futureox_font_sources: {
          '1:10': {
            digest: validDigest,
            runDigests: { '0': validDigest, '5': validDigest },
          },
        },
      })),
    })
    const { document: doc } = importFig(archive)
    validateDocument(doc)
    const entry = doc.designSystem?.fontSources?.['fig-1-10']
    if (entry) {
      if (entry.digest) expect(entry.style).toBeTruthy()
      for (const idx of Object.keys(entry.runDigests ?? {})) {
        expect(Object.hasOwn(entry.runs ?? {}, idx)).toBe(true)
      }
    }
  })
})

describe('#8116 localized structured diagnostics for Invalid layer export settings', () => {
  test('zh-CN runtime and professional translators surface specific export preset failure reasons', () => {
    const samples: Array<[string, string]> = [
      [
        'invalid imported document: Invalid layer export settings (unsupported format: ico)',
        '图层导出设置无效：不支持的导出格式「ico」',
      ],
      [
        'Invalid layer export settings (scale=0 without absolute width/height constraint)',
        '图层导出设置无效：导出预设的缩放倍率（scale）为 0，且缺少有效的绝对宽/高尺寸约束',
      ],
      [
        'Invalid layer export settings (count > 16)',
        '图层导出设置无效：单个图层的导出预设数量超过上限（最多 16 项）',
      ],
      [
        'Invalid layer export settings (suffix contains forbidden path or control character)',
        '图层导出设置无效：导出后缀包含不支持的路径或控制字符',
      ],
      [
        'invalid imported document: Invalid imported font identities',
        '导入的字体标识信息无效',
      ],
    ]
    for (const [raw, expectedZhPrefix] of samples) {
      expect(translateRuntimeError(raw, 'zh-CN')).toContain(expectedZhPrefix)
      expect(translateProfessional(raw, 'zh-CN')).toContain(expectedZhPrefix)
      // English locale keeps the structured English diagnostic readable.
      expect(translateRuntimeError(raw, 'en')).toBe(raw)
    }
  })
})
