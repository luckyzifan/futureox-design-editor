import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import {
  initialPrototype,
  prototypeDocument,
  prototypeEvent,
  type PrototypeAction,
} from './prototype'
import { validateLogicActions } from './prototype-logic'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'
import { exportLibraryTokens, exportLibraryTokensCss } from './library-token-export'
import { sourceNodeEdit, sourceSceneEdits } from './source-scene-patch'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function extendedCollectionFixture() {
  const doc = blank('Extended Variables #7270')
  doc.schemaVersion = 39
  const btn = node('frame', 0, 0, 120, 44)
  doc.nodes[btn.id] = btn
  doc.pages[0].children = [btn.id]
  const system = (doc.designSystem = emptySystem())
  system.collections.base = {
    name: 'Base',
    modes: ['Value', 'Dark'],
    defaultMode: 'Value',
  }
  system.collections.brand = {
    name: 'Brand',
    modes: ['Value', 'Dark', 'BrandHighContrast'],
    defaultMode: 'Value',
    extendsCollectionId: 'base',
  }
  system.collections.sub = {
    name: 'SubBrand',
    modes: ['Value', 'SubOnly'],
    defaultMode: 'Value',
    extendsCollectionId: 'brand',
  }
  system.collections.other = {
    name: 'Other',
    modes: ['Value', 'OtherOnly'],
    defaultMode: 'Value',
  }
  system.activeModes = {
    base: 'Value',
    brand: 'Value',
    sub: 'Value',
    other: 'Value',
  }
  system.variables.accent = {
    name: 'Color/Accent',
    collection: 'base',
    kind: 'color',
    values: { Value: '#112233', Dark: '#223344' },
  }
  system.variables.count = {
    name: 'Count',
    collection: 'base',
    kind: 'number',
    values: { Value: 1, Dark: 2 },
  }
  system.variables.brandOnly = {
    name: 'BrandOnly',
    collection: 'brand',
    kind: 'color',
    values: { Value: '#abcdef', Dark: '#123456', BrandHighContrast: '#ffffff' },
  }
  return { doc, btn, system }
}

