// Pure regression coverage for #4857: the prebuilt find index must preserve
// every option and Unicode grapheme/case-folding rule of layerFindResults.
import { expect, test, vi } from 'vitest'
import { createLayerFindIndex, layerFindExclusions, layerFindResults, layerFindResultsFromIndex, type LayerFindOptions, type LayerFindType } from './layer-find'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { emptySystem } from './design-system'
import { captureImmutable } from './immutable-document'

function fixture() {
  const doc = blank('Index fixture')
  for (let frameIndex = 0; frameIndex < 30; frameIndex++) {
    const frame = node('frame', frameIndex * 200, 0, 180, 120)
    frame.name = `Frame ${frameIndex}`
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    for (let childIndex = 0; childIndex < 50; childIndex++) {
      const child = node(childIndex % 7 === 0 ? 'text' : 'rectangle', 0, childIndex * 10, 100, 8)
      child.name = `Card ${childIndex} ${frameIndex * 50 + childIndex}`
      if (child.kind === 'text') child.text = `Body ${childIndex}`
      doc.nodes[child.id] = child
      frame.children.push(child.id)
    }
  }
  return doc
}

function options(doc: DesignDocument, patch: Partial<LayerFindOptions> = {}): LayerFindOptions {
  return {
    query: 'Card 12', scope: 'page', pageId: doc.pages[0].id, matchCase: false,
    wholeWords: false, types: new Set<LayerFindType>(), ...patch,
  }
}

test('prebuilt index caches page entries and matches the direct oracle for every option', () => {
  const doc = fixture()
  const index = createLayerFindIndex(doc)
  const entries = index.entries('page', doc.pages[0].id)
  expect(entries).toHaveLength(1530)
  expect(index.entries('page', doc.pages[0].id)).toBe(entries)
  const queries = ['Card 12', 'card 1', 'CARD', 'Frame 2', 'missing', '', 'Body 0']
  for (const query of queries) {
    for (const patch of [
      {}, { matchCase: true }, { wholeWords: true }, { textOnly: true },
      { types: new Set<LayerFindType>(['text']) }, { types: new Set<LayerFindType>(['frame']) },
      { scope: 'file' as const },
    ]) {
      const opts = options(doc, { query, ...patch })
      expect(layerFindResultsFromIndex(index, opts)).toEqual(layerFindResults(doc, opts))
    }
  }
})

test('ASCII queries filter the prebuilt index without running the regex matcher', () => {
  const doc = fixture(), index = createLayerFindIndex(doc)
  index.entries('page', doc.pages[0].id)
  const queryOptions = options(doc, { query: 'Card 12' })
  const originalExec = RegExp.prototype.exec
  let regexCalls = 0
  const exec = vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, value: string) {
    regexCalls++
    return originalExec.call(this, value)
  })
  let hits: ReturnType<typeof layerFindResultsFromIndex>
  try {
    hits = layerFindResultsFromIndex(index, queryOptions)
  } finally {
    exec.mockRestore()
  }
  expect(hits).toHaveLength(30)
  expect(regexCalls).toBe(0)
})

test('fast ASCII matching preserves Unicode case folding and grapheme fallback', () => {
  const doc = blank('Unicode')
  const text = node('text')
  text.name = 'Sigma Ος long ſ'
  text.text = '🐈 Ος │ ſ'
  const partial = node('text')
  partial.name = 'partial'
  partial.text = 'か\u3099'
  doc.nodes[text.id] = text
  doc.nodes[partial.id] = partial
  doc.pages[0].children.push(text.id, partial.id)
  const index = createLayerFindIndex(doc)
  const query = (value: string, patch: Partial<LayerFindOptions> = {}) =>
    layerFindResultsFromIndex(index, options(doc, { query: value, ...patch }))
  expect(query('Σ').map(hit => hit.id)).toContain(text.id)
  expect(query('S').map(hit => hit.id)).toContain(text.id)
  expect(query('か', { matchCase: true })).toEqual([])
  expect(query('Ος').map(hit => hit.id)).toContain(text.id)
  const direct: DesignNode = doc.nodes[text.id]
  expect(direct.kind).toBe('text')
})

test('find exclusions cache only immutable documents and isolate snapshots', () => {
  const doc = blank('Find exclusions cache')
  const text = node('text')
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  const initial = layerFindExclusions(doc)
  doc.designSystem = emptySystem()
  doc.designSystem.libraries.lib = {
    name: 'Library', version: 1, digest: 'd', componentIds: [], nodeMap: { [text.id]: text.id },
  }
  const changed = layerFindExclusions(doc)
  expect(changed).not.toBe(initial)
  expect(changed.readOnlyLibraryNodes.has(text.id)).toBe(true)
  const published = captureImmutable(doc)
  const next = captureImmutable({ ...doc, designSystem: emptySystem() })
  if (!published || !next) throw new Error('Expected immutable find fixtures')
  const cached = layerFindExclusions(published)
  expect(layerFindExclusions(published)).toBe(cached)
  const index = createLayerFindIndex(published)
  expect(index.hiddenPageIds).toBe(cached.hiddenPageIds)
  expect(index.readOnlyLibraryNodes).toBe(cached.readOnlyLibraryNodes)
  expect(layerFindExclusions(next)).not.toBe(cached)
  expect(layerFindExclusions(next).readOnlyLibraryNodes.size).toBe(0)
})
