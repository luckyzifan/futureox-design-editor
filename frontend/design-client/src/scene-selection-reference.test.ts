import { expect, test } from 'vitest'
import { apply, bounds, boxPoints, multiply, rotate, scene, translate, unionBounds, type SceneEntry } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { selectionMemberCorners, selectionOutlineMembers } from './selection-outline'
import { individualStrokeWeights, maximumStrokeWidth } from './stroke-profile'
import { kernelBounds } from './kernel/picking'
import { hasSketchSmartLayout } from './page-edit-scope'
import { figmaFixture } from './figma-fixtures'
import { blank, node, stroke, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Point, type Stroke } from './model'

// Non-timing parity tests for the scalar fast paths in scene() and selectionLocalBounds().
// The reference helpers below spell out the original allocation-heavy formulas
// (boxPoints -> apply -> bounds, filter/map stroke maximum, recursive filter/flatMap
// selection bounds) so edits to the fast paths cannot silently drift.

function mismatches(actual: unknown, expected: unknown, path: string, out: string[]): void {
  if (Object.is(actual, expected)) return
  if (typeof actual !== 'object' || typeof expected !== 'object' || actual === null || expected === null) {
    out.push(`${path}: ${String(actual)} !== ${String(expected)}`)
    return
  }
  if (Array.isArray(actual) !== Array.isArray(expected)) {
    out.push(`${path}: array mismatch`)
    return
  }
  const ka = Object.keys(actual), kb = Object.keys(expected)
  if (Array.isArray(actual)) {
    const b = expected as unknown[]
    if (actual.length !== b.length) {
      out.push(`${path}: length ${actual.length} !== ${b.length}`)
      return
    }
  } else if (ka.length !== kb.length || ka.some((key, index) => key !== kb[index])) {
    out.push(`${path}: keys ${ka.join(',')} !== ${kb.join(',')}`)
    return
  }
  if (Array.isArray(actual)) {
    const b = expected as unknown[]
    for (let i = 0; i < actual.length; i++) mismatches(actual[i], b[i], `${path}[${i}]`, out)
  } else {
    for (const key of ka) mismatches((actual as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key], `${path}.${key}`, out)
  }
}

function expectExact(actual: unknown, expected: unknown): void {
  const out: string[] = []
  mismatches(actual, expected, '$', out)
  expect(out).toEqual([])
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected))
}

type RefLineage = { id: string; parent: RefLineage | undefined; depth: number; rootId: string }
type RefEntry = {
  id: string; parent: string; matrix: Matrix; bounds: Bounds; hitBounds: Bounds
  depth: number; rootId: string; ancestors: string[]; locked: boolean; hidden?: boolean
}

