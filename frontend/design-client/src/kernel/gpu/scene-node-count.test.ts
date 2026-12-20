import { describe, expect, test } from 'vitest'
import { sceneNodeCount } from './scene-node-count'

describe('sceneNodeCount', () => {
  test('matches Object.keys semantics, including own "__proto__" and non-enumerable keys', () => {
    const table = Object.create(null) as Record<string, unknown>
    Object.defineProperty(table, '__proto__', { value: 1, enumerable: true, writable: true, configurable: true })
    Object.defineProperty(table, 'constructor', { value: 2, enumerable: true, writable: true, configurable: true })
    table.a = 3
    Object.defineProperty(table, 'hidden', { value: 4, enumerable: false })
    Object.defineProperty(table, Symbol('symbol'), { value: 5, enumerable: true })
    expect(sceneNodeCount(table)).toBe(Object.keys(table).length)
    expect(sceneNodeCount(table)).toBe(3)

    const parsed = JSON.parse('{"__proto__":{"id":"proto"},"plain":{"id":"plain"}}')
    expect(Object.keys(parsed)).toHaveLength(2)
    expect(sceneNodeCount(parsed)).toBe(2)
  })

  test('caches by table identity and counts distinct tables independently', () => {
    let scans = 0
    const target = Object.create(null) as Record<string, unknown>
    Object.defineProperty(target, '__proto__', { value: 1, enumerable: true })
    target.x = 2
    const table = new Proxy(target, {
      ownKeys(inner) { scans++; return Reflect.ownKeys(inner) },
    })
    const expected = Object.keys(table).length
    scans = 0
    expect(sceneNodeCount(table)).toBe(expected)
    expect(sceneNodeCount(table)).toBe(expected)
    expect(scans).toBe(1)

    const first = new Proxy({ a: 1, b: 2 }, { ownKeys(inner) { scans++; return Reflect.ownKeys(inner) } })
    const second = new Proxy({ a: 1 }, { ownKeys(inner) { scans++; return Reflect.ownKeys(inner) } })
    scans = 0
    expect(sceneNodeCount(first)).toBe(2)
    expect(sceneNodeCount(second)).toBe(1)
    expect(sceneNodeCount(first)).toBe(2)
    expect(sceneNodeCount(second)).toBe(1)
    expect(scans).toBe(2)
  })

  test('caches empty and large tables exactly', () => {
    let scans = 0
    const empty = new Proxy(Object.create(null), {
      ownKeys(inner) { scans++; return Reflect.ownKeys(inner) },
    })
    expect(sceneNodeCount(empty)).toBe(0)
    expect(sceneNodeCount(empty)).toBe(0)
    expect(scans).toBe(1)

    const large: Record<string, number> = {}
    for (let i = 0; i < 100_000; i++) large[`n${i}`] = i
    expect(Object.keys(large)).toHaveLength(100_000)
    expect(sceneNodeCount(large)).toBe(100_000)
    expect(sceneNodeCount(large)).toBe(100_000)
  })

  test('replacing a table returns the new count without stale reuse', () => {
    const scene: { nodes: Record<string, number> } = { nodes: { a: 1, b: 2 } }
    const original = scene.nodes
    expect(sceneNodeCount(original)).toBe(2)

    scene.nodes = { ...original, c: 3, d: 4 }
    expect(sceneNodeCount(scene.nodes)).toBe(4)
    expect(sceneNodeCount(original)).toBe(2)

    scene.nodes = {}
    expect(sceneNodeCount(scene.nodes)).toBe(0)
    scene.nodes = { only: 1 }
    expect(sceneNodeCount(scene.nodes)).toBe(1)
  })
})