describe('#7270 Extended Variable Collections × Prototype & DTCG Tokens', () => {
  test('accepts set-variable targeting extended-collection-exclusive modes and executes them at runtime', () => {
    const { doc, btn } = extendedCollectionFixture()
    const actions: PrototypeAction[] = [
      {
        kind: 'set-variable',
        targetVariable: 'accent',
        targetVariableSetId: 'brand',
        targetVariableModeId: 'BrandHighContrast',
        value: '#ff0000',
      },
      {
        kind: 'set-variable',
        target: 'count',
        targetVariableSetKey: 'sub',
        targetVariableData: { modeId: 'SubOnly' },
        expression: { kind: 'literal', value: 42 },
      },
    ]
    expect(() => validateLogicActions(doc, actions)).not.toThrow()
    doc.prototype = {
      startNode: btn.id,
      interactions: { [btn.id]: [{ trigger: 'click', actions }] },
    }
    expect(() => validateDocument(doc)).not.toThrow()

    const next = prototypeEvent(doc, initialPrototype(doc), btn.id, 'click')
    expect(next.collectionModeValues?.accent?.brand?.BrandHighContrast).toBe('#ff0000')
    expect(next.collectionModeValues?.count?.sub?.SubOnly).toBe(42)

    const live = prototypeDocument(doc, next)
    expect(live.designSystem?.collections.brand.overrides?.accent?.BrandHighContrast).toBe('#ff0000')
    expect(live.designSystem?.collections.sub.overrides?.count?.SubOnly).toBe(42)
  })

  test('fails closed on unrelated, nonexistent, backwards-inherited, or unknown modes in extended set-variable', () => {
    const { doc, btn } = extendedCollectionFixture()
    const invalidActions: PrototypeAction[] = [
      // Extended-only mode without targetVariableSetId
      { kind: 'set-variable', targetVariable: 'accent', targetVariableModeId: 'BrandHighContrast', value: '#ff0000' },
      // Unknown mode on valid extended collection
      { kind: 'set-variable', targetVariable: 'accent', targetVariableSetId: 'brand', targetVariableModeId: 'Missing', value: '#ff0000' },
      // Mode present on base but absent from extended collection `sub`
      { kind: 'set-variable', targetVariable: 'accent', targetVariableSetId: 'sub', targetVariableModeId: 'Dark', value: '#ff0000' },
      // Unrelated collection with its own exclusive mode
      { kind: 'set-variable', targetVariable: 'accent', targetVariableSetId: 'other', targetVariableModeId: 'OtherOnly', value: '#ff0000' },
      // Unrelated collection sharing mode name "Value"
      { kind: 'set-variable', targetVariable: 'accent', targetVariableSetId: 'other', targetVariableModeId: 'Value', value: '#ff0000' },
      // Nonexistent collection
      { kind: 'set-variable', targetVariable: 'accent', targetVariableSetId: 'ghost', targetVariableModeId: 'Value', value: '#ff0000' },
      // Parent collection targeted for child-owned variable
      { kind: 'set-variable', targetVariable: 'brandOnly', targetVariableSetId: 'base', targetVariableModeId: 'Value', value: '#ff0000' },
    ]
    for (const action of invalidActions) {
      expect(() => validateLogicActions(doc, [action])).toThrow('Unknown prototype variable mode')
      const badDoc: DesignDocument = structuredClone(doc)
      badDoc.prototype = {
        startNode: btn.id,
        interactions: { [btn.id]: [{ trigger: 'click', actions: [action] }] },
      }
      expect(() => prototypeEvent(badDoc, initialPrototype(badDoc), btn.id, 'click')).toThrow()
    }
  })

  test('preserves DTCG dimension, duration, and cubicBezier metadata on extended collection overrides across roundtrips', () => {
    const { doc } = extendedCollectionFixture()
    importVariableModeTokens(
      doc,
      'base',
      JSON.stringify({
        space: { md: { $type: 'dimension', $value: { value: 1, unit: 'rem' } } },
        motion: {
          fast: { $type: 'duration', $value: { value: 0.15, unit: 's' } },
          ease: { $type: 'cubicBezier', $value: [0.2, 0, 0.8, 1] },
        },
      }),
    )
    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({
        space: { md: { $type: 'dimension', $value: { value: 2, unit: 'rem' } } },
        motion: {
          fast: { $type: 'duration', $value: { value: 0.3, unit: 's' } },
          ease: { $type: 'cubicBezier', $value: [0.4, 0, 0.2, 1] },
        },
      }),
    )

    // Base collection retains 1rem / 0.15s / [0.2,0,0.8,1].
    const baseExport = JSON.parse(exportVariableModeTokens(doc, 'base', 'Value').json)
    expect(baseExport.space.md).toMatchObject({ $type: 'dimension', $value: { value: 1, unit: 'rem' } })
    expect(baseExport.motion.fast).toMatchObject({ $type: 'duration', $value: { value: 0.15, unit: 's' } })
    expect(baseExport.motion.ease).toMatchObject({ $type: 'cubicBezier', $value: [0.2, 0, 0.8, 1] })

    // Extended collection preserves overridden units/types instead of degrading to number/string.
    const brandExport = JSON.parse(exportVariableModeTokens(doc, 'brand', 'Value').json)
    expect(brandExport.space.md).toMatchObject({ $type: 'dimension', $value: { value: 2, unit: 'rem' } })
    expect(brandExport.motion.fast).toMatchObject({ $type: 'duration', $value: { value: 0.3, unit: 's' } })
    expect(brandExport.motion.ease).toMatchObject({ $type: 'cubicBezier', $value: [0.4, 0, 0.2, 1] })

    // Extended-only mode inherits base default mode's metadata until overridden,
    // and keeps its own metadata once overridden.
    const inheritedExclusive = JSON.parse(exportVariableModeTokens(doc, 'brand', 'BrandHighContrast').json)
    expect(inheritedExclusive.space.md).toMatchObject({ $type: 'dimension', $value: { value: 1, unit: 'rem' } })
    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({
        $extensions: { 'com.figma.modeName': 'BrandHighContrast' },
        space: { md: { $type: 'dimension', $value: { value: 3, unit: 'rem' } } },
      }),
    )
    const overriddenExclusive = JSON.parse(exportVariableModeTokens(doc, 'brand', 'BrandHighContrast').json)
    expect(overriddenExclusive.space.md).toMatchObject({ $type: 'dimension', $value: { value: 3, unit: 'rem' } })

    // Multi-level extended collection `sub` inherits `brand`'s 2rem override.
    const subInherited = JSON.parse(exportVariableModeTokens(doc, 'sub', 'Value').json)
    expect(subInherited.space.md).toMatchObject({ $type: 'dimension', $value: { value: 2, unit: 'rem' } })

    // Library JSON and CSS exports also preserve extended collection dimension units.
    const libJson = JSON.parse(exportLibraryTokens(doc, 'brand').json)
    expect(libJson.variables.Value.space.md).toMatchObject({ $type: 'dimension', $value: { value: 2, unit: 'rem' } })
    expect(libJson.variables.BrandHighContrast.space.md).toMatchObject({ $type: 'dimension', $value: { value: 3, unit: 'rem' } })
    const libCss = exportLibraryTokensCss(doc, 'brand').css
    expect(libCss).toContain('--space-md: 2rem;')
    expect(libCss).toContain('--space-md: 3rem;')

    // Pure idempotent re-import into extended collection produces an unchanged commit.
    const editor = new Editor(doc)
    editors.push(editor)
    const exportedBrand = exportVariableModeTokens(editor.state.doc, 'brand', 'Value')
    const unchanged = editor.change('Re-import unchanged extended tokens', draft => {
      importVariableModeTokens(draft, 'brand', exportedBrand.json)
    })
    expect(unchanged.status).toBe('unchanged')

    // Overriding with a plain number clears extended dimension metadata without leaking base metadata.
    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({ space: { md: { $type: 'number', $value: 32 } } }),
    )
    const plainExport = JSON.parse(exportVariableModeTokens(doc, 'brand', 'Value').json)
    expect(plainExport.space.md).toMatchObject({ $type: 'number', $value: 32 })
    // Base still keeps 1rem intact.
    const baseAfter = JSON.parse(exportVariableModeTokens(doc, 'base', 'Value').json)
    expect(baseAfter.space.md).toMatchObject({ $type: 'dimension', $value: { value: 1, unit: 'rem' } })
  })
})

