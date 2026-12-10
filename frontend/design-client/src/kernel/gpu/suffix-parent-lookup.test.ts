import { describe, expect, it } from 'vitest'
import { computeSuffixRequired } from './renderer'
import { bindScenePlan } from './scene-index'
import type { GpuNode, GpuScene } from './types'

function makeNode(id: string, children: string[] = [], rect = { x: 0, y: 0, w: 100, h: 100 }): GpuNode {
  return {
    id,
    kind: children.length ? 'frame' : 'rectangle',
    children,
    rect,
    opacity: 1,
    blend: 'normal',
    passthrough: false,
    clip: false,
    mask: false,
    fills: [],
    strokes: [],
    effects: [],
  } as unknown as GpuNode
}

describe('computeSuffixRequired O(depth) parent lookup', () => {
  it('admits a deep last-child chain and culls non-overlapping suffix siblings with or without bound SceneIndex', () => {
    const leafA = makeNode('leaf-a', [], { x: 0, y: 0, w: 20, h: 20 })
    const leafB = makeNode('leaf-b', [], { x: 500, y: 500, w: 20, h: 20 })
    const scope = makeNode('scope', ['leaf-a', 'leaf-b'], { x: 0, y: 0, w: 600, h: 600 })
    const mid = makeNode('mid', ['earlier', 'scope'])
    const earlier = makeNode('earlier', [], { x: 0, y: 0, w: 10, h: 10 })
    const root = makeNode('root', ['mid'])

    const makeScene = (): GpuScene => ({
      roots: ['root'],
      nodes: { root, mid, earlier, scope, 'leaf-a': leafA, 'leaf-b': leafB },
      interactionWindow: { x: 0, y: 0, w: 30, h: 30 },
    } as unknown as GpuScene)

    // 1. Fallback WeakMap path (unbound synthetic scene)
    const unbound = makeScene()
    const resUnbound = computeSuffixRequired(unbound, scope, scope.children, 0)
    expect(Array.from(resUnbound!)).toEqual([1, 0])

    // 2. Bound SceneIndex O(1) path
    const bound = makeScene()
    bindScenePlan(bound, {
      version: 1,
      nodes: ['root', 'mid', 'earlier', 'scope', 'leaf-a', 'leaf-b'],
      roots: ['root'],
      parents: [['mid', 'root'], ['earlier', 'mid'], ['scope', 'mid'], ['leaf-a', 'scope'], ['leaf-b', 'scope']],
      rootFor: [['root', 'root'], ['mid', 'root'], ['earlier', 'root'], ['scope', 'root'], ['leaf-a', 'root'], ['leaf-b', 'root']],
      unknownEffectSubtrees: [],
      imageUses: [],
      features: 0,
    })
    const resBound = computeSuffixRequired(bound, scope, scope.children, 0)
    expect(Array.from(resBound!)).toEqual([1, 0])

    // 3. Rejects when scope has a following sibling on an ancestor
    const withTrailing = makeScene()
    withTrailing.nodes.trailing = makeNode('trailing')
    withTrailing.nodes.mid = makeNode('mid', ['scope', 'trailing'])
    expect(computeSuffixRequired(withTrailing, scope, scope.children, 0)).toBeUndefined()
  })
})
