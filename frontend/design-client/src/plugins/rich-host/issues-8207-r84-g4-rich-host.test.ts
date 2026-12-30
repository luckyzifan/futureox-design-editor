import { describe, expect, it } from 'vitest'
import { blank, defaultTextStyle, node, paint, stroke, type DesignDocument, type Paint } from '../../model'
import { resourceLimits } from '../../resource-budget'
import { PluginApiError } from './errors'
import {
  figmaPluginExportSettingsExtension,
  parseFigmaExportSettings,
} from './figma-export-settings'
import {
  mapEffects,
  mapFills,
  preserveExplicitGradientNoops,
  toFigmaEffects,
  toFigmaFills,
} from './figma-paints'
import {
  appendPluginRemoveOps,
  figmaPluginGroupExtension,
  runFigmaPluginGroupOp,
} from './figma-plugin-group'
import {
  assertPluginBundle,
  parsePluginManifest,
} from './manifest'
import {
  sketchBorderOptionsView,
  sketchStylePatchExtension,
} from './sketch-style-bridge'

const BASE_MANIFEST = {
  name: 'Rich Host Probe',
  id: 'qa.r84.probe',
  api: '1.0.0',
  main: 'code.js',
  editorType: ['figma'],
} as const

describe('Issue #8207 (R84-G4): Figma & Sketch plugin rich-host isolation', () => {
  describe('1. manifest.ts', () => {
    it('enforces 1-to-1 manifest.ui and bundle.ui correspondence in assertPluginBundle', () => {
      const withUi = parsePluginManifest({ ...BASE_MANIFEST, ui: 'ui.html' })
      expect(() =>
        assertPluginBundle({ manifest: withUi, main: 'figma.closePlugin()', ui: null }),
      ).toThrow(PluginApiError)
      expect(() =>
        assertPluginBundle({ manifest: withUi, main: 'figma.closePlugin()', ui: '<div>ok</div>' }),
      ).not.toThrow()

      const withoutUi = parsePluginManifest(BASE_MANIFEST)
      expect(() =>
        assertPluginBundle({ manifest: withoutUi, main: 'figma.closePlugin()', ui: '<div>rogue</div>' }),
      ).toThrow(PluginApiError)
      expect(() =>
        assertPluginBundle({ manifest: withoutUi, main: 'figma.closePlugin()', ui: null }),
      ).not.toThrow()
    })

    it('rejects duplicate commands and prototype keys in relaunchButtons, and validates/deduplicates permissions', () => {
      expect(() =>
        parsePluginManifest({
          ...BASE_MANIFEST,
          relaunchButtons: [
            { command: 'open', name: 'Open' },
            { command: 'open', name: 'Open Again' },
          ],
        }),
      ).toThrow(/repeat/i)

      expect(() =>
        parsePluginManifest({
          ...BASE_MANIFEST,
          relaunchButtons: [{ command: '__proto__', name: 'Proto' }],
        }),
      ).toThrow(/reserved/i)

      expect(() =>
        parsePluginManifest({
          ...BASE_MANIFEST,
          permissions: ['currentuser\u0000\u202e'],
        }),
      ).toThrow(/control characters/i)

      expect(() =>
        parsePluginManifest({
          ...BASE_MANIFEST,
          permissions: ['__proto__'],
        }),
      ).toThrow(/reserved/i)

      const deduped = parsePluginManifest({
        ...BASE_MANIFEST,
        permissions: ['currentuser', 'currentuser', 'teamlibrary'],
      })
      expect(deduped.permissionsIgnored).toEqual(['currentuser', 'teamlibrary'])
    })

    it('validates codegenPreferences capability/prototype keys/default options and menu commandless/nameless entries', () => {
      expect(() =>
        parsePluginManifest({
          ...BASE_MANIFEST,
          codegenPreferences: [{ itemType: 'action', propertyName: 'run', label: 'Run' }],
        }),
      ).toThrow(/codegen capability/i)

      const codegenBase = {
        ...BASE_MANIFEST,
        editorType: ['dev'],
        capabilities: ['codegen'],
        codegenLanguages: [{ label: 'CSS', value: 'css' }],
      }
      expect(() =>
        parsePluginManifest({
          ...codegenBase,
          codegenPreferences: [{ itemType: 'action', propertyName: '__proto__', label: 'Bad' }],
        }),
      ).toThrow(/reserved/i)

      expect(() =>
        parsePluginManifest({
          ...codegenBase,
          codegenPreferences: [{
            itemType: 'select',
            propertyName: 'fmt',
            label: 'Format',
            options: [
              { label: 'A', value: 'a', isDefault: true },
              { label: 'B', value: 'b', isDefault: true },
            ],
          }],
        }),
      ).toThrow(/at most one default/i)

      expect(() =>
        parsePluginManifest({ ...BASE_MANIFEST, menu: [{ name: 'Orphan' }] }),
      ).toThrow(/command/i)
      expect(() =>
        parsePluginManifest({ ...BASE_MANIFEST, menu: [{}] }),
      ).toThrow(/command/i)
      expect(() =>
        parsePluginManifest({ ...BASE_MANIFEST, menu: [{ menu: [{ name: 'Sub', command: 'sub' }] }] }),
      ).toThrow(/menu name/i)
    })

    it('accepts .js in object-map manifest.ui and blocks spoofing host-generated local.plugin: ids', () => {
      const mapped = parsePluginManifest({ ...BASE_MANIFEST, ui: { main: 'dist/ui.js', panel: 'dist/panel.html' } })
      expect(mapped.uiFiles).toEqual({ main: 'dist/ui.js', panel: 'dist/panel.html' })
      expect(mapped.ui).toBe('dist/ui.js')

      expect(() => parsePluginManifest({ ...BASE_MANIFEST, id: 'local.plugin:spoofed' })).toThrow(/reserved/i)
      expect(() => parsePluginManifest({ ...BASE_MANIFEST, id: 'LOCAL.PLUGIN:spoofed' })).toThrow(/reserved/i)
      const generated = parsePluginManifest({ name: 'Anonymous', api: '1.0.0', main: 'code.js' })
      expect(generated.id.startsWith('local.plugin:')).toBe(true)
    })
  })

  describe('2. sketch-style-bridge.ts', () => {
    const ctx = { pageId: '', selection: [], createdIds: [] }

    it('uses Object.hasOwn for node lookup, validates corners kind & atomicity, and rejects fractional AppKit weights', () => {
      const doc = blank('Sketch Style Isolation')
      const rect = node('rectangle', 0, 0, 100, 60)
      rect.radii = [2, 2, 2, 2]
      rect.smoothing = 0.2
      const txt = node('text', 0, 80, 120, 30)
      txt.text = 'Hello'
      txt.textStyle = { ...defaultTextStyle(), weight: 400, verticalAlign: 'top' }
      txt.textRuns = [{ start: 0, end: 5, weight: 700 }]
      const emptyTxt = node('text', 0, 120, 120, 30)
      emptyTxt.text = ''
      doc.nodes = { [rect.id]: rect, [txt.id]: txt, [emptyTxt.id]: emptyTxt }
      doc.pages[0].children = [rect.id, txt.id, emptyTxt.id]

      // Prototype key fails closed with not_found.
      try {
        sketchStylePatchExtension.execute(doc, { id: 'toString', action: 'corners', radii: [4, 4, 4, 4] }, ctx)
        expect.unreachable('prototype id must throw not_found')
      } catch (err) {
        expect(err).toBeInstanceOf(PluginApiError)
        expect((err as PluginApiError).code).toBe('not_found')
      }

      // corners must reject non-rectangular nodes (text).
      expect(() =>
        sketchStylePatchExtension.execute(doc, { id: txt.id, action: 'corners', radii: [8, 8, 8, 8] }, ctx),
      ).toThrow(/rectangle, frame, or section/i)
      expect(txt.radii).toEqual([0, 0, 0, 0])

      // corners must be atomic: invalid style must not leave mutated radii/smoothing behind.
      expect(() =>
        sketchStylePatchExtension.execute(doc, {
          id: rect.id,
          action: 'corners',
          radii: [12, 12, 12, 12],
          smoothing: 0.9,
          style: 'UnsupportedStyle',
        }, ctx),
      ).toThrow(/not available/i)
      expect(rect.radii).toEqual([2, 2, 2, 2])
      expect(rect.smoothing).toBe(0.2)

      // textStyle must be atomic: invalid verticalAlignment must not strip textRuns[].weight.
      expect(() =>
        sketchStylePatchExtension.execute(doc, {
          id: txt.id,
          action: 'textStyle',
          patch: { fontWeight: 9, verticalAlignment: 'diagonal' },
        }, ctx),
      ).toThrow(/verticalAlignment/i)
      expect(txt.textStyle?.weight).toBe(400)
      expect(txt.textRuns).toEqual([{ start: 0, end: 5, weight: 700 }])

      // Fractional AppKit weight 5.5 must fail closed instead of mapping to CSS weight 6.
      expect(() =>
        sketchStylePatchExtension.execute(doc, {
          id: txt.id,
          action: 'textStyle',
          patch: { fontWeight: 5.5 },
        }, ctx),
      ).toThrow(/fontWeight/i)
      expect(() =>
        sketchStylePatchExtension.execute(doc, {
          id: txt.id,
          action: 'textStyle',
          patch: { fontWeight: '5.5' },
        }, ctx),
      ).toThrow(/fontWeight/i)

      // Empty text cannot silently drop enabled textUnderline/textStrikethrough.
      const beforeSchema = doc.schemaVersion
      expect(() =>
        sketchStylePatchExtension.execute(doc, {
          id: emptyTxt.id,
          action: 'textStyle',
          patch: { textUnderline: 'single' },
        }, ctx),
      ).toThrow(/empty text/i)
      expect(doc.schemaVersion).toBe(beforeSchema)
    })

    it('rejects trailing borderPositions beyond strokes.length and preserves startMarker in borderOptions prefs', () => {
      const doc = blank('Border Options')
      const rect = node('rectangle', 0, 0, 100, 60)
      rect.strokes = [stroke('#000000', 2)]
      const noStrokeRect = node('rectangle', 120, 0, 100, 60)
      noStrokeRect.strokes = []
      doc.nodes = { [rect.id]: rect, [noStrokeRect.id]: noStrokeRect }
      doc.pages[0].children = [rect.id, noStrokeRect.id]

      expect(() =>
        sketchStylePatchExtension.execute(doc, {
          id: rect.id,
          action: 'borderPositions',
          positions: ['Inside', 'InvalidTrailing'],
        }, ctx),
      ).toThrow(/exceed/i)
      expect(rect.strokes[0].align).toBe('center')

      const res = sketchStylePatchExtension.execute(doc, {
        id: noStrokeRect.id,
        action: 'borderOptions',
        options: { startArrowhead: 'OpenArrow', endArrowhead: 'FilledArrow' },
      }, ctx) as { prefs: { startMarker?: string; endMarker?: string } }
      expect(res.prefs.startMarker).toBe('arrow')
      expect(res.prefs.endMarker).toBe('triangle')
      expect(sketchBorderOptionsView(undefined, res.prefs as never)).toMatchObject({
        startArrowhead: 'OpenArrow',
        endArrowhead: 'FilledArrow',
      })
    })
  })

  describe('3. figma-plugin-group.ts', () => {
    it('rejects control/whitespace group ids, preserves pre-removal slot parity, and prunes deleted descendants in appendPluginRemoveOps', () => {
      const doc = blank('Group Isolation')
      const a = node('rectangle', 0, 0, 20, 20)
      const b = node('rectangle', 30, 0, 20, 20)
      const c = node('rectangle', 60, 0, 20, 20)
      const d = node('rectangle', 90, 0, 20, 20)
      doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c, [d.id]: d }
      doc.pages[0].children = [a.id, b.id, c.id, d.id]
      const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] }

      expect(() =>
        figmaPluginGroupExtension.execute(doc, {
          ids: [a.id, b.id],
          parentId: doc.pages[0].id,
          id: 'bad\nid\x07',
        }, ctx),
      ).toThrow(PluginApiError)
      expect(Object.keys(doc.nodes)).not.toContain('bad\nid\x07')

      expect(() =>
        figmaPluginGroupExtension.execute(doc, {
          ids: [a.id, b.id],
          parentId: doc.pages[0].id,
          id: 'bad id',
        }, ctx),
      ).toThrow(PluginApiError)

      // Slot parity: pre-removal index=3 in [a, b, c, d] places group before d -> [c, grp, d],
      // identical between figmaPluginGroupExtension and runFigmaPluginGroupOp.
      const docCopy = structuredClone(doc)
      figmaPluginGroupExtension.execute(docCopy, {
        ids: [a.id, b.id],
        parentId: docCopy.pages[0].id,
        id: 'grp-valid',
        index: 3,
      }, ctx)
      expect(docCopy.pages[0].children).toEqual([c.id, 'grp-valid', d.id])

      let batchOps: Array<{ method: string; params?: Record<string, unknown> }> = []
      runFigmaPluginGroupOp(
        { ids: [a.id, b.id], parentId: doc.pages[0].id, index: 3 },
        {
          doc: () => doc,
          ids: v => v as string[],
          batch: ops => { batchOps = ops; return { id: 'grp-op' } },
          resultId: () => 'grp-op',
        },
      )
      expect(batchOps).toEqual([
        { method: 'node.group', params: { ids: [a.id, b.id], id: expect.any(String) } },
        { method: 'node.move', params: { ids: [expect.any(String)], parentId: doc.pages[0].id, index: 1, preserveWorld: false } },
      ])

      // Removing a group must prune descendants so removing a child next does not emit a duplicate group delete.
      const gDoc = blank('Remove Prune')
      const g1 = node('group', 0, 0, 50, 50)
      const c1 = node('rectangle', 5, 5, 20, 20)
      g1.children = [c1.id]
      gDoc.nodes = { [g1.id]: g1, [c1.id]: c1 }
      gDoc.pages[0].children = [g1.id]

      const ops: Array<{ method: string; params?: Record<string, unknown> }> = []
      const parentById = new Map<string, string>([
        [g1.id, gDoc.pages[0].id],
        [c1.id, g1.id],
      ])
      const groupRemaining = new Map<string, Set<string>>()
      const kindOf = (id: string) => gDoc.nodes[id]?.kind

      appendPluginRemoveOps(ops, gDoc, parentById, groupRemaining, g1.id, kindOf)
      appendPluginRemoveOps(ops, gDoc, parentById, groupRemaining, c1.id, kindOf)
      const g1Deletes = ops.filter(op => op.method === 'node.delete' && (op.params?.ids as string[])?.includes(g1.id))
      expect(g1Deletes).toHaveLength(1)
      expect(parentById.has(c1.id)).toBe(false)
    })
  })

  describe('4. figma-export-settings.ts', () => {
    it('fails closed on missing format, conflicting scale+size, nested instance children, and uses dynamic schema limits', () => {
      expect(() => parseFigmaExportSettings([{}])).toThrow(PluginApiError)

      const schema = figmaPluginExportSettingsExtension.inputSchema as {
        properties: { rows: { maxItems: number } }
      }
      expect(schema.properties.rows.maxItems).toBe(resourceLimits().maxNodeExportSettings)

      const doc = blank('Export Settings Guard')
      const rect = node('rectangle', 0, 0, 80, 40)
      const comp = node('frame', 0, 0, 80, 40)
      comp.component = { variants: {}, properties: {} }
      const inst = node('frame', 100, 0, 80, 40)
      inst.instance = { componentId: comp.id, propertyValues: {}, overrides: {} }
      const slotChild = node('rectangle', 10, 10, 30, 20)
      inst.children = [slotChild.id]
      doc.nodes = { [rect.id]: rect, [comp.id]: comp, [inst.id]: inst, [slotChild.id]: slotChild }
      doc.pages[0].children = [rect.id, comp.id, inst.id]
      const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] }

      // Conflicting non-zero scale and size must be rejected.
      expect(() =>
        figmaPluginExportSettingsExtension.execute(doc, {
          id: rect.id,
          rows: [{ format: 'png', scale: 4, size: { unit: 'w', value: 200 }, suffix: '' }],
        }, ctx),
      ).toThrow(/scale and size/i)
      expect(rect.exportSettings).toBeUndefined()

      // Child nested inside an instance (without instanceOrigin) must be blocked.
      try {
        figmaPluginExportSettingsExtension.execute(doc, {
          id: slotChild.id,
          rows: [{ format: 'png', scale: 1, suffix: '' }],
        }, ctx)
        expect.unreachable('nested instance child must reject exportSettings mutation')
      } catch (err) {
        expect(err).toBeInstanceOf(PluginApiError)
        expect((err as PluginApiError).code).toBe('instance_structure')
      }
      expect(slotChild.exportSettings).toBeUndefined()

      // The instance root itself remains editable.
      expect(() =>
        figmaPluginExportSettingsExtension.execute(doc, {
          id: inst.id,
          rows: [{ format: 'png', scale: 2, suffix: '@2x' }],
        }, ctx),
      ).not.toThrow()
      expect(inst.exportSettings).toHaveLength(1)
    })
  })

  describe('5. figma-paints.ts', () => {
    it('maps NOISE PASS_THROUGH to normal, rejects oversized transform matrices, detects stop unbind, and hashes img:// URIs', () => {
      const effects = mapEffects([{ type: 'NOISE', noiseType: 'MONOTONE', density: 0.5, blendMode: 'PASS_THROUGH' }])
      expect(effects[0].blend).toBe('normal')
      expect(toFigmaEffects(effects)[0]).toMatchObject({ type: 'NOISE', blendMode: 'NORMAL' })

      // Oversized 2x5 gradientTransform rejected.
      expect(() =>
        mapFills([{
          type: 'GRADIENT_LINEAR',
          gradientTransform: [[1, 0, 0, 9, 9], [0, 1, 0, 9, 9]],
          gradientStops: [
            { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
            { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
          ],
        }]),
      ).toThrow(/2×3/)

      // preserveExplicitGradientNoops must NOT return origin unchanged when incoming stop drops boundVariables.
      const prevGrad: Paint = {
        ...paint('#ff0000', 'linear'),
        transform: [1, 0, 0, 1, 0, 0],
        stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      }
      const nextGrad: Paint = { ...prevGrad, id: 'fresh-grad-id' }
      const rawWithoutStopBinding = [{
        type: 'GRADIENT_LINEAR',
        opacity: 1,
        visible: true,
        blendMode: 'NORMAL',
        gradientTransform: [[1, 0, 0], [0, 1, 0]],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
          { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
        ],
      }]
      const bindings = { 'fills.0.stops.0.color': 'var-red' }
      const unboundResult = preserveExplicitGradientNoops(rawWithoutStopBinding, [nextGrad], [prevGrad], 'srgb', bindings)
      expect(unboundResult[0].id).toBe('fresh-grad-id')

      // Still preserves origin when stop boundVariables match live bindings.
      const rawWithStopBinding = [{
        ...rawWithoutStopBinding[0],
        gradientStops: [
          { position: 0, color: { r: 1, g: 0, b: 0, a: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'var-red' } } },
          { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
        ],
      }]
      const keptResult = preserveExplicitGradientNoops(rawWithStopBinding, [nextGrad], [prevGrad], 'srgb', bindings)
      expect(keptResult[0].id).toBe(prevGrad.id)

      // Local img:// URI emits a deterministic non-null imageHash while remote https:// stays null.
      const imgPaintA: Paint = { ...paint('#ffffff', 'image'), image: 'img://local-asset-1' }
      const imgPaintB: Paint = { ...paint('#ffffff', 'image'), image: 'img://local-asset-2' }
      const remotePaint: Paint = { ...paint('#ffffff', 'image'), image: 'https://example.com/x.png' }
      const urls = new Map<string, string>()
      const mappedA = toFigmaFills([imgPaintA], undefined, urls)[0] as { imageHash: string | null }
      const mappedARepeat = toFigmaFills([imgPaintA], undefined, urls)[0] as { imageHash: string | null }
      const mappedB = toFigmaFills([imgPaintB], undefined, urls)[0] as { imageHash: string | null }
      const mappedRemote = toFigmaFills([remotePaint], undefined, urls)[0] as { imageHash: string | null }

      expect(mappedA.imageHash).toMatch(/^[0-9a-f]{40}$/)
      expect(mappedARepeat.imageHash).toBe(mappedA.imageHash)
      expect(mappedB.imageHash).toMatch(/^[0-9a-f]{40}$/)
      expect(mappedB.imageHash).not.toBe(mappedA.imageHash)
      expect(mappedRemote.imageHash).toBeNull()
    })
  })
})
