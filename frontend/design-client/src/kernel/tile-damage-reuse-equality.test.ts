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

describe('#1507 page topology cache invalidation and witness inheritance', () => {
  function buildGroupedScene() {
    const doc = blank('Topology Cache Chain')
    const pageId = doc.pages[0].id
    const artboard = makeNode('frame', 0, 0, 1200, 900)
    artboard.blend = 'normal'
    artboard.clip = true
    const group = makeNode('group', 20, 20, 400, 300)
    group.blend = 'pass-through'
    const a = makeNode('rectangle', 10, 10, 60, 40)
    const b = makeNode('rectangle', 120, 30, 50, 50)
    const c = makeNode('ellipse', 240, 180, 70, 30)
    group.children = [a.id, b.id, c.id]
    const distant = makeNode('rectangle', 900, 700, 80, 60)
    const shadowGroup = makeNode('group', 100, 100, 200, 200)
    shadowGroup.blend = 'normal'
    const shadow = makeEffect('shadow')
    shadow.radius = 8
    shadow.x = 2
    shadow.y = 3
    shadowGroup.effects = [shadow]
    const d = makeNode('rectangle', 10, 10, 40, 40)
    shadowGroup.children = [d.id]
    artboard.children = [group.id, distant.id, shadowGroup.id]
    doc.nodes = {
      [artboard.id]: artboard,
      [group.id]: group,
      [a.id]: a,
      [b.id]: b,
      [c.id]: c,
      [distant.id]: distant,
      [shadowGroup.id]: shadowGroup,
      [d.id]: d,
    }
    doc.pages[0].children = [artboard.id]
    freezeOwnedDocument(doc)
    return {
      doc,
      pageId,
      ids: { artboard: artboard.id, group: group.id, a: a.id, b: b.id, c: c.id, distant: distant.id, shadowGroup: shadowGroup.id, d: d.id },
    }
  }

  function witnessEdit(prev: DesignDocument, updates: Record<string, DesignNode | undefined>): DesignDocument {
    return nextRevision(prev, patchNodes(prev, updates), 'witness')
  }

  test('inherits witness-scanned topology along an edit chain and refreshes when backdrop readers appear or disappear', () => {
    const { doc, pageId, ids } = buildGroupedScene()
    const chain: DesignDocument[] = [doc]
    const step = (next: DesignDocument, label: string, localized: boolean | null) => {
      const prev = chain[chain.length - 1]
      assertSameDamage(prev, next, pageId, label)
      const damage = computeLocalizedDocumentDamage(prev, next, pageId)
      if (localized === true) expect(damage, label).not.toBeNull()
      else if (localized === false) expect(damage, label).toBeNull()
      chain.push(next)
    }
    let prev = chain[0]
    step(witnessEdit(prev, { [ids.a]: { ...prev.nodes[ids.a], transform: [1, 0, 0, 1, 34, 28] } }),
      'step 1 nested leaf move', true)
    prev = chain[1]
    const shadow = prev.nodes[ids.shadowGroup].effects[0]
    step(witnessEdit(prev, { [ids.shadowGroup]: { ...prev.nodes[ids.shadowGroup], effects: [{ ...shadow, radius: 14 }] } }),
      'step 2 shadow ancestor edit', true)
    prev = chain[2]
    // Add a background-blur reader to an unchanged-then-changed leaf: the same
    // transition is rejected, and the following edit must observe the new reader.
    const blur = makeEffect('background-blur')
    blur.radius = 6
    step(witnessEdit(prev, { [ids.b]: { ...prev.nodes[ids.b], effects: [...prev.nodes[ids.b].effects, blur] } }),
      'step 3 backdrop reader added', false)
    prev = chain[3]
    step(witnessEdit(prev, { [ids.distant]: { ...prev.nodes[ids.distant], transform: [1, 0, 0, 1, 920, 720] } }),
      'step 4 edit beside unchanged reader', true)
    prev = chain[4]
    step(witnessEdit(prev, {
      [ids.b]: { ...prev.nodes[ids.b], effects: prev.nodes[ids.b].effects.filter(effect => effect.kind !== 'background-blur') },
    }), 'step 5 backdrop reader removed', false)
    prev = chain[5]
    step(witnessEdit(prev, { [ids.c]: { ...prev.nodes[ids.c], transform: [1, 0, 0, 1, 252, 194] } }),
      'step 6 edit after reader removal', true)
    prev = chain[6]
    const angle = Math.PI / 9
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    step(witnessEdit(prev, {
      [ids.artboard]: { ...prev.nodes[ids.artboard], transform: [cos, sin, -sin, cos, 15, 25] },
    }), 'step 7 root artboard rotate', true)
    prev = chain[7]
    // Child permutation inside the artboard exercises topology reuse with displaced roots.
    const children = prev.nodes[ids.artboard].children
    step(witnessEdit(prev, {
      [ids.artboard]: { ...prev.nodes[ids.artboard], children: [children[2], children[0], children[1]] },
    }), 'step 8 child permutation', null)
    // Cached transitions stay exact after later revisions populate the cache.
    assertSameDamage(chain[1], chain[2], pageId, 'replay step 2')
    assertSameDamage(chain[4], chain[5], pageId, 'replay step 5')
    assertSameDamage(chain[6], chain[7], pageId, 'replay step 7')
  })

  test('does not reuse cached topology across cloned, reordered, or unpublished draft documents', () => {
    const { doc, pageId, ids } = buildGroupedScene()
    const moved = witnessEdit(doc, { [ids.a]: { ...doc.nodes[ids.a], transform: [1, 0, 0, 1, 38, 32] } })
    const first = computeLocalizedDocumentDamage(doc, moved, pageId)
    expect(first).not.toBeNull()
    assertSameDamage(doc, moved, pageId, 'initial cached pair')

    // Structured-cloned immutable snapshots carry no transition witness.
    const clonedBase = structuredClone(doc) as DesignDocument
    freezeOwnedDocument(clonedBase)
    const clonedNext = patchNodes(clonedBase, {
      [ids.c]: { ...clonedBase.nodes[ids.c], transform: [1, 0, 0, 1, 262, 192] },
    })
    freezeOwnedDocument(clonedNext)
    assertSameDamage(clonedBase, clonedNext, pageId, 'structured clone pair')
    expect(computeLocalizedDocumentDamage(clonedBase, clonedNext, pageId)).not.toBeNull()

    // Reordered page roots on a new immutable object must build a fresh scan.
    const reorderedBase: DesignDocument = {
      ...doc,
      pages: [{ ...doc.pages[0], children: [...doc.pages[0].children].reverse() }],
    }
    freezeOwnedDocument(reorderedBase)
    const reorderedNext = witnessEdit(reorderedBase, {
      [ids.distant]: { ...reorderedBase.nodes[ids.distant], transform: [1, 0, 0, 1, 905, 705] },
    })
    assertSameDamage(reorderedBase, reorderedNext, pageId, 'reordered roots pair')
    const reorderedDamage = computeLocalizedDocumentDamage(reorderedBase, reorderedNext, pageId)
    expect(reorderedDamage).not.toBeNull()
    expect(reorderedDamage!.x).toBeGreaterThan(800)

    // Unpublished draft (not frozen) takes the uncached path.
    const draftBase: DesignDocument = { ...doc, nodes: { ...doc.nodes } }
    const draftNext: DesignDocument = {
      ...draftBase,
      nodes: { ...draftBase.nodes, [ids.c]: { ...draftBase.nodes[ids.c], width: 95 } },
    }
    assertSameDamage(draftBase, draftNext, pageId, 'unpublished draft pair')

    // Published immutable copy of the same draft (no witness).
    const publishedBase = structuredClone(doc) as DesignDocument
    freezeOwnedDocument(publishedBase)
    const publishedNext = patchNodes(publishedBase, { [ids.c]: { ...publishedBase.nodes[ids.c], width: 95 } })
    freezeOwnedDocument(publishedNext)
    assertSameDamage(publishedBase, publishedNext, pageId, 'published clone pair')

    // The originally cached pair remains stable after all replacements.
    expectExact(computeLocalizedDocumentDamage(doc, moved, pageId), first, 'original cached pair stable')
  })

  test('recomputes other-page connector targets when connector wiring changes', () => {
    const doc = blank('Topology Connector Cache')
    const page0 = doc.pages[0]
    const page1 = { id: `${page0.id}-p1`, name: 'Page 2', children: [] as string[], background: '#ffffff' }
    const page2 = { id: `${page0.id}-p2`, name: 'Page 3', children: [] as string[], background: '#ffffff' }
    const targetA = makeNode('rectangle', 20, 20, 40, 30)
    const targetB = makeNode('rectangle', 120, 20, 40, 30)
    const targetC = makeNode('rectangle', 220, 20, 40, 30)
    const plain = makeNode('rectangle', 520, 420, 40, 30)
    const page2Node = makeNode('rectangle', 10, 10, 20, 20)
    const connectorGroup = makeNode('group', 0, 0, 300, 200)
    connectorGroup.blend = 'normal'
    const connector1 = makeNode('line', 10, 10, 20, 20)
    connector1.connector = {
      from: { point: { x: 0, y: 0 }, nodeId: targetA.id },
      to: { point: { x: 1, y: 1 }, nodeId: targetB.id },
      style: 'straight',
    }
    connectorGroup.children = [connector1.id]
    const connector2 = makeNode('line', 30, 30, 20, 20)
    connector2.connector = {
      from: { point: { x: 0, y: 0 }, nodeId: targetB.id },
      to: { point: { x: 1, y: 1 }, nodeId: page2Node.id },
      style: 'straight',
    }
    page0.children = [targetA.id, targetB.id, targetC.id, plain.id]
    page1.children = [connectorGroup.id]
    page2.children = [page2Node.id, connector2.id]
    doc.nodes = {
      [targetA.id]: targetA,
      [targetB.id]: targetB,
      [targetC.id]: targetC,
      [plain.id]: plain,
      [page2Node.id]: page2Node,
      [connectorGroup.id]: connectorGroup,
      [connector1.id]: connector1,
      [connector2.id]: connector2,
    }
    doc.pages = [page0, page1, page2]
    freezeOwnedDocument(doc)
    const pageId = page0.id
    const move = (prev: DesignDocument, id: string, x: number, y: number) => witnessEdit(prev, {
      [id]: { ...prev.nodes[id], transform: [1, 0, 0, 1, x, y] },
    })

    const plainEdit = move(doc, plain.id, 530, 430)
    assertSameDamage(doc, plainEdit, pageId, 'non-target move')
    expect(computeLocalizedDocumentDamage(doc, plainEdit, pageId)).not.toBeNull()
    for (const [label, id] of [['targetA', targetA.id], ['targetB', targetB.id]] as const) {
      const next = move(doc, id, 44, 44)
      assertSameDamage(doc, next, pageId, `other-page connector target ${label}`)
      expect(computeLocalizedDocumentDamage(doc, next, pageId), label).toBeNull()
    }
    const targetCEdit = move(doc, targetC.id, 224, 24)
    assertSameDamage(doc, targetCEdit, pageId, 'targetC before rewire is not an endpoint')
    expect(computeLocalizedDocumentDamage(doc, targetCEdit, pageId)).not.toBeNull()

    // Rewire the connector nested on page 1 from (targetA,targetB) to (plain,targetC).
    const rewired = witnessEdit(doc, {
      [connector1.id]: {
        ...doc.nodes[connector1.id],
        connector: {
          from: { point: { x: 0, y: 0 }, nodeId: plain.id },
          to: { point: { x: 1, y: 1 }, nodeId: targetC.id },
          style: 'elbow',
        },
      },
    })
    assertSameDamage(doc, rewired, pageId, 'rewire other-page connector')
    expect(computeLocalizedDocumentDamage(doc, rewired, pageId)).toBeNull()

    // The new topology must stop rejecting targetA and start rejecting plain/targetC.
    const rewiredA = move(rewired, targetA.id, 48, 46)
    assertSameDamage(rewired, rewiredA, pageId, 'old target now editable')
    expect(computeLocalizedDocumentDamage(rewired, rewiredA, pageId)).not.toBeNull()
    const rewiredPlain = move(rewired, plain.id, 522, 422)
    assertSameDamage(rewired, rewiredPlain, pageId, 'new connector source endpoint')
    expect(computeLocalizedDocumentDamage(rewired, rewiredPlain, pageId)).toBeNull()
    const rewiredC = move(rewired, targetC.id, 226, 26)
    assertSameDamage(rewired, rewiredC, pageId, 'new connector target endpoint')
    expect(computeLocalizedDocumentDamage(rewired, rewiredC, pageId)).toBeNull()
    const rewiredB = move(rewired, targetB.id, 126, 26)
    assertSameDamage(rewired, rewiredB, pageId, 'still referenced by page 3 connector')
    expect(computeLocalizedDocumentDamage(rewired, rewiredB, pageId)).toBeNull()

    // Remove the page 3 connector: targetB becomes editable afterwards.
    const stripped: DesignNode = { ...rewired.nodes[connector2.id] }
    delete stripped.connector
    const unlinked = witnessEdit(rewired, { [connector2.id]: stripped })
    assertSameDamage(rewired, unlinked, pageId, 'page 3 connector removed')
    expect(computeLocalizedDocumentDamage(rewired, unlinked, pageId)).toBeNull()
    const unlinkedB = move(unlinked, targetB.id, 130, 30)
    assertSameDamage(unlinked, unlinkedB, pageId, 'targetB editable after removal')
    expect(computeLocalizedDocumentDamage(unlinked, unlinkedB, pageId)).not.toBeNull()
    const unlinkedC = move(unlinked, targetC.id, 230, 30)
    assertSameDamage(unlinked, unlinkedC, pageId, 'targetC still connected on page 2')
    expect(computeLocalizedDocumentDamage(unlinked, unlinkedC, pageId)).toBeNull()
  })

  test('updates cached topology when instance masters or root mask semantics change across witnesses', () => {
    const doc = blank('Topology Master Chain')
    const page0 = doc.pages[0]
    const page1 = { id: `${page0.id}-master`, name: 'Master', children: [] as string[], background: '#ffffff' }
    const target = makeNode('rectangle', 30, 30, 50, 40)
    const other = makeNode('rectangle', 500, 500, 40, 30)
    const master = makeNode('frame', 0, 0, 200, 160)
    master.blend = 'normal'
    master.component = { variants: {}, properties: {} }
    const masterLeaf = makeNode('rectangle', 10, 10, 60, 40)
    master.children = [masterLeaf.id]
    const instance = makeNode('frame', 300, 300, 200, 160)
    instance.blend = 'normal'
    instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    page0.children = [target.id, other.id, instance.id]
    page1.children = [master.id]
    doc.nodes = {
      [target.id]: target,
      [other.id]: other,
      [master.id]: master,
      [masterLeaf.id]: masterLeaf,
      [instance.id]: instance,
    }
    doc.pages = [page0, page1]
    freezeOwnedDocument(doc)
    const pageId = page0.id
    const moveOther = (prev: DesignDocument, x: number) => witnessEdit(prev, {
      [other.id]: { ...prev.nodes[other.id], transform: [1, 0, 0, 1, x, 505] },
    })

    const movedTarget = witnessEdit(doc, { [target.id]: { ...doc.nodes[target.id], transform: [1, 0, 0, 1, 34, 33] } })
    assertSameDamage(doc, movedTarget, pageId, 'master scene baseline edit')
    expect(computeLocalizedDocumentDamage(doc, movedTarget, pageId)).not.toBeNull()

    // A descendant of the component master on another page gains a backdrop effect:
    // scanning the instance page must reject until the effect is removed again.
    const masterBlur = makeEffect('background-blur')
    masterBlur.radius = 5
    const blurredMaster = witnessEdit(doc, {
      [masterLeaf.id]: { ...doc.nodes[masterLeaf.id], effects: [masterBlur] },
    })
    assertSameDamage(doc, blurredMaster, pageId, 'master backdrop added transition')
    expect(computeLocalizedDocumentDamage(doc, blurredMaster, pageId)).toBeNull()
    const afterMasterBlur = moveOther(blurredMaster, 520)
    assertSameDamage(blurredMaster, afterMasterBlur, pageId, 'instance page rejected while master reads backdrop')
    expect(computeLocalizedDocumentDamage(blurredMaster, afterMasterBlur, pageId)).toBeNull()
    const clearedMaster = witnessEdit(blurredMaster, {
      [masterLeaf.id]: { ...blurredMaster.nodes[masterLeaf.id], effects: [] },
    })
    assertSameDamage(blurredMaster, clearedMaster, pageId, 'master backdrop removed transition')
    expect(computeLocalizedDocumentDamage(blurredMaster, clearedMaster, pageId)).toBeNull()
    const afterClear = moveOther(clearedMaster, 540)
    assertSameDamage(clearedMaster, afterClear, pageId, 'instance page localizes after master clears')
    expect(computeLocalizedDocumentDamage(clearedMaster, afterClear, pageId)).not.toBeNull()

    // Master node itself gaining a backdrop effect on another page.
    const blurredMasterNode = witnessEdit(doc, {
      [master.id]: { ...doc.nodes[master.id], effects: [masterBlur] },
    })
    assertSameDamage(doc, blurredMasterNode, pageId, 'master node backdrop added')
    assertSameDamage(blurredMasterNode, moveOther(blurredMasterNode, 560), pageId, 'instance page rejected after master node blur')

    // Root sketchFade toggles root-mask rejection without changing witness flags.
    const fadeDoc = blank('Topology Root Mask Chain')
    const fadePageId = fadeDoc.pages[0].id
    const r1 = makeNode('rectangle', 10, 10, 60, 40)
    const r2 = makeNode('rectangle', 200, 10, 60, 40)
    const r3 = makeNode('rectangle', 400, 10, 60, 40)
    fadeDoc.nodes = { [r1.id]: r1, [r2.id]: r2, [r3.id]: r3 }
    fadeDoc.pages[0].children = [r1.id, r2.id, r3.id]
    freezeOwnedDocument(fadeDoc)
    const fade = {
      enabled: true,
      radial: false,
      from: [0, 0] as [number, number],
      to: [100, 100] as [number, number],
      ellipse: 0.6,
      stops: [{ position: 0, alpha: 1 }],
    }
    const faded = witnessEdit(fadeDoc, { [r1.id]: { ...fadeDoc.nodes[r1.id], sketchFade: fade } })
    assertSameDamage(fadeDoc, faded, fadePageId, 'root sketchFade added transition')
    expect(computeLocalizedDocumentDamage(fadeDoc, faded, fadePageId)).toBeNull()
    const whileFaded = witnessEdit(faded, { [r2.id]: { ...faded.nodes[r2.id], transform: [1, 0, 0, 1, 205, 16] } })
    assertSameDamage(faded, whileFaded, fadePageId, 'page rejected while root has sketchFade')
    expect(computeLocalizedDocumentDamage(faded, whileFaded, fadePageId)).toBeNull()
    const unfadedNode: DesignNode = { ...faded.nodes[r1.id] }
    delete unfadedNode.sketchFade
    const unfaded = witnessEdit(faded, { [r1.id]: unfadedNode })
    assertSameDamage(faded, unfaded, fadePageId, 'root sketchFade removed transition')
    expect(computeLocalizedDocumentDamage(faded, unfaded, fadePageId)).toBeNull()
    const afterUnfade = witnessEdit(unfaded, { [r2.id]: { ...unfaded.nodes[r2.id], transform: [1, 0, 0, 1, 208, 18] } })
    assertSameDamage(unfaded, afterUnfade, fadePageId, 'page localizes after root sketchFade removal')
    expect(computeLocalizedDocumentDamage(unfaded, afterUnfade, fadePageId)).not.toBeNull()
  })

  test('matches the reference across randomized multi-revision chains with mixed revision kinds', () => {
    let witnessReused = 0
    let localized = 0
    const modes: ('witness' | 'spread' | 'clone')[] = ['witness', 'witness', 'clone', 'spread']
    for (let seed = 1; seed <= 50; seed++) {
      const rng = mulberry32(seed * 104729)
      const built = buildRandomDocument(seed)
      const { pageId, allIds } = built
      let doc = built.doc
      const revisions: DesignDocument[] = [doc]
      for (let step = 0; step < 5; step++) {
        const id = allIds[Math.floor(rng() * allIds.length)]
        const old = doc.nodes[id]
        if (!old) continue
        const roll = rng()
        const updated: DesignNode = { ...old }
        if (roll < 0.3) {
          updated.transform = randomTransform(rng, rng() * 500 - 100, rng() * 500 - 100)
        } else if (roll < 0.5) {
          updated.width = old.width + (rng() - 0.5) * 90
          updated.height = old.height + (rng() - 0.5) * 70
        } else if (roll < 0.62) {
          updated.effects = [...old.effects, randomEffect(rng)]
        } else if (roll < 0.74) {
          updated.strokes = [...old.strokes, randomStroke(rng)]
        } else if (roll < 0.82) {
          updated.visible = !old.visible
        } else if (roll < 0.9) {
          updated.opacity = rng()
        } else if (roll < 0.96) {
          updated.effects = old.effects.map(effect => ({ ...effect, radius: (effect.radius || 0) + 2 }))
        } else {
          updated.blend = old.blend === 'pass-through' ? 'normal' : 'pass-through'
        }
        const updates: Record<string, DesignNode> = { [id]: updated }
        if (rng() < 0.2) {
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
        const mode = modes[(seed + step) % modes.length]
        const next = nextRevision(doc, candidate, mode)
        if (sameTopologyTransition(doc, next)) witnessReused++
        if (computeLocalizedDocumentDamageReference(doc, next, pageId) !== null) localized++
        assertSameDamage(doc, next, pageId, `chain seed=${seed} step=${step} mode=${mode}`)
        revisions.push(next)
        doc = next
        if (step === 2) assertSameDamage(revisions[0], revisions[1], pageId, `chain seed=${seed} replay`)
      }
    }
    expect(witnessReused).toBeGreaterThan(20)
    expect(localized).toBeGreaterThan(15)
  })

  test('keeps sparse edits and root reorders in a larger flat document exact across cached revisions', () => {
    const doc = blank('Flat Cache Chain')
    const pageId = doc.pages[0].id
    const ids: string[] = []
    for (let i = 0; i < 600; i++) {
      const n = makeNode(i % 5 === 4 ? 'ellipse' : 'rectangle', (i % 30) * 25, Math.floor(i / 30) * 25, 12, 10)
      doc.nodes[n.id] = n
      ids.push(n.id)
    }
    doc.pages[0].children = ids
    freezeOwnedDocument(doc)
    const e1 = witnessEdit(doc, { [ids[10]]: { ...doc.nodes[ids[10]], transform: [1, 0, 0, 1, 33, 44] } })
    const e2 = witnessEdit(e1, { [ids[300]]: { ...e1.nodes[ids[300]], transform: [1, 0, 0, 1, 77, 88] } })
    const e3 = witnessEdit(e2, { [ids[599]]: { ...e2.nodes[ids[599]], transform: [1, 0, 0, 1, 12, 34] } })
    for (const [prev, next, label] of [
      [doc, e1, 'flat step 1'],
      [e1, e2, 'flat step 2'],
      [e2, e3, 'flat step 3'],
    ] as const) {
      assertSameDamage(prev, next, pageId, label)
      expect(computeLocalizedDocumentDamage(prev, next, pageId), label).not.toBeNull()
    }
    const swappedChildren = [...e3.pages[0].children]
    const first = swappedChildren[0]
    swappedChildren[0] = swappedChildren[swappedChildren.length - 1]
    swappedChildren[swappedChildren.length - 1] = first
    const reorderedCandidate: DesignDocument = {
      ...e3,
      pages: [{ ...e3.pages[0], children: swappedChildren }],
    }
    const reorderedNext = nextRevision(e3, reorderedCandidate, 'witness')
    assertSameDamage(e3, reorderedNext, pageId, 'root reorder on cached revision')
    expect(computeLocalizedDocumentDamage(e3, reorderedNext, pageId)).not.toBeNull()
    assertSameDamage(doc, e1, pageId, 'flat step 1 replay')
  })
  test('sparse dependency edges under a wide parent preserve order, backdrop readers, undo and reordering', () => {
    const doc = blank('Wide parent')
    const root = makeNode('frame', 22, -17, 6000, 120)
    doc.pages[0].children.push(root.id)
    doc.nodes[root.id] = root
    for (let i = 0; i < 512; i++) {
      const layer = makeNode('rectangle', i * 10, 10, 8, 12)
      doc.nodes[layer.id] = layer
      root.children.push(layer.id)
    }
    const [left, right] = [root.children[1], root.children[507]]
    freezeOwnedDocument(doc)
    const single = witnessEdit(doc, { [left]: { ...doc.nodes[left], width: 14 } })
    const two = witnessEdit(single, {
      [right]: { ...single.nodes[right], width: 53 },
      [left]: { ...single.nodes[left], width: 3 },
    })
    const reader = root.children[203]
    const glass = witnessEdit(two, { [reader]: { ...two.nodes[reader], effects: [makeEffect('background-blur')] } })
    const move = witnessEdit(glass, { [right]: { ...glass.nodes[right], transform: [1,0,0,1,2070,11] } })
    const reorder = witnessEdit(move, { [root.id]: { ...root, children: [...root.children].reverse() } })
    expect(computeLocalizedDocumentDamage(doc, single, doc.pages[0].id)).not.toBeNull()
    for (const [a, b] of [[doc,single],[single,two],[two,glass],[glass,move],[move,reorder]]) {
      assertSameDamage(a, b, doc.pages[0].id, 'wide forward')
      assertSameDamage(b, a, doc.pages[0].id, 'wide reverse')
    }
  })
})
