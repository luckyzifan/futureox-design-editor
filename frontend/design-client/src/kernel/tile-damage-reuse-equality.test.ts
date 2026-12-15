import { describe, expect, test } from 'vitest'
import { documentPatch, applyDocumentPatch, sameTopologyTransition } from '../document-patch'
import { freezeOwnedDocument } from '../immutable-document'
import { blank, effect as makeEffect, node as makeNode, paint, stroke, type DesignDocument, type DesignNode, type Effect, type Kind, type Matrix, type Stroke } from '../model'
import { computeLocalizedDocumentDamage } from './tile-damage-reuse'
import { computeLocalizedDocumentDamageReference } from './tile-damage-reuse.reference'

type Bounds = { x: number; y: number; width: number; height: number }

function expectExact(actual: Bounds | null, expected: Bounds | null, label: string) {
  if (expected === null) {
    expect(actual, label).toBeNull()
    return
  }
  expect(actual, label).not.toBeNull()
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    if (!Object.is(actual![key], expected[key])) {
      throw new Error(`${label}.${key} differs: ${actual![key]} vs ${expected[key]}`)
    }
  }
}

function assertSameDamage(prevDoc: DesignDocument, nextDoc: DesignDocument, pageId: string, label: string) {
  expectExact(
    computeLocalizedDocumentDamage(prevDoc, nextDoc, pageId),
    computeLocalizedDocumentDamageReference(prevDoc, nextDoc, pageId),
    `${label} forward`,
  )
  expectExact(
    computeLocalizedDocumentDamage(nextDoc, prevDoc, pageId),
    computeLocalizedDocumentDamageReference(nextDoc, prevDoc, pageId),
    `${label} reverse`,
  )
}

function mulberry32(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomEffect(rng: () => number): Effect {
  const roll = rng()
  const kind = roll < 0.45 ? 'shadow' : roll < 0.7 ? 'blur' : roll < 0.8 ? 'background-blur'
    : roll < 0.86 ? 'glass' : roll < 0.9 ? 'noise' : roll < 0.94 ? 'zoom-blur' : 'gaussian-blur'
  const effect = makeEffect(kind)
  effect.visible = rng() > 0.15
  effect.radius = rng() < 0.2 ? 0 : Math.round(rng() * 24 * 10) / 10
  effect.x = rng() < 0.5 ? 0 : (rng() - 0.5) * 18
  effect.y = rng() < 0.5 ? 0 : (rng() - 0.5) * 18
  effect.spread = rng() < 0.5 ? 0 : rng() * 8
  if (kind === 'zoom-blur') effect.zoomBlur = { amount: rng() * 8, center: [0.5, 0.5] }
  if (kind === 'glass') effect.amount = rng() * 6
  return effect
}

function randomStroke(rng: () => number): Stroke {
  const s = stroke('#222222', Math.round(rng() * 12 * 10) / 10)
  s.visible = rng() > 0.2
  const align = rng()
  s.align = align < 0.33 ? 'center' : align < 0.66 ? 'inside' : 'outside'
  s.join = rng() < 0.5 ? 'miter' : 'round'
  s.miterLimit = 2 + rng() * 8
  if (rng() < 0.08) s.startMarker = 'triangle'
  return s
}

function randomTransform(rng: () => number, x: number, y: number): Matrix {
  const roll = rng()
  if (roll < 0.55) return [1, 0, 0, 1, x, y]
  if (roll < 0.8) {
    const angle = (rng() - 0.5) * Math.PI
    return [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), x, y]
  }
  if (roll < 0.93) {
    const sx = 0.25 + rng() * 2.5, sy = 0.25 + rng() * 2.5
    const angle = (rng() - 0.5) * Math.PI
    const c = Math.cos(angle), s = Math.sin(angle)
    return [c * sx, s * sx, -s * sy, c * sy, x, y]
  }
  if (roll < 0.97) return [-1.3, 0.2, 0.4, 0.9, x, y]
  if (roll < 0.985) return [1e308, 0, 0, 1, x, y]
  return [1, 0.0000001, -0.0000002, 1.0000003, x, y]
}

