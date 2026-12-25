import { expect, test } from 'vitest'
import { importFigVariableNodes } from './import-fig-document'
import {
  listEffectiveVariablesForCollection,
  resolveCollectionVariableValue,
  validateCollectionInheritance,
  type DesignSystem,
} from './design-system'
import { blank, node, paint, validateDocument } from './model'
import { sketchExportNoticeText } from './sketch-export-failure-text'

const guid = (session: number, local: number) => ({ sessionID: session, localID: local })
const key = (session: number, local: number) => `${session}:${local}`

function extendedFixture() {
  const records = new Map<string, any>()
  const addSet = (session: number, local: number, name: string, modes: Array<[number, string]>) => {
    const id = key(session, local)
    records.set(id, {
      guid: guid(session, local),
      type: 'VARIABLE_SET',
      name,
      version: '1:0',
      userFacingVersion: '1:0',
      variableSetModes: modes.map(([localID, mode]) => ({ id: guid(9, localID), name: mode })),
    })
  }
  addSet(1, 1, 'Base Brand', [[1, 'Light'], [2, 'Dark']])
  addSet(1, 2, 'Brand', [[3, 'Light'], [4, 'Dark']])
  addSet(1, 3, 'Compact', [[5, 'Light'], [6, 'Compact']])
  const literal = (type: string, value: unknown) => {
    if (type === 'COLOR') return { colorValue: value }
    if (type === 'FLOAT') return { floatValue: value }
    if (type === 'BOOLEAN') return { boolValue: value }
    return { textValue: { characters: value } }
  }
  const addVar = (
    local: number,
    set: [number, number],
    name: string,
    resolvedType: string,
    values: Array<[number, unknown, boolean?]>,
  ) => {
    records.set(key(1, local), {
      guid: guid(1, local),
      type: 'VARIABLE',
      name,
      variableSetID: { guid: guid(set[0], set[1]) },
      variableResolvedType: resolvedType,
      variableDataValues: {
        entries: values.map(([modeLocal, value, alias]) => ({
          modeID: guid(9, modeLocal),
          variableData: alias
            ? {
                dataType: 'ALIAS',
                resolvedDataType: resolvedType,
                value: { alias: { guid: guid(1, Number((value as { alias: number }).alias)) } },
              }
            : {
                dataType: resolvedType,
                resolvedDataType: resolvedType,
                value: literal(resolvedType, value),
              },
        })),
      },
    })
  }
  addVar(10, [1, 1], 'Color/Blue', 'COLOR', [
    [1, { r: 0, g: 0x55 / 255, b: 1, a: 1 }],
    [2, { r: 0x44 / 255, g: 0x88 / 255, b: 1, a: 1 }],
  ])
  addVar(11, [1, 1], 'Color/Rose', 'COLOR', [
    [1, { r: 1, g: 0, b: 0xaa / 255, a: 1 }],
    [2, { r: 0xaa / 255, g: 0, b: 1, a: 1 }],
  ])
  addVar(12, [1, 1], 'Color/Accent', 'COLOR', [
    [1, { alias: 10 }, true],
    [2, { alias: 10 }, true],
  ])
  addVar(13, [1, 1], 'Spacing/MD', 'FLOAT', [[1, 120], [2, 140]])
  addVar(14, [1, 1], 'Flag', 'BOOLEAN', [[1, true], [2, true]])
  addVar(15, [1, 1], 'Label', 'STRING', [[1, 'base-light'], [2, 'base-dark']])
  const meta = {
    generator: 'futureox-design',
    futureox_variable_collections: {
      version: 1,
      collections: [
        { id: 'base', guid: [1, 1], modes: ['Light', 'Dark'] },
        {
          id: 'brand',
          guid: [1, 2],
          modes: ['Light', 'Dark'],
          extends: 'base',
          overrides: {
            blue: { Light: '#ff3300' },
            accent: { Light: { alias: 'rose' } },
            spacing: { Dark: 64.5 },
            flag: { Light: false },
            label: { Dark: 'brand-dark' },
          },
        },
        {
          id: 'compact',
          guid: [1, 3],
          modes: ['Light', 'Compact'],
          extends: 'brand',
          overrides: { spacing: { Compact: 48 } },
        },
      ],
      variables: [
        ['blue', [1, 10]],
        ['rose', [1, 11]],
        ['accent', [1, 12]],
        ['spacing', [1, 13]],
        ['flag', [1, 14]],
        ['label', [1, 15]],
      ],
      activeModes: { base: 'Light', brand: 'Dark', compact: 'Light' },
    },
  }
  return { records, meta }
}