/** Original scene() traversal math, kept verbatim as the reference formula. */
function referenceScene(doc: DesignDocument, pageId: string, roots?: ReadonlySet<string>, includeHidden = false): RefEntry[] {
  const result: RefEntry[] = []
  const visit = (id: string, parent: string, m: Matrix, lineage: RefLineage | undefined, ancestors: string[], locked: boolean, ancestorHidden = false) => {
    const n = doc.nodes[id]
    if (!n || !n.visible && !includeHidden) return
    const hidden = includeHidden && (ancestorHidden || !n.visible)
    const wm = multiply(m, n.transform)
    let b = (n.network || n.vectorGeometry || n.textPath || n.pathOffset) ? kernelBounds(n, wm) : null
    if (!b) {
      const localPoints = n.network
        ? [...n.network.vertices, ...n.network.edges.flatMap(e => [e.c1, e.c2].filter((p): p is Point => !!p))]
        : boxPoints({ x: 0, y: 0, width: n.width, height: n.height })
      b = bounds((localPoints.length ? localPoints : [{ x: 0, y: 0 }]).map(p => apply(wm, p)))
      if (!n.network) {
        // #4942 measures the two edge projections before translation. Taking
        // the span of translated corners loses small widths at large offsets.
        const horizontal = apply([wm[0], wm[1], wm[2], wm[3], 0, 0], { x: n.width, y: 0 })
        const vertical = apply([wm[0], wm[1], wm[2], wm[3], 0, 0], { x: 0, y: n.height })
        b.width = Math.abs(horizontal.x) + Math.abs(vertical.x)
        b.height = Math.abs(horizontal.y) + Math.abs(vertical.y)
      }
    }
    const maxStroke = Math.max(0, ...n.strokes.filter(s => s.visible).map(s => {
      const weights = individualStrokeWeights(n, s)
      return weights ? Math.max(...weights) : maximumStrokeWidth(s)
    }))
    const padding = maxStroke * 4 * Math.hypot(wm[0], wm[1], wm[2], wm[3])
    const depth = lineage?.depth ?? 0
    const rootId = lineage?.rootId ?? id
    const hitBounds = {
      x: b.x - padding,
      y: b.y - padding,
      width: b.width + 2 * padding,
      height: b.height + 2 * padding,
    }
    const entry: RefEntry = { id, parent, matrix: wm, bounds: b, hitBounds, depth, rootId, ancestors: [...ancestors], locked: locked || n.locked, ...(hidden && { hidden: true }) }
    result.push(entry)
    if (!n.children.length) return
    const childLineage = { id, parent: lineage, depth: depth + 1, rootId }
    const childBounds: Bounds[] = []
    n.children.forEach((c) => {
      const start = result.length
      visit(c, id, wm, childLineage, [...ancestors, id], locked || n.locked, hidden)
      if (result.length > start) childBounds.push(result[start].bounds)
    })
    if (n.kind === 'group' && !n.booleanOperation && !hasSketchSmartLayout(doc, n)) {
      if (childBounds.length) {
        entry.bounds = unionBounds(childBounds)
        entry.hitBounds = {
          x: entry.bounds.x - padding, y: entry.bounds.y - padding,
          width: entry.bounds.width + 2 * padding, height: entry.bounds.height + 2 * padding,
        }
      }
    }
  }
  const page = doc.pages.find((p) => p.id === pageId)
  if (!page) return result
  page.children.forEach((id) => { if (!roots || roots.has(id)) visit(id, page.id, [1, 0, 0, 1, 0, 0], undefined, [], false) })
  return result
}

function packEntry(e: SceneEntry | RefEntry) {
  return {
    hitBounds: e.hitBounds, id: e.id, parent: e.parent, matrix: e.matrix, bounds: e.bounds,
    depth: e.depth, rootId: e.rootId, ancestors: e.ancestors, locked: e.locked,
    ...(e.hidden ? { hidden: true } : {}),
  }
}

function expectSceneParity(doc: DesignDocument, pageId: string, roots?: ReadonlySet<string>, includeHidden = false): void {
  const actual = scene(doc, pageId, roots, includeHidden).map(packEntry)
  const expected = referenceScene(doc, pageId, roots, includeHidden).map(packEntry)
  expectExact(actual, expected)
}

/** Original selectionLocalBounds() recursion and corner accumulation. */
function referenceLocalBounds(n: DesignNode): Bounds {
  return ((n.network || n.vectorGeometry || n.textPath || n.pathOffset || n.dynamicStroke) ? kernelBounds(n) : null)
    || { x: 0, y: 0, width: n.width, height: n.height }
}
function referenceSelectionLocalBounds(doc: DesignDocument, id: string): Bounds {
  const n = doc.nodes[id]
  if (n.kind !== 'group' || n.booleanOperation || hasSketchSmartLayout(doc, n)) return referenceLocalBounds(n)
  const points = n.children.filter(childId => doc.nodes[childId]?.visible).flatMap(childId => {
    const child = doc.nodes[childId]
    return boxPoints(referenceSelectionLocalBounds(doc, childId)).map(p => apply(child.transform, p))
  })
  return points.length ? bounds(points) : referenceLocalBounds(n)
}

function expectSelectionParity(doc: DesignDocument, ids: readonly string[]): void {
  for (const id of ids) expectExact(selectionLocalBounds(doc, id), referenceSelectionLocalBounds(doc, id))
}

function makeDoc(nodes: DesignNode[], roots = nodes.map(n => n.id)): DesignDocument {
  const doc = blank('scene-selection-parity')
  doc.pages[0].id = 'page'
  doc.pages[0].children = roots
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  return doc
}