function buildRandomDocument(seed: number): { doc: DesignDocument; pageId: string; allIds: string[] } {
  const rng = mulberry32(seed)
  const doc = blank(`Equality Sweep ${seed}`)
  const pageId = doc.pages[0].id
  const allIds: string[] = []
  if (rng() < 0.25) {
    // Second page with an unrelated node keeps multi-page scans on the same path.
    const other = makeNode('rectangle', 0, 0, 40, 40)
    doc.nodes[other.id] = other
    doc.pages.push({ id: `${pageId}-other`, name: 'Other', children: [other.id], background: '#ffffff' })
  }
  const total = 35 + Math.floor(rng() * 55)
  const addNode = (depth: number, parentIsolated: boolean): string => {
    const inPassThrough = !parentIsolated && rng() < 0.55
    const kindRoll = rng()
    const kind: Kind = kindRoll < 0.45 ? 'rectangle' : kindRoll < 0.62 ? 'ellipse'
      : kindRoll < 0.82 ? 'frame' : kindRoll < 0.94 ? 'group' : 'text'
    const x = (rng() - 0.3) * 900, y = (rng() - 0.3) * 900
    const n = makeNode(kind, x, y, 20 + rng() * 260, 20 + rng() * 220)
    n.transform = randomTransform(rng, x, y)
    if (inPassThrough) n.blend = 'pass-through'
    else if (rng() < 0.4) n.blend = 'normal'
    if (kind === 'frame') n.clip = rng() < 0.7
    if (rng() < 0.05) n.mask = true
    n.visible = rng() > 0.12
    if (rng() < 0.35) n.effects = [randomEffect(rng)]
    if (rng() < 0.15) n.effects = [...n.effects, randomEffect(rng)]
    if (rng() < 0.3) n.strokes = [randomStroke(rng)]
    if (n.strokes.length && rng() < 0.1) {
      n.strokes = [...n.strokes, randomStroke(rng)]
      n.strokeWeights = [2, 3, 4, 1]
    }
    if (kind === 'text') {
      n.text = rng() < 0.6 ? 'Aa' : ''
      n.fontSize = 12 + rng() * 24
      if (rng() < 0.3) n.textRuns = [{ start: 0, end: 1, fontSize: 18 + rng() * 12 }] as DesignNode['textRuns']
    }
    if (rng() < 0.25) n.fills = [{ ...paint('#336699'), color: `#${Math.floor(rng() * 0xffffff).toString(16).padStart(6, '0')}` }]
    doc.nodes[n.id] = n
    allIds.push(n.id)
    const isContainer = kind === 'frame' || kind === 'group'
    if (isContainer && depth < 3 && rng() < 0.75) {
      const count = 1 + Math.floor(rng() * Math.min(6, Math.max(1, total - allIds.length)))
      const childIds: string[] = []
      for (let i = 0; i < count && allIds.length < total; i++) childIds.push(addNode(depth + 1, n.blend !== 'pass-through'))
      n.children = childIds
    }
    return n.id
  }
  const rootIds: string[] = []
  const rootCount = 1 + Math.floor(rng() * 3)
  for (let i = 0; i < rootCount && allIds.length < total; i++) rootIds.push(addNode(0, false))
  doc.pages[0].children = rootIds
  freezeOwnedDocument(doc)
  return { doc, pageId, allIds }
}

function patchNodes(doc: DesignDocument, updates: Record<string, DesignNode | undefined>): DesignDocument {
  const nodes = { ...doc.nodes }
  for (const [id, value] of Object.entries(updates)) {
    if (value) nodes[id] = value
    else delete nodes[id]
  }
  return { ...doc, nodes }
}

function nextRevision(doc: DesignDocument, next: DesignDocument, mode: 'witness' | 'spread' | 'clone'): DesignDocument {
  if (mode === 'witness') {
    const patch = documentPatch(doc, next)
    const applied = applyDocumentPatch(doc, patch)
    freezeOwnedDocument(applied)
    return applied
  }
  const frozen = mode === 'clone' ? (structuredClone(next) as DesignDocument) : next
  freezeOwnedDocument(frozen)
  return frozen
}

