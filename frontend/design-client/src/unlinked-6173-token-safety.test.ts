import { describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { exportLibraryTokens } from './library-token-export'
import { blank } from './model'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'

function fixture() {
  const doc = blank('Token boundary')
  doc.schemaVersion = 6
  doc.designSystem = emptySystem()
  const system = doc.designSystem
  system.collections.c = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  system.activeModes.c = 'Mode 1'
  system.variables.gap = { name: 'Gap', kind: 'number', collection: 'c', values: { 'Mode 1': 16, 'Mode 2': 20 } }
  return { doc, system }
}

describe('#6173 DTCG token export/import safety', () => {
  test('rejects unsafe prototype token path segments without polluting Object.prototype', () => {
    const { doc, system } = fixture()
    system.variables.polluter = {
      name: '__proto__/qaPolluted6173', kind: 'number', collection: 'c', values: { 'Mode 1': 7, 'Mode 2': 8 },
    }
    expect(() => exportVariableModeTokens(doc, 'c', 'Mode 1')).toThrow(/不能作为令牌路径/)
    expect(Object.hasOwn(Object.prototype, 'qaPolluted6173')).toBe(false)
    expect((Object.prototype as Record<string, unknown>).qaPolluted6173).toBeUndefined()

    for (const name of ['constructor/child', 'prototype/child', 'color/__proto__']) {
      delete system.variables.polluter
      system.variables.polluter = {
        name, kind: 'number', collection: 'c', values: { 'Mode 1': 1, 'Mode 2': 2 },
      }
      expect(() => exportVariableModeTokens(doc, 'c', 'Mode 1')).toThrow(/不能作为令牌路径/)
      expect(Object.hasOwn(Object.prototype, 'child')).toBe(false)
    }
  })

  test('exports and imports Object.prototype property names as ordinary own token paths', () => {
    const { doc, system } = fixture()
    system.variables.toStringLeaf = {
      name: 'color/toString', kind: 'string', collection: 'c', values: { 'Mode 1': 'a', 'Mode 2': 'b' },
    }
    system.variables.valueOfLeaf = {
      name: 'color/valueOf', kind: 'string', collection: 'c', values: { 'Mode 1': 'c', 'Mode 2': 'd' },
    }
    system.variables.hasOwnLeaf = {
      name: 'color/hasOwnProperty', kind: 'string', collection: 'c', values: { 'Mode 1': 'e', 'Mode 2': 'f' },
    }
    system.variables.toStringGroup = {
      name: 'toString/primary', kind: 'number', collection: 'c', values: { 'Mode 1': 12, 'Mode 2': 13 },
    }

    const file = exportVariableModeTokens(doc, 'c', 'Mode 1')
    const parsed = JSON.parse(file.json)
    expect(Object.hasOwn(parsed.color, 'toString')).toBe(true)
    expect(parsed.color.toString).toMatchObject({ $type: 'string', $value: 'a' })
    expect(Object.hasOwn(parsed.color, 'valueOf')).toBe(true)
    expect(parsed.color.valueOf).toMatchObject({ $type: 'string', $value: 'c' })
    expect(Object.hasOwn(parsed.color, 'hasOwnProperty')).toBe(true)
    expect(parsed.color.hasOwnProperty).toMatchObject({ $type: 'string', $value: 'e' })
    expect(Object.hasOwn(parsed, 'toString')).toBe(true)
    expect(parsed.toString.primary).toMatchObject({ $type: 'number', $value: 12 })

    parsed.color.toString.$value = 'updated'
    importVariableModeTokens(doc, 'c', JSON.stringify(parsed))
    expect(system.variables.toStringLeaf.values['Mode 1']).toBe('updated')
    expect(system.variables.valueOfLeaf.values['Mode 1']).toBe('c')
    expect(system.variables.toStringGroup.values['Mode 1']).toBe(12)
  })

  test('library token export accepts Object.prototype property names in intermediate groups', () => {
    const doc = blank('Library token boundary')
    doc.schemaVersion = 42
    doc.designSystem = emptySystem()
    const system = doc.designSystem
    system.collections.c = { name: 'Primitives', modes: ['Mode 1'], defaultMode: 'Mode 1' }
    system.activeModes.c = 'Mode 1'
    system.variables.toStringGroup = {
      name: 'toString/primary', kind: 'number', collection: 'c', values: { 'Mode 1': 12 },
    }
    const file = exportLibraryTokens(doc, 'c')
    const parsed = JSON.parse(file.json)
    expect(Object.hasOwn(parsed.variables['Mode 1'], 'toString')).toBe(true)
    expect(parsed.variables['Mode 1'].toString.primary).toMatchObject({ $type: 'number', $value: 12 })
  })

  test('import rejects unsafe mode names without mutating modes or variable values', () => {
    const { doc, system } = fixture()
    for (const modeName of ['__proto__', 'constructor', 'prototype']) {
      const beforeModes = [...system.collections.c.modes]
      const beforeValues = { ...system.variables.gap.values }
      const payload = JSON.stringify({
        $extensions: { 'com.figma.modeName': modeName },
        Gap: { $type: 'number', $value: 99 },
      })
      expect(() => importVariableModeTokens(doc, 'c', payload)).toThrow(/模式名称无效/)
      expect(system.collections.c.modes).toEqual(beforeModes)
      expect(system.variables.gap.values).toEqual(beforeValues)
      expect(Object.hasOwn(system.variables.gap.values, modeName)).toBe(false)
      expect(Object.getPrototypeOf(system.variables.gap.values)).toBe(Object.prototype)
      expect(Object.getPrototypeOf(system.collections.c.modes)).toBe(Array.prototype)
    }

    importVariableModeTokens(doc, 'c', JSON.stringify({
      $extensions: { 'com.figma.modeName': 'Mode 3' },
      Gap: { $type: 'number', $value: 21 },
    }))
    expect(system.collections.c.modes).toEqual(['Mode 1', 'Mode 2', 'Mode 3'])
    expect(Object.hasOwn(system.variables.gap.values, 'Mode 3')).toBe(true)
    expect(system.variables.gap.values['Mode 3']).toBe(21)
  })
})
