import { expect, test } from 'vitest'
import { produceDraft } from './draft'
import { detachSharedStyleFieldInDraft, type SharedStyleField } from './FigmaSharedStylePicker'
import {
  beginSharedStyleEdit,
  beginTextRunsEdit,
  detachEditedSharedStyles,
  detachEditedTextRuns,
  detachEditedTextStyle,
  sharedStyleSnapshot,
  type SharedStyleSnapshot,
} from './inspector-style-edit'
import { defaultLayoutGrid, defaultTextStyle, effect, node, paint, stroke, type DesignNode } from './model'

type NodeDoc = { nodes: Record<string, DesignNode> }

function legacySharedStyleSnapshot(node: DesignNode): SharedStyleSnapshot {
  return {
    fills: JSON.stringify(node.fills), strokes: JSON.stringify(node.strokes),
    effects: JSON.stringify(node.effects), textStyle: JSON.stringify(node.textStyle),
    fontSize: node.fontSize,
    layoutGrids: JSON.stringify(node.layoutGrids ?? (node.layoutGrid ? [node.layoutGrid] : [])),
  }
}

function legacyDetachEditedSharedStyles(node: DesignNode, before: SharedStyleSnapshot) {
  if (!node.styleRefs) return
  const changed: SharedStyleField[] = []
  if (before.fills !== JSON.stringify(node.fills)) changed.push('fills')
  if (before.strokes !== JSON.stringify(node.strokes)) changed.push('strokes')
  if (before.effects !== JSON.stringify(node.effects)) changed.push('effects')
  if (before.textStyle !== JSON.stringify(node.textStyle) || before.fontSize !== node.fontSize) changed.push('textStyle')
  if (before.layoutGrids !== JSON.stringify(node.layoutGrids ?? (node.layoutGrid ? [node.layoutGrid] : []))) changed.push('layoutGrids')
  for (const field of changed) detachSharedStyleFieldInDraft(node, field)
}

function fixture(): DesignNode {
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.fills = [
    {
      ...paint('#112233', 'linear'),
      stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#445566' }],
      transform: [1, 0, 0, 1, 0, 0],
      spreadMethod: 'pad',
    },
    { ...paint('#778899'), id: 'fill-second', opacity: 0.5 },
  ]
  shape.strokes = [stroke('#abcdef', 2), { ...stroke('#123456', 3), id: 'stroke-second' }]
  shape.effects = [effect('shadow'), { ...effect('blur'), id: 'effect-second' }]
  shape.textStyle = {
    ...defaultTextStyle(), fontId: 'inter', lineHeight: 1.4,
    features: ['kern', 'liga'], variations: [{ tag: 'wdth', value: 100 }],
  }
  shape.fontSize = 16
  shape.layoutGrids = [defaultLayoutGrid(), { ...defaultLayoutGrid(), axis: 'row', count: 6, gutter: 8 }]
  shape.layoutGrid = undefined
  shape.styleRefs = {
    fills: 'fill-style', strokes: 'stroke-style', effects: 'effect-style',
    textStyle: 'text-style', layoutGrids: 'grid-style',
  }
  shape.sketchLayerStyleOverridden = true
  shape.id = 'fixture-node'
  shape.fills.forEach((fill, index) => { fill.id = `fill-${index}` })
  shape.strokes.forEach((border, index) => { border.id = `stroke-${index}`; border.paint.id = `stroke-paint-${index}` })
  shape.effects.forEach((entry, index) => { entry.id = `effect-${index}` })
  return shape
}

function withRefs(node: DesignNode, refs: DesignNode['styleRefs']): DesignNode {
  node.styleRefs = refs
  return node
}

function legacyEdit(base: DesignNode, mutate: (node: DesignNode) => void): DesignNode {
  const doc: NodeDoc = { nodes: { [base.id]: base } }
  return produceDraft(doc, draft => {
    const target = draft.nodes[base.id]
    const before = legacySharedStyleSnapshot(target)
    mutate(target)
    legacyDetachEditedSharedStyles(target, before)
  }).nodes[base.id]
}

function optimizedEdit(base: DesignNode, mutate: (node: DesignNode) => void): DesignNode {
  const doc: NodeDoc = { nodes: { [base.id]: base } }
  return produceDraft(doc, draft => {
    const target = draft.nodes[base.id]
    const edit = beginSharedStyleEdit(target)
    mutate(target)
    detachEditedSharedStyles(target, edit)
  }).nodes[base.id]
}

function expectEquivalent(mutate: (node: DesignNode) => void, makeBase: () => DesignNode = fixture) {
  const expected = legacyEdit(makeBase(), mutate)
  const actual = optimizedEdit(makeBase(), mutate)
  expect(actual).toEqual(expected)
  return actual
}