test('scene() scalar corner bounds match boxPoints/apply/bounds for rotations, scales, negatives, skew and zero sizes', () => {
  const transforms: Matrix[] = [
    [1, 0, 0, 1, 0, 0],
    [1, 0, 0, 1, 12.5, -37.25],
    rotate(37),
    multiply(translate(80, -40), rotate(-123.5)),
    multiply(translate(5, 7), multiply(rotate(19), [2.5, 0, 0, 0.5, 0, 0])),
    multiply(translate(-20, 14), multiply(rotate(-64), [-2, 0, 0, -1.5, 0, 0])),
    [1, 0.75, -0.25, 1, 3, 4],
    [0, 1, -1, 0, -0, 0],
    [1e-9, 0, 0, 1e-9, 1e6, -1e6],
    [1e12, 0, 0, -1e12, 0, 0],
  ]
  const sizes: [number, number][] = [[120.5, 64.25], [0, 30], [40, 0], [0, 0], [-0, -0], [-12.5, 7.125]]
  const nodes: DesignNode[] = []
  for (let i = 0; i < transforms.length; i++) {
    for (let j = 0; j < sizes.length; j++) {
      const n = node('rectangle', 0, 0, sizes[j][0], sizes[j][1])
      n.id = `r${i}_${j}`
      n.transform = [...transforms[i]] as Matrix
      nodes.push(n)
    }
  }
  const doc = makeDoc(nodes)
  expectSceneParity(doc, 'page')
  expectSceneParity(doc, 'page', undefined, true)
})

test('scene() stroke padding matches filter/map stroke widths for every stroke option', () => {
  const alignments: Stroke['align'][] = ['inside', 'center', 'outside']
  const nodes: DesignNode[] = []
  let index = 0
  const add = (configure: (n: DesignNode) => void) => {
    const n = node(index % 3 === 1 ? 'frame' : index % 3 === 2 ? 'section' : 'rectangle', 0, 0, 50 + index, 30 + index)
    n.id = `s${index}`
    n.transform = multiply(translate(index * 13.5, -index * 7.25), rotate(index * 17 - 40))
    configure(n)
    nodes.push(n)
    index++
  }
  add(n => { n.strokes = [] })
  for (const align of alignments) {
    add(n => { const s = stroke('#112233', 3.5); s.align = align; n.strokes = [s] })
    add(n => {
      const visible = stroke('#112233', 4); visible.align = align
      const hidden = { ...stroke('#112233', 50), align, visible: false }
      n.strokes = [hidden, visible]
    })
    add(n => {
      const profiled = stroke('#112233', 2)
      profiled.align = align
      profiled.widthProfile = [{ position: 0, left: 0.25, right: 1.5 }, { position: 1, left: 3, right: 0 }]
      n.strokes = [profiled, { ...stroke('#112233', 99), visible: false }]
    })
    add(n => {
      const weighted = stroke('#112233', 1)
      weighted.align = align
      weighted.sideWeights = [0.5, 2.25, 3, 0]
      n.strokes = [weighted]
    })
    add(n => {
      n.strokeWeights = [1, 4, 2, 0.25]
      const s = stroke('#112233', 6); s.align = align
      n.strokes = [s]
    })
    add(n => {
      // A stroke's own sideWeights override the node-level strokeWeights.
      n.strokeWeights = [9, 9, 9, 9]
      const s = stroke('#112233', 6); s.align = align
      s.sideWeights = [0, 0.125, 2.5, 0]
      n.strokes = [s, { ...stroke('#112233', 12), visible: false }]
    })
    add(n => {
      const zero = stroke('#112233', 0); zero.align = align
      n.strokes = [zero]
    })
    add(n => {
      const flat = stroke('#112233', 5); flat.align = align
      flat.widthProfile = [{ position: 0, left: 0, right: 0 }, { position: 1, left: 0, right: 0 }]
      n.strokes = [flat]
    })
  }
  const doc = makeDoc(nodes)
  expectSceneParity(doc, 'page')
})

