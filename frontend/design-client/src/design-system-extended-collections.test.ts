import { describe, expect, test } from 'vitest'
import {
  clearCollectionOverride,
  collectionInheritanceChain,
  createExtendedCollection,
  emptySystem,
  listEffectiveVariablesForCollection,
  MAX_COLLECTION_INHERITANCE_DEPTH,
  resolveCollectionVariableValue,
  setCollectionOverride,
  validateCollectionInheritance,
  variableValue,
} from './design-system'
import { blank } from './model'

function setupHierarchy() {
  const doc = blank('Extended Collections')
  doc.schemaVersion = 42
  const s = (doc.designSystem = emptySystem())
  s.collections.base = {
    name: 'Base Tokens',
    modes: ['Light', 'Dark'],
    defaultMode: 'Light',
  }
  s.activeModes.base = 'Light'
  s.variables.blue = {
    name: 'Color/Blue',
    collection: 'base',
    kind: 'color',
    values: { Light: '#0055ff', Dark: '#4488ff' },
  }
  s.variables.accent = {
    name: 'Semantic/Accent',
    collection: 'base',
    kind: 'color',
    values: { Light: { alias: 'blue' }, Dark: { alias: 'blue' } },
  }
  s.variables.spacing = {
    name: 'Spacing/MD',
    collection: 'base',
    kind: 'number',
    values: { Light: 16, Dark: 16 },
  }
  return { doc, s }
}

