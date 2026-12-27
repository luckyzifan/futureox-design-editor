import { describe, expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { blank, defaultTextStyle, node } from '../../model'
import { PluginApiError } from './errors'
import {
  figmaComponentPropertyExtension,
  figmaComponentSetExtension,
  figmaFlattenExtension,
} from './figma-plugin-compat'
import {
  colorVariableAlphas,
  effectBindingWrites,
  fillBindingWrites,
  layoutGridBindingWrites,
} from './figma-variable-bind'
import {
  clearSketchTextOverrideBindings,
  handleSketchOverrideHostOp,
  listSketchInstanceOverrides,
  resolveOutermostInstanceOwner,
  sketchInstanceOverrideParams,
} from './sketch-instance-overrides'
import {
  ADAPTED_SKETCH_PALETTES_SCRIPT,
  clearSketchPaletteColors,
  isOriginalSketchPalettesManifest,
  loadSketchPaletteColors,
  SKETCH_PALETTES_MANIFEST_ID,
} from './sketch-palettes'
import {
  applyPluginTextRangeStyle,
  readTextRangeProperty,
  styledTextSegments,
} from './text-segments'

function autoCtx(pageId: string) {
  return { pageId, selection: [] as string[], createdIds: [] as string[] }
}

describe('Issue #8181 (R83-G4): plugin rich-host isolation regressions', () => {
  describe('figma-variable-bind.ts', () => {
    it('treats null boundVariables entries as explicit unbinds and fails closed past 16 paints/effects or 32 grids', () => {
      expect(
        fillBindingWrites(
          [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, boundVariables: { color: null, opacity: null } }],
          { 'fills.0.color': 'v1', 'fills.0.opacity': 'v2' },
        ),
      ).toEqual([
        { path: 'fills.0.color', variableId: null },
        { path: 'fills.0.opacity', variableId: null },
      ])

      expect(
        effectBindingWrites(
          [{ type: 'DROP_SHADOW', boundVariables: { color: null, radius: null } }],
          { 'effects.0.color': 'v1', 'effects.0.radius': 'v2' },
        ),
      ).toEqual([
        { path: 'effects.0.color', variableId: null },
        { path: 'effects.0.radius', variableId: null },
      ])

      expect(
        layoutGridBindingWrites(
          [{ pattern: 'COLUMNS', boundVariables: { sectionSize: null, gutterSize: null } }],
          { 'layoutGrids.0.sectionSize': 'v1', 'layoutGrids.0.gutterSize': 'v2' },
        ),
      ).toEqual([
        { path: 'layoutGrids.0.sectionSize', variableId: null },
        { path: 'layoutGrids.0.gutterSize', variableId: null },
      ])

      const tooManyPaints = Array.from({ length: 17 }, () => ({ type: 'SOLID' }))
      expect(() => fillBindingWrites(tooManyPaints, {})).toThrow(PluginApiError)

      const tooManyEffects = Array.from({ length: 17 }, () => ({ type: 'DROP_SHADOW' }))
      expect(() => effectBindingWrites(tooManyEffects, {})).toThrow(PluginApiError)

      const tooManyGrids = Array.from({ length: 33 }, () => ({ pattern: 'COLUMNS' }))
      expect(() => layoutGridBindingWrites(tooManyGrids, {})).toThrow(PluginApiError)
    })

    it('rejects non-finite RGB channels and preserves unrelated master collection modes alongside root overrides', () => {
      const doc = blank('Variable Modes & Color Alpha')
      doc.designSystem = emptySystem()
      doc.designSystem.collections.colA = { name: 'A', modes: ['a1', 'a2'], defaultMode: 'a1' }
      doc.designSystem.collections.colB = { name: 'B', modes: ['b1', 'b2'], defaultMode: 'b1' }
      doc.designSystem.variables.varB = {
        name: 'Tint',
        collection: 'colB',
        kind: 'color',
        values: { b1: '#ff0000ff', b2: '#ff000033' },
      }
      doc.designSystem.variables.badColor = {
        name: 'Bad',
        collection: 'colA',
        kind: 'color',
        values: { a1: { r: Number.NaN, g: 0, b: 0, a: 0.5 } as unknown as string },
      }

      const master = node('frame', 0, 0, 100, 100)
      master.component = { description: '', variants: {}, properties: {} }
      master.variableModes = { colB: 'b2' }
      doc.nodes[master.id] = master
      doc.pages[0].children.push(master.id)

      const inst = node('frame', 120, 0, 100, 100)
      inst.instance = {
        componentId: master.id,
        overrides: { $root: { variableModes: { colA: 'a2' } } },
        propertyValues: {},
      }
      doc.nodes[inst.id] = inst
      doc.pages[0].children.push(inst.id)

      // Unrelated master collection mode colB='b2' (alpha 0.2) is preserved even though $root overrides colA.
      const alphas = colorVariableAlphas(doc, undefined, 'varB', inst.id, 'srgb')
      expect(alphas).toBeDefined()
      expect(alphas?.defaultAlpha).toBeCloseTo(1, 6)
      expect(alphas?.effectiveAlpha).toBeCloseTo(0.2, 6)

      // Non-finite RGB object value is rejected (returns undefined instead of reading alpha from NaN RGB).
      expect(colorVariableAlphas(doc, undefined, 'badColor', undefined, 'srgb')).toBeUndefined()
    })
  })

  describe('figma-plugin-compat.ts', () => {
    it('validates edit name length/boolean defaultValue, rejects whitespace componentSet IDs, validates flatten index, and prunes prototype refs', () => {
      const doc = blank('Compat Regressions')
      const comp = node('frame', 0, 0, 100, 100)
      comp.component = { description: '', variants: {}, properties: {} }
      doc.nodes[comp.id] = comp
      doc.pages[0].children.push(comp.id)

      const added = figmaComponentPropertyExtension.execute(
        doc,
        { action: 'add', componentId: comp.id, name: 'Visible', propertyType: 'BOOLEAN', defaultValue: true },
        autoCtx(doc.pages[0].id),
      ) as { propertyName: string }

      // edit rejects >128 char names instead of truncating and rejects string "false" for boolean properties.
      expect(() =>
        figmaComponentPropertyExtension.execute(
          doc,
          { action: 'edit', componentId: comp.id, propertyName: added.propertyName, value: { name: 'a'.repeat(129) } },
          autoCtx(doc.pages[0].id),
        ),
      ).toThrow(PluginApiError)

      expect(() =>
        figmaComponentPropertyExtension.execute(
          doc,
          { action: 'edit', componentId: comp.id, propertyName: added.propertyName, value: { defaultValue: 'false' } },
          autoCtx(doc.pages[0].id),
        ),
      ).toThrow(PluginApiError)

      // Whitespace-only component set ID fails closed.
      expect(() =>
        figmaComponentSetExtension.execute(
          doc,
          { id: '   ', parentId: doc.pages[0].id },
          autoCtx(doc.pages[0].id),
        ),
      ).toThrow(PluginApiError)

      // Flatten rejects negative/out-of-bounds/non-integer index and prunes dangling prototype references.
      const n1 = node('rectangle', 0, 0, 40, 40)
      const n2 = node('rectangle', 50, 0, 40, 40)
      const trigger = node('rectangle', 100, 0, 40, 40)
      doc.nodes[n1.id] = n1
      doc.nodes[n2.id] = n2
      doc.nodes[trigger.id] = trigger
      doc.pages[0].children.push(n1.id, n2.id, trigger.id)
      doc.prototype = {
        startNode: n1.id,
        interactions: {
          [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: n1.id }] }],
        },
      }

      for (const badIndex of [-1, 1.5, 99, Number.NaN]) {
        expect(() =>
          figmaFlattenExtension.execute(
            doc,
            { ids: [n1.id, n2.id], parentId: doc.pages[0].id, index: badIndex },
            autoCtx(doc.pages[0].id),
          ),
        ).toThrow(PluginApiError)
      }

      const flattened = figmaFlattenExtension.execute(
        doc,
        { ids: [n1.id, n2.id], parentId: doc.pages[0].id, index: 1 },
        autoCtx(doc.pages[0].id),
      ) as { id: string }
      expect(doc.nodes[flattened.id]).toBeDefined()
      expect(doc.nodes[n1.id]).toBeUndefined()
      expect(doc.prototype.startNode).toBeUndefined()
      expect(doc.prototype.interactions[trigger.id]).toBeUndefined()
    })
  })

  describe('text-segments.ts', () => {
    it('evaluates strikethrough/underline independently, splits overlapping runs, validates offsets symmetrically, ignores zero-length runs, and rejects NaN fontSize', () => {
      const t = node('text', 0, 0, 200, 40)
      t.text = 'HelloWorld'
      t.fontSize = 14
      t.textStyle = { ...defaultTextStyle(), underline: true } as typeof t.textStyle
      t.textRuns = [
        { start: 0, end: 5, fontSize: 20, strikethrough: false },
        { start: 2, end: 5, fontSize: 12 },
        { start: 5, end: 5, fontSize: 99 },
      ]

      const segs = styledTextSegments(t, ['fontSize', 'textDecoration'], 0, 10) as unknown as Array<{
        start: number
        end: number
        fontSize: number
        textDecoration: string
      }>
      // strikethrough: false preserves inherited UNDERLINE.
      expect(segs[0].textDecoration).toBe('UNDERLINE')
      // Overlapping [2,5] run is split cleanly rather than dropped.
      expect(segs.find(s => s.start === 0 && s.end === 2)?.fontSize).toBe(20)
      expect(segs.find(s => s.start === 2 && s.end === 5)?.fontSize).toBe(12)

      // Symmetric range offset validation rejects both (0, undefined) and (undefined, 2).
      expect(() => styledTextSegments(t, ['fontSize'], 0, undefined)).toThrow(PluginApiError)
      expect(() => styledTextSegments(t, ['fontSize'], undefined, 2)).toThrow(PluginApiError)

      // Empty range [5, 5] ignores degenerate zero-length run { start: 5, end: 5, fontSize: 99 }.
      expect(readTextRangeProperty(t, 'fontSize', 5, 5)).toEqual({ mixed: false, value: 14 })

      // applyPluginTextRangeStyle rejects NaN / non-positive fontSize without mutating textRuns.
      const beforeRuns = JSON.stringify(t.textRuns)
      for (const badSize of [Number.NaN, 0, -10, Number.POSITIVE_INFINITY]) {
        expect(() => applyPluginTextRangeStyle(t, 0, 5, { fontSize: badSize })).toThrow(PluginApiError)
      }
      expect(JSON.stringify(t.textRuns)).toBe(beforeRuns)
    })
  })

  describe('sketch-instance-overrides.ts', () => {
    it('blocks locked Symbol Source edits, enumerates nested SymbolInstance overrides, clears variantTargets bindings, rejects empty IDs, and fails closed on owner cycles', () => {
      const doc = blank('Sketch Overrides Regressions')

      // 1. Cyclic instanceOrigin.owner returns undefined instead of an arbitrary node.
      const cycA = node('frame', 0, 0, 50, 50)
      const cycB = node('frame', 0, 0, 50, 50)
      cycA.instance = { componentId: 'missing', overrides: {}, propertyValues: {} }
      cycB.instance = { componentId: 'missing', overrides: {}, propertyValues: {} }
      cycA.instanceOrigin = { owner: cycB.id, source: 's1', key: 'k1' }
      cycB.instanceOrigin = { owner: cycA.id, source: 's2', key: 'k2' }
      doc.nodes[cycA.id] = cycA
      doc.nodes[cycB.id] = cycB
      expect(resolveOutermostInstanceOwner(doc, cycA.id)).toBeUndefined()

      // 2. Empty/whitespace IDs fail closed.
      expect(() => sketchInstanceOverrideParams({ id: '', overrideId: 'ov', value: 'x' })).toThrow(PluginApiError)
      expect(() => sketchInstanceOverrideParams({ id: '   ', overrideId: 'ov', value: 'x' })).toThrow(PluginApiError)
      expect(() => sketchInstanceOverrideParams({ id: 'n1', overrideId: '', value: 'x' })).toThrow(PluginApiError)
      expect(() => sketchInstanceOverrideParams({ id: 'n1', overrideId: '   ', value: 'x' })).toThrow(PluginApiError)

      // 3. Locked Symbol Source fails closed in handleSketchOverrideHostOp.
      const lockedSource = node('frame', 0, 0, 100, 40)
      lockedSource.locked = true
      lockedSource.component = { description: '', variants: {}, properties: {} }
      const lockedText = node('text', 0, 0, 80, 20)
      lockedText.text = 'Label'
      lockedSource.children.push(lockedText.id)
      doc.nodes[lockedSource.id] = lockedSource
      doc.nodes[lockedText.id] = lockedText
      doc.pages[0].children.push(lockedSource.id)

      const queued: unknown[] = []
      expect(() =>
        handleSketchOverrideHostOp(
          'writeSketchSourceOverrideEditable',
          { id: lockedSource.id, overrideId: `${lockedText.id}_stringValue`, editable: false },
          {
            sketchCompatibility: true,
            stagedView: () => ({ document: doc, pageId: doc.pages[0].id, selection: [] }),
            requireDesignWrite: () => undefined,
            queueSourceOverride: op => queued.push(op),
            queueInstanceOverride: op => queued.push(op),
          },
        ),
      ).toThrow(PluginApiError)
      expect(queued).toHaveLength(0)

      // 4. Nested SymbolInstance enumerates descendant overrides whose instanceOrigin.owner is the outermost instance.
      const innerSource = node('frame', 0, 0, 80, 30)
      innerSource.component = { description: '', variants: {}, properties: {} }
      const innerLabel = node('text', 0, 0, 60, 20)
      innerLabel.text = 'Inner'
      innerSource.children.push(innerLabel.id)
      doc.nodes[innerSource.id] = innerSource
      doc.nodes[innerLabel.id] = innerLabel
      doc.pages[0].children.push(innerSource.id)

      const outerSource = node('frame', 0, 0, 120, 40)
      outerSource.component = { description: '', variants: {}, properties: {} }
      const nestedInSource = node('frame', 0, 0, 80, 30)
      nestedInSource.instance = { componentId: innerSource.id, overrides: {}, propertyValues: {} }
      outerSource.children.push(nestedInSource.id)
      doc.nodes[outerSource.id] = outerSource
      doc.nodes[nestedInSource.id] = nestedInSource
      doc.pages[0].children.push(outerSource.id)

      const outerInst = node('frame', 200, 0, 120, 40)
      outerInst.instance = { componentId: outerSource.id, overrides: {}, propertyValues: {} }
      const nestedInst = node('frame', 0, 0, 80, 30)
      nestedInst.instance = { componentId: innerSource.id, overrides: {}, propertyValues: {} }
      nestedInst.instanceOrigin = { owner: outerInst.id, source: nestedInSource.id, key: `${nestedInSource.id}` }
      const nestedText = node('text', 0, 0, 60, 20)
      nestedText.text = 'Inner'
      nestedText.instanceOrigin = {
        owner: outerInst.id,
        source: innerLabel.id,
        key: `${nestedInSource.id}/${innerLabel.id}`,
      }
      nestedInst.children.push(nestedText.id)
      outerInst.children.push(nestedInst.id)
      doc.nodes[outerInst.id] = outerInst
      doc.nodes[nestedInst.id] = nestedInst
      doc.nodes[nestedText.id] = nestedText
      doc.pages[0].children.push(outerInst.id)

      const nestedRows = listSketchInstanceOverrides(doc, nestedInst.id)
      expect(nestedRows.some(r => r.property === 'stringValue' && r.childNodeId === nestedText.id)).toBe(true)

      // 5. clearSketchTextOverrideBindings clears variantTargets-matched bindings on ComponentSet variant instances.
      const variantSet = node('section', 0, 100, 200, 100)
      variantSet.componentSet = true
      const variantComp = node('frame', 0, 0, 80, 30)
      variantComp.component = { description: '', variants: {}, properties: {} }
      const variantText = node('text', 0, 0, 60, 20)
      variantText.text = 'Go'
      variantComp.children.push(variantText.id)
      variantSet.children.push(variantComp.id)
      variantSet.componentSetProperties = {
        p_cta: {
          name: 'CTA',
          kind: 'text',
          targetKey: 'otherKey',
          defaultValue: 'Go',
          variantTargets: { [variantComp.id]: [variantText.id] },
        },
      }
      const varInst = node('frame', 250, 100, 80, 30)
      varInst.instance = { componentId: variantComp.id, overrides: {}, propertyValues: { p_cta: 'Bound' } }
      varInst.bindings = { 'componentOverrides.p_cta': 'var_cta' }
      const varInstText = node('text', 0, 0, 60, 20)
      varInstText.text = 'Bound'
      varInstText.instanceOrigin = { owner: varInst.id, source: variantText.id, key: variantText.id }
      varInst.children.push(varInstText.id)
      doc.nodes[variantSet.id] = variantSet
      doc.nodes[variantComp.id] = variantComp
      doc.nodes[variantText.id] = variantText
      doc.nodes[varInst.id] = varInst
      doc.nodes[varInstText.id] = varInstText
      doc.pages[0].children.push(variantSet.id, varInst.id)

      clearSketchTextOverrideBindings(doc, varInstText.id)
      expect(varInst.bindings?.['componentOverrides.p_cta']).toBeUndefined()
    })
  })

  describe('sketch-palettes.ts', () => {
    it('requires exact manifest command set, enforces cumulative swatch quota, rolls back partial clears atomically, and strictly parses compatibleVersion', () => {
      // 1. Exact manifest command set equality (reject extra command or duplicate commands).
      const validManifest = {
        identifier: SKETCH_PALETTES_MANIFEST_ID,
        commands: [
          { identifier: 'loadPalette' },
          { identifier: 'savePalette' },
          { identifier: 'clearPalette' },
        ],
      }
      expect(isOriginalSketchPalettesManifest(validManifest)).toBe(true)
      expect(
        isOriginalSketchPalettesManifest({
          ...validManifest,
          commands: [...validManifest.commands, { identifier: 'exfilCommand' }],
        }),
      ).toBe(false)
      expect(
        isOriginalSketchPalettesManifest({
          ...validManifest,
          commands: [
            { identifier: 'loadPalette' },
            { identifier: 'loadPalette' },
            { identifier: 'savePalette' },
          ],
        }),
      ).toBe(false)

      // 2. Cumulative collection swatch cap across repeated loads.
      const doc = blank('Palette Quota')
      const batch600 = Array.from({ length: 600 }, (_, i) => ({
        name: `C${i}`,
        red: 0.2,
        green: 0.4,
        blue: 0.6,
        alpha: 1,
      }))
      expect(loadSketchPaletteColors(doc, batch600)).toBe(600)
      expect(() => loadSketchPaletteColors(doc, batch600)).toThrow(PluginApiError)
      expect(Object.keys(doc.designSystem?.variables ?? {})).toHaveLength(600)

      // 3. Atomic rollback on partial clear failure.
      const atomicDoc = blank('Palette Atomic Clear')
      loadSketchPaletteColors(atomicDoc, [
        { name: 'One', red: 1, green: 0, blue: 0, alpha: 1 },
        { name: 'Two', red: 0, green: 1, blue: 0, alpha: 1 },
      ])
      const realVars = atomicDoc.designSystem?.variables
      expect(realVars).toBeDefined()
      if (atomicDoc.designSystem && realVars) {
        let deletions = 0
        atomicDoc.designSystem.variables = new Proxy(realVars, {
          deleteProperty(target, prop) {
            deletions += 1
            if (deletions === 2) throw new Error('simulated midway failure')
            return Reflect.deleteProperty(target, prop)
          },
        })
      }
      expect(() => clearSketchPaletteColors(atomicDoc)).toThrow(PluginApiError)
      expect(Object.keys(atomicDoc.designSystem?.variables ?? {})).toHaveLength(2)

      // 4. Strict compatibleVersion parsing in ADAPTED_SKETCH_PALETTES_SCRIPT.
      const runLoad = (payload: Record<string, unknown>) => {
        const added: unknown[] = []
        const mod: { exports: Record<string, unknown> } = { exports: {} }
        const fakeRequire = (name: string) => {
          if (name === 'futureox/palette') {
            return {
              openFile: () => ({ cancelled: false, text: JSON.stringify(payload) }),
              addDocumentColors: (colors: unknown[]) => {
                added.push(...colors)
              },
            }
          }
          if (name === 'sketch/ui') return { message: () => undefined }
          throw new Error(`unexpected require ${name}`)
        }
        const factory = new Function('require', 'module', 'exports', ADAPTED_SKETCH_PALETTES_SCRIPT) as (
          req: typeof fakeRequire,
          m: typeof mod,
          e: Record<string, unknown>,
        ) => void
        factory(fakeRequire, mod, mod.exports)
        const load = mod.exports.loadPalette as () => void
        load()
        return added
      }

      const oneColor = [{ red: 1, green: 0, blue: 0, alpha: 1 }]
      for (const badCompat of [true, false, [], {}, '   ', '-5', -5, 0, '0', '1.4.0', 'abc']) {
        expect(() => runLoad({ compatibleVersion: badCompat, colors: oneColor })).toThrow(/invalid_value/)
      }
      expect(() => runLoad({ compatibleVersion: '3.0', colors: oneColor })).toThrow(/unsupported_api/)
      expect(runLoad({ compatibleVersion: '1.4', colors: oneColor })).toHaveLength(1)
      expect(runLoad({ compatibleVersion: 2.22, colors: oneColor })).toHaveLength(1)
    })
  })
})
