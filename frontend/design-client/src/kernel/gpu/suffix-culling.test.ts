import { expect, test } from 'vitest'
import { computeSuffixRequired } from './renderer'
import type { GpuNode, GpuScene } from './types'

function makeNode(id: string, rect: [number, number, number, number], extra: Partial<GpuNode> = {}): GpuNode {
  return {
    id,
    rect: { x: rect[0], y: rect[1], w: rect[2], h: rect[3] },
    opacity: 1,
    blend: 'normal',
    passthrough: false,
    mask: false,
    clip: false,
    fills: [],
    strokes: [],
    effects: [],
    children: [],
    ...extra,
  } as GpuNode
}

function makeScene(nodes: GpuNode[], roots: string[], interactionWindow: { x: number; y: number; w: number; h: number }): GpuScene {
  return {
    width: 1024,
    height: 1024,
    scale: 1,
    origin: [0, 0],
    background: [1, 1, 1, 1],
    roots,
    nodes: Object.fromEntries(nodes.map(n => [n.id, n])),
    vertices: new Float32Array(0),
    curves: new Float32Array(0),
    images: {},
    interactionWindow,
  } as unknown as GpuScene
}

test('computeSuffixRequired skips disjoint suffix siblings and preserves touching ones', () => {
  const scope = makeNode('root', [0, 0, 1024, 1024], { children: ['p0', 'hit', 'far'] })
  const p0 = makeNode('p0', [0, 0, 100, 100])
  const hit = makeNode('hit', [120, 120, 40, 40])
  const far = makeNode('far', [700, 700, 50, 50])
  const scene = makeScene([scope, p0, hit, far], ['root'], { x: 100, y: 100, w: 80, h: 80 })
  const req = computeSuffixRequired(scene, scope, scope.children, 1)
  expect(req).toBeDefined()
  expect([...req!]).toEqual([0, 1, 0])
})

test('computeSuffixRequired expands independent demand rects for touching background-blur without uniting corners', () => {
  const scope = makeNode('root', [0, 0, 1024, 1024], { children: ['p0', 'underBlur', 'cornerOnly', 'blurNode'] })
  const p0 = makeNode('p0', [0, 0, 50, 50])
  const underBlur = makeNode('underBlur', [250, 100, 40, 40])
  const cornerOnly = makeNode('cornerOnly', [250, 400, 40, 40])
  const blurNode = makeNode('blurNode', [140, 100, 200, 60], {
    effects: [{ kind: 'background-blur', visible: true, radius: 10 }] as GpuNode['effects'],
  })
  const scene = makeScene([scope, p0, underBlur, cornerOnly, blurNode], ['root'], { x: 100, y: 100, w: 80, h: 80 })
  const req = computeSuffixRequired(scene, scope, scope.children, 1)
  expect(req).toBeDefined()
  expect([...req!]).toEqual([0, 1, 0, 1])
})

test('computeSuffixRequired fails closed on sibling masks, captureReplay, or non-last ancestors', () => {
  const scope = makeNode('root', [0, 0, 1024, 1024], { children: ['p0', 'maskSibling', 'hit'] })
  const p0 = makeNode('p0', [0, 0, 50, 50])
  const maskSibling = makeNode('maskSibling', [500, 500, 50, 50], { mask: true })
  const hit = makeNode('hit', [120, 120, 40, 40])
  const maskedScene = makeScene([scope, p0, maskSibling, hit], ['root'], { x: 100, y: 100, w: 80, h: 80 })
  expect(computeSuffixRequired(maskedScene, scope, scope.children, 1)).toBeUndefined()

  const replayNode = makeNode('hit', [120, 120, 40, 40], { captureReplay: {} } as Partial<GpuNode>)
  const scope2 = makeNode('root', [0, 0, 1024, 1024], { children: ['p0', 'hit'] })
  const replayScene = makeScene([scope2, p0, replayNode], ['root'], { x: 100, y: 100, w: 80, h: 80 })
  expect(computeSuffixRequired(replayScene, scope2, scope2.children, 1)).toBeUndefined()

  const childScope = makeNode('child', [0, 0, 500, 500], { children: ['p0', 'hit'] })
  const trailing = makeNode('trailing', [0, 0, 500, 500])
  const parent = makeNode('root', [0, 0, 1024, 1024], { children: ['child', 'trailing'] })
  const nonLastScene = makeScene([parent, childScope, trailing, p0, hit], ['root'], { x: 100, y: 100, w: 80, h: 80 })
  expect(computeSuffixRequired(nonLastScene, childScope, childScope.children, 1)).toBeUndefined()
})
