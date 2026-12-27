import { describe, expect, it } from 'vitest'
import { blank, node, type DesignDocument } from '../../model'
import { emptySystem } from '../../design-system'
import {
  clearClientStorage,
  clientStorageDelete,
  clientStorageGet,
  clientStorageKey,
  clientStorageKeys,
  clientStorageSet,
  memoryPluginStorage,
  storageKey,
} from './client-storage'
import {
  figmaPluginExportSettingsExtension,
  parseFigmaExportSettings,
} from './figma-export-settings'
import { fitVectorNetwork, readVectorNetwork } from './vector-network'
import {
  appendInsertChildMove,
  createFigmaChildOrder,
  resolveQueuedInsertChild,
  validateQueuedInsertChild,
  type FigmaChildOrderCommand,
} from './figma-insert-child'
import { figmaTextRunColor, hexToFigmaColor } from './colors'
import { PluginApiError } from './errors'

describe('Issue #8110 (R81-G4): rich plugin host regressions', () => {
  describe('client-storage.ts', () => {
    it('isolates per-plugin storage writers across plugins and clears cleanly', () => {
      const storage = memoryPluginStorage()
      clientStorageSet(storage, 'plugin.alpha', 'token', JSON.stringify({ owner: 'alpha' }))
      clientStorageSet(storage, 'plugin.beta', 'token', JSON.stringify({ owner: 'beta' }))
      expect(clientStorageGet(storage, 'plugin.alpha', 'token').value).toEqual({ owner: 'alpha' })
      expect(clientStorageGet(storage, 'plugin.beta', 'token').value).toEqual({ owner: 'beta' })

      expect(clearClientStorage(storage, 'plugin.alpha')).toBe(1)
      expect(clientStorageGet(storage, 'plugin.alpha', 'token').found).toBe(false)
      expect(clientStorageGet(storage, 'plugin.beta', 'token').value).toEqual({ owner: 'beta' })
    })

    it('rejects DEL and lone UTF-16 surrogates in storage keys while allowing valid surrogate pairs', () => {
      expect(() => storageKey('bad\u007fkey')).toThrow(PluginApiError)
      expect(() => storageKey('lone-high-\ud800')).toThrow(PluginApiError)
      expect(() => storageKey('lone-low-\udfff')).toThrow(PluginApiError)
      expect(storageKey('emoji-\ud83d\ude00')).toBe('emoji-\ud83d\ude00')

      const storage = memoryPluginStorage()
      expect(() => clientStorageSet(storage, 'p1', 'bad\u007f', '1')).toThrow(PluginApiError)
      expect(() => clientStorageSet(storage, 'p1', 'bad\ud83d', '1')).toThrow(PluginApiError)
      clientStorageSet(storage, 'p1', 'ok-\ud83d\ude00', JSON.stringify(42))
      expect(clientStorageKeys(storage, 'p1')).toEqual(['ok-\ud83d\ude00'])
    })

    it('fails closed on corrupted v2 entries during set while allowing delete to self-heal over-quota/corrupt storage', () => {
      const storage = memoryPluginStorage()
      const rawKey = clientStorageKey('plugin.corrupt')
      storage.set(rawKey, JSON.stringify({
        __v: 2,
        items: {
          broken: { t: 'b', n: null, parts: ['a'] },
          valid: { t: 'j', v: 'hello' },
        },
      }))

      // Setting another key must fail closed on corrupt entry rather than letting NaN bypass quota
      expect(() => clientStorageSet(storage, 'plugin.corrupt', 'extra', JSON.stringify('x'))).toThrow(PluginApiError)

      // Deleting the broken key bypasses upward quota calculation so storage can self-heal
      clientStorageDelete(storage, 'plugin.corrupt', 'broken')
      expect(clientStorageKeys(storage, 'plugin.corrupt')).toEqual(['valid'])
      clientStorageSet(storage, 'plugin.corrupt', 'extra', JSON.stringify('ok'))
      expect(clientStorageGet(storage, 'plugin.corrupt', 'extra').value).toBe('ok')
    })

    it('allows clientStorageDelete to free space when storage already exceeds quota', () => {
      const storage = memoryPluginStorage()
      const rawKey = clientStorageKey('plugin.overquota')
      // Simulate legacy/corrupt oversized item exceeding 5 MiB
      storage.set(rawKey, JSON.stringify({
        __v: 2,
        items: {
          huge: { t: 'b', n: 6 * 1024 * 1024, parts: ['blob'] },
          keep: { t: 'j', v: 'small' },
        },
      }))

      expect(() => clientStorageSet(storage, 'plugin.overquota', 'another', JSON.stringify('x'))).toThrow(PluginApiError)
      clientStorageDelete(storage, 'plugin.overquota', 'huge')
      expect(clientStorageKeys(storage, 'plugin.overquota')).toEqual(['keep'])
    })
  })

  describe('figma-export-settings.ts', () => {
    it('rejects non-string colorProfile and non-string constraint.type without String() coercion', () => {
      expect(() => parseFigmaExportSettings([
        { format: 'PNG', colorProfile: 123 as unknown as string },
      ])).toThrow(PluginApiError)
      expect(() => parseFigmaExportSettings([
        { format: 'PNG', colorProfile: { toString: () => 'SRGB' } as unknown as string },
      ])).toThrow(PluginApiError)
      expect(() => parseFigmaExportSettings([
        { format: 'PNG', constraint: { type: 42 as unknown as string, value: 2 } },
      ])).toThrow(PluginApiError)
      expect(() => parseFigmaExportSettings([
        { format: 'PNG', constraint: { type: { toString: () => 'SCALE' } as unknown as string, value: 2 } },
      ])).toThrow(PluginApiError)
    })

    it('validates all rows atomically before mutating target.exportSettings or metadata', () => {
      const doc = blank('Export Atomicity')
      const rect = node('rectangle', 0, 0, 100, 100)
      rect.exportSettings = [{ id: 'e1', format: 'png', scale: 2, suffix: '@2x' }]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      doc.designSystem = {
        ...emptySystem(),
        sketchContainers: {
          figmaExportSettings: {
            [rect.id]: [{ colorProfile: 'SRGB', contentsOnly: true, useAbsoluteBounds: false }],
          },
        },
      }
      const beforeSettings = structuredClone(rect.exportSettings)
      const beforeMeta = structuredClone(doc.designSystem.sketchContainers)

      expect(() => figmaPluginExportSettingsExtension.execute(
        doc as DesignDocument,
        {
          id: rect.id,
          rows: [
            { format: 'png', scale: 1, suffix: '' },
            { format: 'invalid-format', scale: Number.NaN },
          ],
        },
        {} as never,
      )).toThrow()

      // Existing settings and metadata must remain completely intact on validation failure
      expect(doc.nodes[rect.id].exportSettings).toEqual(beforeSettings)
      expect(doc.designSystem.sketchContainers).toEqual(beforeMeta)
    })
  })

  describe('vector-network.ts', () => {
    const triangleVertices = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 100 },
    ]
    const triangleSegments = [
      { start: 0, end: 1 },
      { start: 1, end: 2 },
      { start: 2, end: 0 },
    ]

    it('rejects rotated and reversed duplicate loops in regions', () => {
      expect(() => fitVectorNetwork({
        vertices: triangleVertices,
        segments: triangleSegments,
        regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2], [1, 2, 0]] }],
      })).toThrow(PluginApiError)

      expect(() => fitVectorNetwork({
        vertices: triangleVertices,
        segments: triangleSegments,
        regions: [{ windingRule: 'NONZERO', loops: [[0, 1, 2], [2, 1, 0]] }],
      })).toThrow(PluginApiError)
    })

    it('maps ANGLE <-> asymmetric and ANGLE_AND_LENGTH <-> mirrored accurately', () => {
      const fitted = fitVectorNetwork({
        vertices: [
          { x: 0, y: 0, handleMirroring: 'ANGLE' },
          { x: 100, y: 0, handleMirroring: 'ANGLE_AND_LENGTH' },
          { x: 50, y: 100, handleMirroring: 'NONE' },
        ],
        segments: triangleSegments,
      })
      expect(fitted.network.curveModes).toEqual({
        v0: 'asymmetric',
        v1: 'mirrored',
        v2: 'straight',
      })

      const vectorNode = node('vector', 0, 0, 100, 100)
      vectorNode.network = fitted.network
      const read = readVectorNetwork(vectorNode)
      expect(read.vertices.map(v => v.handleMirroring)).toEqual([
        'ANGLE',
        'ANGLE_AND_LENGTH',
        'NONE',
      ])
    })

    it('fails closed with unsupported_api when multiple independent EVENODD regions are submitted', () => {
      const vertices = [
        { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 },
        { x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 },
      ]
      const segments = [
        { start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 0 },
        { start: 4, end: 5 }, { start: 5, end: 6 }, { start: 6, end: 7 }, { start: 7, end: 4 },
      ]

      // Single EVENODD region with outer + hole loops remains supported
      const single = fitVectorNetwork({
        vertices,
        segments,
        regions: [{ windingRule: 'EVENODD', loops: [[0, 1, 2, 3], [4, 5, 6, 7]] }],
      })
      expect(single.network.fillRule).toBe('evenodd')
      expect(single.network.filledFaces).toHaveLength(2)

      // Multiple independent EVENODD regions cannot be collapsed without corrupting overlap parity
      let caught: unknown
      try {
        fitVectorNetwork({
          vertices,
          segments,
          regions: [
            { windingRule: 'EVENODD', loops: [[0, 1, 2, 3]] },
            { windingRule: 'EVENODD', loops: [[4, 5, 6, 7]] },
          ],
        })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(PluginApiError)
      expect((caught as PluginApiError).code).toBe('unsupported_api')
    })
  })

  describe('figma-insert-child.ts', () => {
    it('supports sketchSection as a synthetic parent in queued insertChild commands', () => {
      const doc = blank('Sketch Section Insert')
      const pageId = doc.pages[0].id
      const commands: FigmaChildOrderCommand[] = [
        { type: 'sketchSection', id: 'sec-1', parentId: pageId },
        { type: 'create', id: 'rect-1' },
      ]
      expect(resolveQueuedInsertChild(doc, commands, pageId, 'rect-1', 'sec-1', 0)).toBe(0)
    })

    it('rejects direct self-parenting and multi-hop parent cycles without infinite loops', () => {
      const doc = blank('Cycle Guard')
      const pageId = doc.pages[0].id
      const frameA = node('frame', 0, 0, 100, 100)
      const frameB = node('frame', 0, 0, 80, 80)
      frameA.children = [frameB.id]
      doc.nodes[frameA.id] = frameA
      doc.nodes[frameB.id] = frameB
      doc.pages[0].children = [frameA.id]

      const order = createFigmaChildOrder(doc, () => false)
      expect(() => order.move(frameA.id, pageId, frameA.id, 0)).toThrow(PluginApiError)
      expect(() => validateQueuedInsertChild(doc, [], pageId, frameA.id, frameA.id, 0)).toThrow(PluginApiError)
      const parentById = new Map<string, string>([
        [frameA.id, pageId],
        [frameB.id, frameA.id],
      ])
      expect(() => appendInsertChildMove(
        [],
        doc,
        parentById,
        new Map(),
        { id: frameA.id, parentId: frameB.id, index: 0 },
        id => doc.nodes[id]?.kind,
        order,
      )).toThrow(PluginApiError)
      expect(() => resolveQueuedInsertChild(doc, [], pageId, frameA.id, frameB.id, 0)).toThrow(PluginApiError)
    })
  })

  describe('colors.ts', () => {
    it('converts #RGB, #RGBA, #RRGGBB, and #RRGGBBAA into display-p3 consistently with color(srgb ...)', () => {
      const fromHex6 = hexToFigmaColor('#ff0000', 'display-p3')
      const fromCss = hexToFigmaColor('color(srgb 1 0 0)', 'display-p3')
      expect(fromHex6.r).toBeCloseTo(fromCss.r, 5)
      expect(fromHex6.g).toBeCloseTo(fromCss.g, 5)
      expect(fromHex6.b).toBeCloseTo(fromCss.b, 5)
      expect(fromHex6.r).toBeLessThan(0.95)

      const fromHex3 = hexToFigmaColor('#f00', 'display-p3')
      expect(fromHex3.r).toBeCloseTo(fromCss.r, 5)
      expect(fromHex3.g).toBeCloseTo(fromCss.g, 5)
      expect(fromHex3.b).toBeCloseTo(fromCss.b, 5)

      const fromHex4 = hexToFigmaColor('#f008', 'srgb')
      expect(fromHex4.r).toBe(1)
      expect(fromHex4.g).toBe(0)
      expect(fromHex4.b).toBe(0)
      expect(fromHex4.a).toBeCloseTo(0x88 / 255, 6)

      const fromHex4P3 = hexToFigmaColor('#f008', 'display-p3')
      expect(fromHex4P3.r).toBeCloseTo(fromCss.r, 5)
      expect(fromHex4P3.a).toBeCloseTo(0x88 / 255, 6)
    })

    it('parses CSS percentage alpha accurately and fails closed on invalid alpha tokens', () => {
      const half = hexToFigmaColor('color(srgb 1 0 0 / 50%)', 'srgb')
      expect(half).toEqual({ r: 1, g: 0, b: 0, a: 0.5 })

      // Invalid alpha must NOT parse as transparent (a: 0)
      const bogus = hexToFigmaColor('color(srgb 1 0 0 / bogus)', 'srgb')
      expect(bogus).toEqual({ r: 0, g: 0, b: 0, a: 1 })
      const barePercent = hexToFigmaColor('color(srgb 1 0 0 / %)', 'srgb')
      expect(barePercent).toEqual({ r: 0, g: 0, b: 0, a: 1 })
    })

    it('clamps figmaTextRunColor opacity into [0, 1] in both srgb and display-p3 spaces', () => {
      expect(figmaTextRunColor('#ff0000', -0.5, 'srgb')).toBe('color(srgb 1 0 0 / 0)')
      expect(figmaTextRunColor('#ff0000', 2.5, 'srgb')).toBe('#ff0000')
      expect(figmaTextRunColor('#ff0000', Number.NaN, 'srgb')).toBe('color(srgb 1 0 0 / 0)')
      expect(figmaTextRunColor('color(display-p3 0.8 0.2 0.1)', -1, 'display-p3')).toBe('color(display-p3 0.8 0.2 0.1 / 0)')
      expect(figmaTextRunColor('color(display-p3 0.8 0.2 0.1)', 5, 'display-p3')).toBe('color(display-p3 0.8 0.2 0.1)')
    })
  })
})