test('sharedStyleSnapshot matches raw JSON signatures including undefined/null and ordering', () => {
  const text = node('text', 0, 0, 80, 20)
  text.textStyle = undefined
  text.layoutGrids = undefined
  text.layoutGrid = { ...defaultLayoutGrid(), color: '#00ff00' }
  text.fills = []
  const snapshot = sharedStyleSnapshot(text)
  expect(snapshot).toEqual({
    fills: JSON.stringify(text.fills),
    strokes: JSON.stringify(text.strokes),
    effects: JSON.stringify(text.effects),
    textStyle: JSON.stringify(text.textStyle),
    fontSize: text.fontSize,
    layoutGrids: JSON.stringify([text.layoutGrid]),
  })
  expect(snapshot.textStyle).toBeUndefined()
  expect(snapshot.fills).toBe('[]')

  const withNull = { ...text, textStyle: null as unknown as DesignNode['textStyle'], layoutGrids: null as unknown as DesignNode['layoutGrids'] }
  const nullSnapshot = sharedStyleSnapshot(withNull)
  expect(nullSnapshot.textStyle).toBe('null')
  expect(nullSnapshot.layoutGrids).toBe(JSON.stringify([withNull.layoutGrid]))
  expect(nullSnapshot.textStyle).not.toBe(snapshot.textStyle)
})

test('linked style detaches match legacy across every style field', () => {
  const expectedRefs = {
    fills: 'fill-style', strokes: 'stroke-style', effects: 'effect-style',
    textStyle: 'text-style', layoutGrids: 'grid-style',
  } as const
  for (const [field, mutate] of [
    ['fills', (node: DesignNode) => { node.fills[0].color = '#ff0000' }],
    ['strokes', (node: DesignNode) => { node.strokes[1].width = 7 }],
    ['effects', (node: DesignNode) => { node.effects[1].radius = 12 }],
    ['textStyle', (node: DesignNode) => { node.textStyle!.letterSpacing = 2.5 }],
    ['layoutGrids', (node: DesignNode) => { node.layoutGrids![1].margin = 24 }],
  ] as const) {
    const result = expectEquivalent(mutate)
    expect(result.styleRefs?.[field], field).toBeUndefined()
    for (const other of ['fills', 'strokes', 'effects', 'textStyle', 'layoutGrids'] as const) {
      if (other !== field) expect(result.styleRefs?.[other], `${field}/${other}`).toBe(expectedRefs[other])
    }
  }
})

test('unlinked and multi-field edits match legacy, including sketch override cleanup', () => {
  expectEquivalent(node => { node.opacity = 0.25 })
  const all = expectEquivalent(node => {
    node.fills[0].color = '#ff0000'
    node.strokes[0].width = 5
    node.effects[0].radius = 9
    node.textStyle!.fontId = 'mono'
    node.layoutGrids![0].count = 4
  })
  expect(all.styleRefs).toBeUndefined()
  expect(all.sketchLayerStyleOverridden).toBeUndefined()

  const partial = expectEquivalent(node => { node.effects[0].radius = 18 }, () => withRefs(fixture(), { fills: 'fill-style' }))
  expect(partial.styleRefs).toEqual({ fills: 'fill-style' })
  const unlinked = expectEquivalent(node => { node.fills[0].color = '#ff0000' }, () => withRefs(fixture(), undefined))
  expect(unlinked.styleRefs).toBeUndefined()
})

test('reordering and object key order changes are detected like JSON signatures', () => {
  expectEquivalent(node => { node.fills = [...node.fills].reverse() })
  expectEquivalent(node => { node.effects = [node.effects[1], node.effects[0]] })
  expectEquivalent(node => {
    node.textStyle = Object.fromEntries(Object.entries(node.textStyle!).reverse()) as NonNullable<DesignNode['textStyle']>
  })
  expectEquivalent(node => { node.strokes = [...node.strokes].reverse() })
  expectEquivalent(node => { node.layoutGrids = [...node.layoutGrids!].reverse() })
})

test('new arrays: equal replacements stay linked, changed and in-place mutated replacements detach', () => {
  const equal = expectEquivalent(node => {
    node.fills = JSON.parse(JSON.stringify(node.fills)) as DesignNode['fills']
  })
  expect(equal.styleRefs?.fills).toBe('fill-style')

  const changed = expectEquivalent(node => {
    node.fills = JSON.parse(JSON.stringify(node.fills)) as DesignNode['fills']
    node.fills.push({ ...paint('#010203'), id: 'fill-third' })
  })
  expect(changed.styleRefs?.fills).toBeUndefined()

  const mutated = expectEquivalent(node => {
    const fills = JSON.parse(JSON.stringify(node.fills)) as DesignNode['fills']
    fills[0].color = '#0a0b0c'
    node.fills = fills
    node.fills[1].opacity = 0.75
  })
  expect(mutated.styleRefs?.fills).toBeUndefined()
})