describe('#7274 Large Sketch document undo of sole export preset', () => {
  test('undoing the only export preset after autosave emits exportSettings: [] (never null) and preserves prior nudge', () => {
    const doc = blank('Large Sketch Undo #7274')
    doc.schemaVersion = 10
    const artboard = node('frame', 0, 0, 320, 240)
    artboard.name = 'S7 Dual Plus'
    const text = node('text', 20, 30, 120, 28)
    text.name = '室外安装'
    text.text = '室外安装'
    artboard.children = [text.id]
    doc.nodes[artboard.id] = artboard
    doc.nodes[text.id] = text
    doc.pages[0].children = [artboard.id]

    const editor = new Editor(doc)
    editors.push(editor)
    const baseline0 = editor.authoredDocument
    expect(baseline0.nodes[text.id].exportSettings).toBeUndefined()

    // Step 1: Nudge text layer right once (x: 20 -> 21) and autosave.
    editor.change('Nudge text layer', draft => {
      draft.nodes[text.id].transform = [1, 0, 0, 1, 21, 30]
    })
    const baseline1 = editor.authoredDocument
    expect(sourceSceneEdits(baseline0, baseline1)).toEqual({
      [text.id]: { patch: { transform: [1, 0, 0, 1, 21, 30] } },
    })

    // Step 2: Add default PNG 1x export preset and autosave.
    editor.change('Add default PNG 1x', draft => {
      draft.nodes[text.id].exportSettings = [{ id: 'exp-1', format: 'png', scale: 1, suffix: '' }]
    })
    const baseline2 = editor.authoredDocument
    expect(sourceSceneEdits(baseline1, baseline2)).toEqual({
      [text.id]: {
        patch: { exportSettings: [{ id: 'exp-1', format: 'png', scale: 1, suffix: '' }] },
      },
    })

    // Step 3: Press Cmd+Z once — exportSettings reverts to undefined, nudge stays at x = 21.
    editor.undo()
    const afterUndo = editor.authoredDocument
    expect(afterUndo.nodes[text.id].transform[4]).toBe(21)
    expect(afterUndo.nodes[text.id].exportSettings).toBeUndefined()

    const undoPatch = sourceSceneEdits(baseline2, afterUndo)
    expect(undoPatch).toEqual({
      [text.id]: { patch: { exportSettings: [] } },
    })

    // Step 4: Press Cmd+Shift+Z — restores PNG 1x cleanly.
    editor.redo()
    const afterRedo = editor.authoredDocument
    expect(sourceSceneEdits(afterUndo, afterRedo)).toEqual({
      [text.id]: {
        patch: { exportSettings: [{ id: 'exp-1', format: 'png', scale: 1, suffix: '' }] },
      },
    })
  })

  test('sourceNodeEdit emits typed defaults for optional-when-default fields and null for Option fields', () => {
    const before = node('rectangle', 0, 0, 100, 80)
    before.exportSettings = [{ id: 'e1', format: 'png', scale: 1, suffix: '' }]
    before.layoutGrids = [{ axis: 'column', count: 4, gutter: 8, margin: 16, color: '#ff0000', visible: true, opacity: 0.2 }]
    before.textRuns = [{ start: 0, end: 1, weight: 700 }]
    before.bindings = { width: 'var-1' }
    before.styleRefs = { fill: 'style-1' }
    before.variableModes = { col: 'Dark' }
    before.constrainProportions = true
    before.autoCorners = true
    before.cornerRadius = 12
    before.pathOffset = 4
    before.componentSet = true
    before.arc = { startAngle: 0, sweepAngle: 180, innerRadius: 0.5 }

    const after = node('rectangle', 0, 0, 100, 80)
    after.id = before.id
    after.fills = structuredClone(before.fills)
    const edit = sourceNodeEdit(before, after)
    expect(edit).toEqual({
      patch: {
        exportSettings: [],
        layoutGrids: [],
        textRuns: [],
        bindings: {},
        styleRefs: {},
        variableModes: {},
        constrainProportions: false,
        autoCorners: false,
        cornerRadius: 0,
        pathOffset: 0,
        componentSet: false,
        arc: null,
      },
    })

    // Equivalent omitted vs empty default produces no spurious diff.
    const emptyExplicit = { ...after, exportSettings: [], layoutGrids: [], bindings: {}, constrainProportions: false, cornerRadius: 0 }
    expect(sourceNodeEdit(after, emptyExplicit)).toBeNull()
    expect(sourceNodeEdit(emptyExplicit, after)).toBeNull()
  })
})