describe('#1507 computeLocalizedDocumentDamage exactness sweep against pre-optimization algorithm', () => {
  test('randomized representative documents and transitions match exactly', () => {
    let reusedTopology = 0
    let bothNull = 0
    let bothLocalized = 0
    const modes: ('witness' | 'spread' | 'clone')[] = ['witness', 'witness', 'witness', 'spread', 'clone']
    for (let seed = 1; seed <= 160; seed++) {
      const rng = mulberry32(seed * 7919)
      const { doc, pageId, allIds } = buildRandomDocument(seed)
      for (let step = 0; step < 3; step++) {
        const id = allIds[Math.floor(rng() * allIds.length)]
        const old = doc.nodes[id]
        if (!old) continue
        const roll = rng()
        const updated: DesignNode = { ...old }
        if (roll < 0.28) {
          updated.transform = randomTransform(rng, rng() * 400 - 100, rng() * 400 - 100)
        } else if (roll < 0.48) {
          updated.width = old.width + (rng() - 0.5) * 120
          updated.height = old.height + (rng() - 0.5) * 120
        } else if (roll < 0.62) {
          updated.fills = [{ ...paint('#abcdef'), color: '#123456' }]
          updated.opacity = rng()
        } else if (roll < 0.74) {
          updated.effects = [...old.effects, randomEffect(rng)]
        } else if (roll < 0.84) {
          updated.strokes = [...old.strokes, randomStroke(rng)]
        } else if (roll < 0.92) {
          updated.visible = !old.visible
        } else if (roll < 0.97) {
          updated.blend = old.blend === 'pass-through' ? 'normal' : 'pass-through'
        } else {
          updated.effects = old.effects.map(e => ({ ...e, radius: (e.radius || 0) + 3 }))
        }
        const updates: Record<string, DesignNode> = { [id]: updated }
        if (rng() < 0.25) {
          const secondId = allIds[Math.floor(rng() * allIds.length)]
          const second = doc.nodes[secondId]
          if (second && secondId !== id) updates[secondId] = { ...second, opacity: 1 - second.opacity }
        }
        if (rng() < 0.18) {
          const parentId = allIds.find(candidate => doc.nodes[candidate]?.children.length >= 2)
          if (parentId) {
            const parent = doc.nodes[parentId]
            const children = [...parent.children]
            const a = Math.floor(rng() * children.length)
            const b = Math.floor(rng() * children.length)
            if (a !== b) {
              const [moved] = children.splice(a, 1)
              children.splice(b, 0, moved)
              updates[parentId] = { ...(updates[parentId] ?? parent), children }
            }
          }
        }
        const candidate = patchNodes(doc, updates)
        const mode = modes[seed % modes.length]
        const next = nextRevision(doc, candidate, mode)
        if (sameTopologyTransition(doc, next)) reusedTopology++
        const prevReference = computeLocalizedDocumentDamageReference(doc, next, pageId)
        const nextReference = computeLocalizedDocumentDamageReference(next, doc, pageId)
        if (prevReference === null) bothNull++
        else bothLocalized++
        assertSameDamage(doc, next, pageId, `seed=${seed} step=${step} mode=${mode}`)
        // Undo symmetry also holds against the reference.
        expectExact(computeLocalizedDocumentDamage(doc, next, pageId), nextReference, `seed=${seed} symmetry`)
        expectExact(computeLocalizedDocumentDamage(doc, next, pageId), computeLocalizedDocumentDamage(doc, next, pageId), `seed=${seed} stable`)
      }
    }
    expect(reusedTopology).toBeGreaterThan(30)
    expect(bothLocalized).toBeGreaterThan(30)
    expect(bothNull).toBeGreaterThan(0)
  })

  test('covers nested scaled foreground-effect ancestors, hidden affected subtrees, pass-through backdrop readers, and non-shared clones', () => {
    const build = () => {
      const doc = blank('Ancestor Halo Exactness')
      const pageId = doc.pages[0].id
      const root = makeNode('frame', 0, 0, 1600, 1200)
      root.blend = 'normal'
      root.clip = true
      const rootBlur = makeEffect('blur')
      rootBlur.radius = 6
      const rootShadow = makeEffect('shadow')
      rootShadow.radius = 4
      rootShadow.x = 2
      rootShadow.y = -3
      root.effects = [rootBlur, rootShadow]
      root.transform = [1.3, 0.2, -0.1, 0.7, 40, 30]
      const group = makeNode('group', 10, 20, 600, 500)
      group.blend = 'normal'
      const groupBlur = makeEffect('blur')
      groupBlur.radius = 3.5
      const groupShadow = makeEffect('shadow')
      groupShadow.radius = 7
      groupShadow.spread = 1.5
      group.effects = [groupShadow, groupBlur]
      group.transform = [0.9, 0.15, -0.25, 1.1, 15, -8]
      const leaf = makeNode('rectangle', 30, 40, 120, 80)
      leaf.transform = [0.8660254, 0.5, -0.5, 0.8660254, 30, 40]
      leaf.effects = [makeEffect('shadow')]
      leaf.effects[0].radius = 5
      const hiddenLeaf = makeNode('rectangle', 300, 300, 50, 40)
      hiddenLeaf.visible = false
      group.children = [leaf.id, hiddenLeaf.id]
      // Pass-through sibling with a background-blur reader (far away so it does not overlap).
      const passGroup = makeNode('group', 2200, 200, 400, 300)
      passGroup.blend = 'pass-through'
      const reader = makeNode('rectangle', 0, 0, 200, 150)
      const bg = makeEffect('background-blur')
      bg.radius = 9
      reader.effects = [bg]
      passGroup.children = [reader.id]
      root.children = [group.id, passGroup.id]
      doc.nodes = {
        [root.id]: root,
        [group.id]: group,
        [leaf.id]: leaf,
        [hiddenLeaf.id]: hiddenLeaf,
        [passGroup.id]: passGroup,
        [reader.id]: reader,
      }
      doc.pages[0].children = [root.id]
      freezeOwnedDocument(doc)
      return { doc, pageId, rootId: root.id, leafId: leaf.id, hiddenLeafId: hiddenLeaf.id, readerId: reader.id }
    }
    for (const mode of ['witness', 'spread', 'clone'] as const) {
      const { doc, pageId, rootId, leafId, hiddenLeafId } = build()
      // Deep leaf rotation inside nested scaled blur ancestors.
      const rotatedLeaf = { ...doc.nodes[leafId], transform: [0.5, 0.8660254, -0.8660254, 0.5, 60, 70] as Matrix }
      const leafNext = nextRevision(doc, patchNodes(doc, { [leafId]: rotatedLeaf }), mode)
      assertSameDamage(doc, leafNext, pageId, `nested halo ${mode}`)
      expect(computeLocalizedDocumentDamage(doc, leafNext, pageId)).not.toBeNull()
      // Editing a hidden leaf keeps the includeHiddenAffected retry path.
      const hiddenMoved = { ...doc.nodes[hiddenLeafId], transform: [1, 0, 0, 1, 333, 344] as Matrix }
      const hiddenNext = nextRevision(doc, patchNodes(doc, { [hiddenLeafId]: hiddenMoved }), mode)
      assertSameDamage(doc, hiddenNext, pageId, `hidden leaf ${mode}`)
      // Root artboard rotation keeps the whole subtree affected and exercises topology reuse.
      const rootRotated = { ...doc.nodes[rootId], transform: [-0.6, 0.8, -0.8, -0.6, 120, 240] as Matrix }
      const rootNext = nextRevision(doc, patchNodes(doc, { [rootId]: rootRotated }), mode)
      assertSameDamage(doc, rootNext, pageId, `root rotate ${mode}`)
      expect(computeLocalizedDocumentDamage(doc, rootNext, pageId)).not.toBeNull()
    }
  })

  test('9,403-node root-artboard transitions match the pre-optimization algorithm and stay faster', () => {
    const doc = blank('9,403 Node Exactness + Benchmark')
    const pageId = doc.pages[0].id
    const artboard = makeNode('frame', 0, 0, 1600, 12000)
    artboard.blend = 'normal'
    artboard.clip = true
    const sections: string[] = []
    const leaves: string[] = []
    for (let s = 0; s < 20; s++) {
      const section = makeNode('frame', (s % 4) * 400, Math.floor(s / 4) * 2400, 384, 2320)
      if (s % 3 === 0) {
        const shadow = makeEffect('shadow')
        shadow.radius = 12
        shadow.x = 4
        shadow.y = 6
        shadow.spread = 2
        section.effects = [shadow]
      }
      const group = makeNode('group', 8, 8, 368, 2304)
      group.blend = 'normal'
      const children: string[] = []
      const count = s === 19 ? 470 : 468
      for (let c = 0; c < count; c++) {
        const leaf = makeNode(c % 10 < 7 ? 'rectangle' : 'ellipse', (c % 4) * 90 + 6, Math.floor(c / 4) * 20 + 6, 80, 16)
        if (c % 11 === 0) {
          const st = stroke('#000000', 2)
          st.visible = true
          leaf.strokes = [st]
        }
        if (c % 23 === 0) {
          const sh = makeEffect('shadow')
          sh.radius = 4
          sh.x = 1
          sh.y = 2
          sh.spread = 0
          leaf.effects = [sh]
        }
        if (c % 13 === 0) {
          const a = 0.2 + (c % 7) * 0.05
          leaf.transform = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), (c % 4) * 90 + 6, Math.floor(c / 4) * 20 + 6]
        }
        doc.nodes[leaf.id] = leaf
        children.push(leaf.id)
        leaves.push(leaf.id)
      }
      group.children = children
      doc.nodes[group.id] = group
      section.children = [group.id]
      doc.nodes[section.id] = section
      sections.push(section.id)
    }
    artboard.children = sections
    doc.nodes[artboard.id] = artboard
    doc.pages[0].children = [artboard.id]
    freezeOwnedDocument(doc)
    expect(Object.keys(doc.nodes)).toHaveLength(9403)

    const angle = Math.PI / 7
    const rotateNode: DesignNode = {
      ...doc.nodes[artboard.id],
      transform: [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 40, 60],
    }
    const rotated = nextRevision(doc, patchNodes(doc, { [artboard.id]: rotateNode }), 'witness')
    const fillTarget = leaves[1000]
    const filled = nextRevision(doc, patchNodes(doc, {
      [fillTarget]: { ...doc.nodes[fillTarget], fills: [{ ...paint('#1288ff'), color: '#1288ff' }] },
    }), 'witness')
    const moveTarget = leaves[2000]
    const moved = nextRevision(doc, patchNodes(doc, {
      [moveTarget]: { ...doc.nodes[moveTarget], transform: [1, 0, 0, 1, 77, 88] },
    }), 'witness')
    const scenarios: [string, DesignDocument, DesignDocument][] = [
      ['root-rotate', doc, rotated],
      ['root-rotate-undo', rotated, doc],
      ['deep-fill-edit', doc, filled],
      ['deep-child-move', doc, moved],
    ]
    const report: Record<string, { beforeMs: number; afterMs: number; exact: boolean }> = {}
    let minBefore = 0
    let minAfter = 0
    for (const [name, prev, next] of scenarios) {
      const expected = computeLocalizedDocumentDamageReference(prev, next, pageId)
      expect(expected, name).not.toBeNull()
      const actual = computeLocalizedDocumentDamage(prev, next, pageId)
      expectExact(actual, expected, name)
      // Interleaved warmups + minimum of 5 keeps the comparison load-tolerant.
      computeLocalizedDocumentDamageReference(prev, next, pageId)
      computeLocalizedDocumentDamage(prev, next, pageId)
      let bestBefore = Infinity
      let bestAfter = Infinity
      for (let i = 0; i < 5; i++) {
        let t0 = performance.now()
        computeLocalizedDocumentDamageReference(prev, next, pageId)
        bestBefore = Math.min(bestBefore, performance.now() - t0)
        t0 = performance.now()
        computeLocalizedDocumentDamage(prev, next, pageId)
        bestAfter = Math.min(bestAfter, performance.now() - t0)
      }
      report[name] = { beforeMs: +bestBefore.toFixed(2), afterMs: +bestAfter.toFixed(2), exact: true }
      if (name === 'root-rotate') {
        minBefore = bestBefore
        minAfter = bestAfter
      }
    }
    expect(minAfter, JSON.stringify(report)).toBeLessThan(minBefore * 0.75)
    expect(report['root-rotate'].exact && report['root-rotate-undo'].exact &&
      report['deep-fill-edit'].exact && report['deep-child-move'].exact).toBe(true)
  })
})