test('layoutGrids legacy fallback, undefined/null transitions, and styleRef changes match legacy', () => {
  const legacyGridBase = () => {
    const base = fixture()
    base.layoutGrids = undefined
    base.layoutGrid = { ...defaultLayoutGrid(), color: '#123456' }
    return base
  }
  const grid = expectEquivalent(node => { node.layoutGrid!.margin = 32 }, legacyGridBase)
  expect(grid.styleRefs?.layoutGrids).toBeUndefined()

  const equalGrid = expectEquivalent(node => {
    node.layoutGrids = [node.layoutGrid!]
    node.layoutGrid = undefined
  }, legacyGridBase)
  expect(equalGrid.styleRefs?.layoutGrids).toBe('grid-style')

  const nullTransition = expectEquivalent(node => { node.textStyle = null as unknown as DesignNode['textStyle'] })
  expect(nullTransition.styleRefs?.textStyle).toBeUndefined()
  const nullGrid = expectEquivalent(node => {
    node.layoutGrids = null as unknown as DesignNode['layoutGrids']
    node.layoutGrid = defaultLayoutGrid()
  })
  expect(nullGrid.styleRefs?.layoutGrids).toBeUndefined()
  expectEquivalent(node => { node.fontSize = 18 })
  expectEquivalent(node => { node.styleRefs = undefined; node.fills[0].color = '#222222' })
  expectEquivalent(node => { node.styleRefs = { fills: 'new-fill' }; node.fills[0].color = '#333333' })
  expectEquivalent(node => { node.styleRefs = { fills: 'new-fill' } })
  expectEquivalent(node => { node.styleRefs = undefined })
})

test('non-draft fallback sees in-place mutations of arrays and style objects', () => {
  const legacyNode = fixture()
  const optimizedNode = fixture()
  const legacyBefore = legacySharedStyleSnapshot(legacyNode)
  const optimizedEdit = beginSharedStyleEdit(optimizedNode)
  for (const target of [legacyNode, optimizedNode]) {
    target.fills.splice(1, 1)
    target.strokes.reverse()
    target.effects[0].radius = 21
    target.textStyle!.features!.push('ss01')
    target.layoutGrids![0].gutter = 14
    target.fontSize = 22
  }
  legacyDetachEditedSharedStyles(legacyNode, legacyBefore)
  detachEditedSharedStyles(optimizedNode, optimizedEdit)
  expect(optimizedNode).toEqual(legacyNode)
  expect(optimizedNode.styleRefs).toBeUndefined()
})

test('repeated edits and node replacement never reuse stale signatures', () => {
  let current = optimizedEdit(fixture(), node => { node.opacity = 0.5 })
  expect(current.styleRefs).toEqual(fixture().styleRefs)
  const legacyAfterOpacity = legacyEdit(fixture(), node => { node.opacity = 0.5 })

  current = optimizedEdit(current, node => { node.effects[0].radius = 11 })
  const legacyAfterEffect = legacyEdit(legacyAfterOpacity, node => { node.effects[0].radius = 11 })
  expect(current).toEqual(legacyAfterEffect)
  expect(current.styleRefs?.effects).toBeUndefined()

  const replacement = fixture()
  replacement.id = current.id
  replacement.fills = [{ ...paint('#fedcba'), id: 'replacement-fill' }]
  replacement.effects = [{ ...effect('shadow'), id: 'replacement-effect', radius: 5 }]
  replacement.styleRefs = { fills: 'fill-style', effects: 'effect-style' }
  const legacyReplacementEdit = legacyEdit(replacement, node => { node.fills[0].color = '#000000' })
  const optimizedReplacementEdit = optimizedEdit(replacement, node => { node.fills[0].color = '#000000' })
  expect(optimizedReplacementEdit).toEqual(legacyReplacementEdit)
  expect(optimizedReplacementEdit.styleRefs).toEqual({ effects: 'effect-style' })
})