test('scene() and selectionLocalBounds match reference for nested/hidden/boolean/smart-layout groups', () => {
  const leaf = (id: string, x: number, y: number, w: number, h: number, deg: number, sx = 1, sy = 1) => {
    const n = node('rectangle', 0, 0, w, h)
    n.id = id
    n.transform = multiply(translate(x, y), multiply(rotate(deg), [sx, 0, 0, sy, 0, 0]))
    return n
  }
  const hiddenLeaf = leaf('hidden', 50, 60, 80, 90, 15)
  hiddenLeaf.visible = false
  const zeroLeaf = leaf('zero', -30, 12, 0, 42, -25)
  const a = leaf('a', 10, 20, 120, 60, 24, -1, 1.5)
  const b = leaf('b', -40, 15, 33.5, 77.25, -58, 2, -0.5)
  const mid = node('group', 3, 4, 9, 9)
  mid.id = 'mid'
  mid.transform = multiply(translate(-12, 8), rotate(33))
  mid.strokes = [stroke('#223344', 2)]
  mid.children = ['a', 'b', 'hidden', 'zero', 'missing']
  const booleanGroup = node('group', 5, 6, 30, 40)
  booleanGroup.id = 'boolean'
  booleanGroup.booleanOperation = 'union'
  booleanGroup.transform = multiply(translate(90, -20), rotate(-12))
  booleanGroup.children = ['a']
  const smart = node('group', 7, 8, 48, 36)
  smart.id = 'smart'
  smart.transform = multiply(translate(12, 30), rotate(41))
  smart.children = ['mid', 'a']
  const hiddenGroup = node('group', 1, 2, 20, 20)
  hiddenGroup.id = 'hiddenGroup'
  hiddenGroup.visible = false
  hiddenGroup.children = ['b']
  const empty = node('group', 0, 0, 11.5, 22.25)
  empty.id = 'empty'
  empty.transform = multiply(translate(-80, 45), rotate(-71))
  const inner = node('group', 0, 0, 2, 2)
  inner.id = 'inner'
  inner.children = ['empty', 'hiddenGroup']
  const outer = node('group', 0, 0, 1, 1)
  outer.id = 'outer'
  outer.transform = multiply(translate(5, -6), rotate(12))
  outer.children = ['inner', 'mid', 'boolean', 'smart', 'hidden', 'zero']
  const doc = makeDoc([outer, inner, mid, a, b, hiddenLeaf, zeroLeaf, booleanGroup, smart, hiddenGroup, empty])
  doc.pages[0].id = 'page'
  ;(doc as unknown as { designSystem: unknown }).designSystem = {
    sketchContainers: { nodeMetadata: { smart: { bindings: { sketchSmartLayout: 'stack' } } } },
  }
  expectSceneParity(doc, 'page')
  expectSceneParity(doc, 'page', undefined, true)
  expectSceneParity(doc, 'page', new Set(['outer', 'mid', 'a']))
  // Every node in the tree: grouped, boolean, smart-layout, empty, hidden and leaves.
  expectSelectionParity(doc, Object.keys(doc.nodes))
  const entries = [
    { id: 'outer', matrix: multiply(translate(100, 50), rotate(20)) },
    { id: 'mid', matrix: multiply(translate(-40, 70), rotate(-35)) },
    { id: 'boolean', matrix: multiply(translate(8, -22), rotate(17)) },
  ]
  const members = selectionOutlineMembers(doc, entries)
  expectExact(members, entries.map(entry => ({
    id: entry.id,
    matrix: entry.matrix,
    corners: boxPoints(referenceSelectionLocalBounds(doc, entry.id)).map(point => apply(entry.matrix, point)),
  })))
  for (const entry of entries) {
    expectExact(selectionMemberCorners(doc, entry.id, entry.matrix), boxPoints(referenceSelectionLocalBounds(doc, entry.id)).map(point => apply(entry.matrix, point)))
  }
})