describe('Extended Variable Collections (TypeScript)', () => {
  test('multi-level inheritance resolves child overrides, mode-name matching, defaultMode fallback, and semantic aliases', () => {
    const { doc, s } = setupHierarchy()
    const brandId = createExtendedCollection(doc, 'base', 'Brand Acme')
    expect(s.collections[brandId].extendsCollectionId).toBe('base')
    expect(s.collections[brandId].modes).toEqual(['Light', 'Dark'])

    // Override Light mode on Brand Acme only; Dark stays inherited.
    setCollectionOverride(doc, brandId, 'blue', 'Light', '#ff3300')

    expect(resolveCollectionVariableValue(s, brandId, 'blue', { [brandId]: 'Light' })).toBe('#ff3300')
    expect(resolveCollectionVariableValue(s, brandId, 'blue', { [brandId]: 'Dark' })).toBe('#4488ff')
    // Semantic alias in parent follows the child's override when resolved in the child context!
    expect(resolveCollectionVariableValue(s, brandId, 'accent', { [brandId]: 'Light' })).toBe('#ff3300')
    expect(resolveCollectionVariableValue(s, brandId, 'accent', { [brandId]: 'Dark' })).toBe('#4488ff')
    // Base collection itself remains completely untouched!
    expect(variableValue(s, 'blue', { base: 'Light' })).toBe('#0055ff')

    // Grandchild with a custom mode name ("Compact") that does not exist on parent -> falls back to parent defaultMode ("Light")!
    const compactId = createExtendedCollection(doc, brandId, 'Brand Acme Compact', ['Light', 'Compact'])
    expect(collectionInheritanceChain(s, compactId)).toEqual([compactId, brandId, 'base'])

    // In Compact mode (no override on spacing -> base defaultMode Light -> 16; blue -> brandId defaultMode Light -> #ff3300!)
    expect(resolveCollectionVariableValue(s, compactId, 'spacing', { [compactId]: 'Compact' })).toBe(16)
    expect(resolveCollectionVariableValue(s, compactId, 'blue', { [compactId]: 'Compact' })).toBe('#ff3300')

    // Override spacing in Compact mode locally
    setCollectionOverride(doc, compactId, 'spacing', 'Compact', 8)
    expect(resolveCollectionVariableValue(s, compactId, 'spacing', { [compactId]: 'Compact' })).toBe(8)
    expect(resolveCollectionVariableValue(s, compactId, 'spacing', { [compactId]: 'Light' })).toBe(16)

    // listEffectiveVariablesForCollection reports inherited vs overridden provenance accurately
    const effective = listEffectiveVariablesForCollection(s, compactId)
    expect(effective.map(e => e.id).sort()).toEqual(['accent', 'blue', 'spacing'])
    const spacingEntry = effective.find(e => e.id === 'spacing')!
    expect(spacingEntry.inherited).toBe(true)
    expect(spacingEntry.overridden).toBe(true)
    expect(spacingEntry.overriddenModes).toEqual(['Compact'])
    expect(spacingEntry.modeSources).toEqual({ Light: 'inherited', Compact: 'override' })
    expect(spacingEntry.effectiveValues).toEqual({ Light: 16, Compact: 8 })

    const blueEntry = effective.find(e => e.id === 'blue')!
    expect(blueEntry.inherited).toBe(true)
    expect(blueEntry.overridden).toBe(false)
    expect(blueEntry.effectiveValues).toEqual({ Light: '#ff3300', Compact: '#ff3300' })

    // Clear override restores inheritance and prunes empty overrides map
    expect(clearCollectionOverride(doc, compactId, 'spacing', 'Compact')).toBe(true)
    expect(s.collections[compactId].overrides).toBeUndefined()
    expect(resolveCollectionVariableValue(s, compactId, 'spacing', { [compactId]: 'Compact' })).toBe(16)
    expect(clearCollectionOverride(doc, compactId, 'spacing', 'Compact')).toBe(false)
  })

  test('fails closed on missing parent, self-extension, inheritance cycles, depth > 16, unknown fields, and alias cycles via overrides', () => {
    const { doc, s } = setupHierarchy()

    // Missing parent
    expect(() => createExtendedCollection(doc, 'missing')).toThrow()
    s.collections.bad = { name: 'Bad', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'missing' }
    expect(() => validateCollectionInheritance(s)).toThrow()
    delete s.collections.bad

    // Self-extension
    s.collections.selfRef = { name: 'Self', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'selfRef' }
    expect(() => validateCollectionInheritance(s)).toThrow()
    delete s.collections.selfRef

    // 2-node inheritance cycle
    s.collections.a = { name: 'A', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'b' }
    s.collections.b = { name: 'B', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'a' }
    expect(() => validateCollectionInheritance(s)).toThrow()
    delete s.collections.a
    delete s.collections.b

    // Unknown field on collection
    ;(s.collections.base as Record<string, unknown>).rogueField = 123
    expect(() => validateCollectionInheritance(s)).toThrow(/未知字段/)
    delete (s.collections.base as Record<string, unknown>).rogueField

    // Depth limit: 16 hops succeeds; 17th hop fails closed
    let parent = 'base'
    for (let i = 1; i <= MAX_COLLECTION_INHERITANCE_DEPTH; i++) {
      parent = createExtendedCollection(doc, parent, `Level ${i}`)
    }
    expect(() => validateCollectionInheritance(s)).not.toThrow()
    expect(() => createExtendedCollection(doc, parent, 'Level 17')).toThrow()

    // Alias cycle introduced via override fails closed atomically without mutating overrides
    const childId = createExtendedCollection(doc, 'base', 'CycleTest')
    // base.accent aliases base.blue; overriding base.blue to alias base.accent closes a cycle!
    expect(() => setCollectionOverride(doc, childId, 'blue', 'Light', { alias: 'accent' })).toThrow()
    expect(s.collections[childId].overrides).toBeUndefined()

    // Overriding a non-ancestor variable fails closed
    s.collections.unrelated = { name: 'Unrelated', modes: ['Light'], defaultMode: 'Light' }
    s.variables.other = { name: 'Other', collection: 'unrelated', kind: 'color', values: { Light: '#000000' } }
    expect(() => setCollectionOverride(doc, childId, 'other', 'Light', '#111111')).toThrow()

    // Overrides on a non-extended collection fail closed
    s.collections.base.overrides = { other: { Light: '#ffffff' } }
    expect(() => validateCollectionInheritance(s)).toThrow()
  })
})