test('text style and textRuns detach helpers match legacy typography comparisons', () => {
  const base = () => {
    const shape = fixture()
    shape.kind = 'text'
    shape.text = 'Hello\nWorld'
    shape.textRuns = [
      { start: 0, end: 5, fontId: 'inter' },
      { start: 6, end: 11, fontId: 'inter', italic: true },
    ]
    return shape
  }
  const legacy = (mutate: (node: DesignNode) => void, includeFontSize: boolean, field: 'textStyle' | 'textRuns') => {
    const node = base()
    const doc: NodeDoc = { nodes: { [node.id]: node } }
    produceDraft(doc, draft => {
      const target = draft.nodes[node.id]
      const beforeStyle = JSON.stringify(target.textStyle)
      const beforeSize = target.fontSize
      const beforeRuns = JSON.stringify(target.textRuns)
      mutate(target)
      if (field === 'textRuns') {
        if (beforeRuns !== JSON.stringify(target.textRuns)) detachSharedStyleFieldInDraft(target, 'textStyle')
      } else if (beforeStyle !== JSON.stringify(target.textStyle) || (includeFontSize && beforeSize !== target.fontSize)) {
        detachSharedStyleFieldInDraft(target, 'textStyle')
      }
    })
    return node
  }
  const optimized = (mutate: (node: DesignNode) => void, includeFontSize: boolean, field: 'textStyle' | 'textRuns') => {
    const node = base()
    const doc: NodeDoc = { nodes: { [node.id]: node } }
    produceDraft(doc, draft => {
      const target = draft.nodes[node.id]
      if (field === 'textRuns') {
        const edit = beginTextRunsEdit(target)
        mutate(target)
        detachEditedTextRuns(target, edit)
      } else {
        const edit = beginSharedStyleEdit(target)
        mutate(target)
        detachEditedTextStyle(target, edit, includeFontSize)
      }
    })
    return node
  }
  const scenarios: { mutate: (node: DesignNode) => void; includeFontSize: boolean; field: 'textStyle' | 'textRuns' }[] = [
    { mutate: node => { node.textStyle!.weight = 700 }, includeFontSize: false, field: 'textStyle' },
    { mutate: node => { node.textStyle = JSON.parse(JSON.stringify(node.textStyle)) as DesignNode['textStyle'] }, includeFontSize: false, field: 'textStyle' },
    { mutate: node => { node.fontSize = 21 }, includeFontSize: true, field: 'textStyle' },
    { mutate: node => { node.fontSize = 21 }, includeFontSize: false, field: 'textStyle' },
    { mutate: node => { node.textStyle = Object.fromEntries(Object.entries(node.textStyle!).reverse()) as DesignNode['textStyle'] }, includeFontSize: false, field: 'textStyle' },
    { mutate: node => { node.textStyle = undefined }, includeFontSize: false, field: 'textStyle' },
    { mutate: node => { node.textRuns![1].italic = false }, includeFontSize: false, field: 'textRuns' },
    { mutate: node => { node.textRuns = JSON.parse(JSON.stringify(node.textRuns)) as DesignNode['textRuns'] }, includeFontSize: false, field: 'textRuns' },
    { mutate: node => { node.textRuns = [...node.textRuns!].reverse() }, includeFontSize: false, field: 'textRuns' },
  ]
  for (const scenario of scenarios) {
    const expected = legacy(scenario.mutate, scenario.includeFontSize, scenario.field)
    const actual = optimized(scenario.mutate, scenario.includeFontSize, scenario.field)
    expect(actual).toEqual(expected)
  }
  const noRefs = base()
  noRefs.styleRefs = { fills: 'fill-style' }
  const edit = beginSharedStyleEdit(noRefs)
  noRefs.textStyle!.weight = 900
  detachEditedTextStyle(noRefs, edit, true)
  expect(noRefs.styleRefs).toEqual({ fills: 'fill-style' })
})

test('non-draft textRuns fallback matches legacy on in-place mutation', () => {
  const legacyNode = fixture()
  const optimizedNode = fixture()
  legacyNode.textRuns = [{ start: 0, end: 4, fontId: 'inter' }]
  optimizedNode.textRuns = [{ start: 0, end: 4, fontId: 'inter' }]
  const before = JSON.stringify(legacyNode.textRuns)
  const edit = beginTextRunsEdit(optimizedNode)
  legacyNode.textRuns.push({ start: 4, end: 8, fontId: 'inter', italic: true })
  optimizedNode.textRuns.push({ start: 4, end: 8, fontId: 'inter', italic: true })
  if (before !== JSON.stringify(legacyNode.textRuns)) detachSharedStyleFieldInDraft(legacyNode, 'textStyle')
  detachEditedTextRuns(optimizedNode, edit)
  expect(optimizedNode).toEqual(legacyNode)
  expect(optimizedNode.styleRefs?.textStyle).toBeUndefined()
})