test('#5855 TS FIG reopen restores extended collections, sparse overrides, active modes and references', () => {
  const { records, meta } = extendedFixture()
  const doc = blank('extended')
  doc.schemaVersion = 42
  const box = node('rectangle', 0, 0, 100, 40)
  box.bindings = { width: key(1, 13), 'fills.0.color': key(1, 12), 'componentVariants.Size': key(1, 14) }
  box.variableModes = { [key(1, 2)]: 'Light' }
  box.fills = [paint('#0055ff')]
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  doc.pages[0].variableModes = { [key(1, 2)]: 'Dark' }
  doc.prototype = {
    interactions: {
      [box.id]: [{
        trigger: 'click',
        condition: { variable: key(1, 14), equals: true },
        actions: [
          { kind: 'set-variable', targetVariable: key(1, 13), value: 8 },
          { kind: 'if', expression: { kind: 'binary', op: 'eq', left: { kind: 'variable', id: key(1, 13) }, right: { kind: 'literal', value: 120 } }, thenActions: [], elseActions: [] },
        ],
      } as any],
    },
  }
  importFigVariableNodes(doc, records, undefined, undefined, meta)
  const system = doc.designSystem as DesignSystem
  expect(Object.keys(system.collections).sort()).toEqual(['base', 'brand', 'compact'])
  expect(Object.keys(system.variables).sort()).toEqual(['accent', 'blue', 'flag', 'label', 'rose', 'spacing'])
  expect(system.collections.brand.extendsCollectionId).toBe('base')
  expect(system.collections.compact.extendsCollectionId).toBe('brand')
  expect(system.collections.brand.modes).toEqual(['Light', 'Dark'])
  expect(system.activeModes.brand).toBe('Dark')
  expect(system.collections.brand.overrides).toEqual({
    blue: { Light: '#ff3300' },
    accent: { Light: { alias: 'rose' } },
    spacing: { Dark: 64.5 },
    flag: { Light: false },
    label: { Dark: 'brand-dark' },
  })
  validateCollectionInheritance(system)
  expect(resolveCollectionVariableValue(system, 'base', 'blue', { base: 'Light' })).toBe('#0055ff')
  expect(resolveCollectionVariableValue(system, 'brand', 'blue', { brand: 'Light' })).toBe('#ff3300')
  expect(resolveCollectionVariableValue(system, 'brand', 'blue', { brand: 'Dark' })).toBe('#4488ff')
  expect(resolveCollectionVariableValue(system, 'brand', 'accent', { brand: 'Light' })).toBe('#ff00aa')
  expect(resolveCollectionVariableValue(system, 'compact', 'spacing', { compact: 'Compact' })).toBe(48)
  const effective = listEffectiveVariablesForCollection(system, 'brand').find(entry => entry.id === 'accent')
  expect(effective?.inherited).toBe(true)
  expect(effective?.overridden).toBe(true)
  expect(effective?.overriddenModes).toEqual(['Light'])
  const reopenedBox = Object.values(doc.nodes).find(item => item.id === box.id)
  expect(reopenedBox?.bindings).toEqual({ width: 'spacing', 'fills.0.color': 'accent', 'componentVariants.Size': 'flag' })
  expect(reopenedBox?.variableModes).toEqual({ brand: 'Light' })
  expect(doc.pages[0].variableModes).toEqual({ brand: 'Dark' })
  const event = doc.prototype?.interactions[box.id]?.[0] as any
  expect(event.condition.variable).toBe('flag')
  expect(event.actions[0].targetVariable).toBe('spacing')
  expect(event.actions[1].expression.left.id).toBe('spacing')
  validateDocument(doc)
})

test('#5855 non-futureox or malformed variable collection retention is ignored fail-closed', () => {
  const { records, meta } = extendedFixture()
  for (const candidate of [
    { ...meta, generator: 'figma' },
    { ...meta, futureox_variable_collections: { ...meta.futureox_variable_collections, version: 99 } },
  ]) {
    const doc = blank('foreign')
    importFigVariableNodes(doc, records, undefined, undefined, candidate)
    const system = doc.designSystem as DesignSystem
    expect(Object.keys(system.collections).sort()).toEqual([key(1, 1), key(1, 2), key(1, 3)].sort())
    expect(Object.keys(system.variables)).toContain(key(1, 10))
    validateCollectionInheritance(system)
  }
  const malformed = blank('malformed')
  importFigVariableNodes(malformed, records, undefined, undefined, {
    ...meta,
    futureox_variable_collections: {
      ...meta.futureox_variable_collections,
      collections: [{ id: 'brand', guid: [1, 2], extends: 'missing', overrides: { ghost: { Light: '#ffffff' }, blue: { Dark: '#zzzzzz' } } }],
    },
  })
  const system = malformed.designSystem as DesignSystem
  expect(system.collections.brand.extendsCollectionId).toBeUndefined()
  expect(system.collections.brand.overrides).toBeUndefined()
  expect(system.collections[key(1, 1)]['extendsCollectionId']).toBeUndefined()
  expect(Object.keys(system.variables)).toContain('blue')
  expect(system.collections[key(1, 1)]['extendsCollectionId']).toBeUndefined()
  validateCollectionInheritance(system)
})

test('#5855 Sketch compatibility expansion notice is localized without leaking the token', () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    const text = sketchExportNoticeText('Sketch: component-slot-instances-expanded', locale)
    expect(text).not.toContain('component-slot-instances-expanded')
    expect(text).toMatch(locale === 'en' ? /expanded/i : /展开/)
  }
})