test('scene() and selectionLocalBounds match reference for networks, curves and complex nodes', () => {
  const vector = node('vector', 80.125, 5.5, 30, 40)
  vector.id = 'network'
  vector.transform = multiply(translate(-5, 6), multiply(rotate(22), [1.5, 0, 0, -1, 0, 0]))
  vector.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 30, y: 40 }, { id: 'v3', x: 55, y: -10 }],
    edges: [
      { id: 'e1', from: 'v1', to: 'v2', c1: { x: 22.125, y: -4.75 }, c2: { x: -3.5, y: 45.125 } },
      { id: 'e2', from: 'v2', to: 'v3', c1: { x: 44, y: 12 } },
      { id: 'e3', from: 'v3', to: 'v1' },
    ],
  }
  vector.strokes = [stroke('#112233', 2.5)]
  const curve = figmaFixture('curve')
  const curveNode = Object.values(curve.nodes).find(n => n.kind === 'vector')!
  const ellipse = node('ellipse', 20, -10, 90, 55)
  ellipse.id = 'ellipse'
  ellipse.transform = multiply(translate(14, -25), rotate(-33))
  ellipse.arc = { startAngle: -1.25, sweepAngle: 4.75, innerRadius: 0.35 }
  const star = node('star', -40, 30, 70, 80)
  star.id = 'star'
  star.points = 7
  star.innerRadius = 0.42
  star.cornerRadius = 6
  star.transform = multiply(translate(33, 41), rotate(52))
  const line = node('line', 0, 0, 120, -45)
  line.id = 'line'
  line.transform = multiply(translate(-60, 30), rotate(-14))
  line.strokes = [{ ...stroke('#112233', 4), sideWeights: [1, 2, 3, 4] }]
  const offset = node('rectangle', 12, 34, 60, 40)
  offset.id = 'offset'
  offset.network = { fillRule: 'evenodd', vertices: [{ id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 60, y: 40 }], edges: [{ id: 'pe', from: 'p1', to: 'p2' }] }
  offset.pathOffset = 4
  const zeroOffset = node('rectangle', -8, -9, 25, 35)
  zeroOffset.id = 'zeroOffset'
  zeroOffset.transform = multiply(translate(11, 22), rotate(7))
  zeroOffset.pathOffset = 0
  const dynamic = node('vector', 5, 6, 44, 33)
  dynamic.id = 'dynamic'
  dynamic.transform = multiply(translate(-17, 9), rotate(-21))
  dynamic.dynamicStroke = { frequency: 0.5, wiggle: 2, smoothen: 0.25 }
  const group = node('group', 0, 0, 4, 4)
  group.id = 'curveGroup'
  group.transform = multiply(translate(18, -7), rotate(29))
  group.children = ['network', 'ellipse', 'star', 'line', 'offset', 'zeroOffset', 'dynamic']
  const doc = makeDoc([group, vector, ellipse, star, line, offset, zeroOffset, dynamic])
  doc.pages[0].id = 'page'
  expectSceneParity(doc, 'page')
  expectSceneParity(doc, 'page', undefined, true)
  expectSelectionParity(doc, Object.keys(doc.nodes))
  // Curve fixture from the real Figma fixture also uses kernel extrema.
  const curvePage = curve.pages[0].id
  expectSceneParity(curve, curvePage)
  expectSelectionParity(curve, [curveNode.id])
})

test('selectionLocalBounds reads live mutable drafts exactly like the allocation-heavy reference', () => {
  const doc = blank('mutable-draft')
  doc.pages[0].id = 'page'
  const group = node('group', 0, 0, 4, 4)
  group.id = 'group'
  const mid = node('group', 1, 2, 3, 3)
  mid.id = 'mid'
  const a = node('rectangle', 0, 0, 20, 30)
  a.id = 'a'
  a.transform = [1, 0, 0, 1, 10, 20]
  const b = node('ellipse', 0, 0, 15, 25)
  b.id = 'b'
  b.transform = multiply(translate(30, 40), rotate(30))
  const c = node('rectangle', 4, 5, 0, 40)
  c.id = 'c'
  c.transform = [0, -1, 1, 0, 7, 8]
  group.children = ['mid', 'c']
  mid.children = ['a', 'b']
  doc.nodes = { group, mid, a, b, c }
  doc.pages[0].children = ['group']
  const ids = ['group', 'mid', 'a', 'b', 'c'] as const
  const check = () => expectSelectionParity(doc, ids)
  check()
  a.transform[4] += 25
  check()
  b.visible = false
  check()
  b.visible = true
  b.width = 0
  b.height = 0
  check()
  mid.transform = multiply(translate(100, -30), [-1, 0, 0, -2, 0, 0])
  check()
  c.visible = false
  c.transform[5] = -50
  check()
  group.children.push('a')
  check()
  group.children.reverse()
  check()
  group.children.splice(1, 1)
  check()
  group.booleanOperation = 'subtract'
  check()
  group.booleanOperation = undefined
  a.visible = false
  b.visible = false
  expectExact(selectionLocalBounds(doc, 'group'), referenceSelectionLocalBounds(doc, 'group'))
})
