import { afterEach, expect, test, vi } from 'vitest'
import { searchFontChoices, type FontChoice } from './font-management'
import { visibleHomeEntries, type HomeListEntry, type HomeOrganization, type HomeSection, type HomeFileFormat, type HomeSortKey, type HomeSortDirection } from './home-organization'
import { LayerRowsCache, layerTreeRows } from './layer-tree'
import { colorPlan, type FindColorOptions } from './sketch-find-color'
import { blank, node, paint } from './model'

afterEach(() => { vi.restoreAllMocks() })

// ---------------------------------------------------------------------------
// Font search normalized haystack cache
// ---------------------------------------------------------------------------
function referenceSearchFonts(fonts: readonly FontChoice[], query: string): FontChoice[] {
  const norm = (value: string) => value.normalize('NFKC').toLocaleLowerCase().trim()
  const tokens = norm(query).split(/\s+/).filter(Boolean)
  return fonts.filter(font => {
    const text = norm(`${font.family} ${font.style || ''} ${font.postscript || ''}`)
    return tokens.every(token => text.includes(token))
  })
}

test('font search cache matches reference normalization and invalidates on field changes', () => {
  const fonts: FontChoice[] = Array.from({ length: 400 }, (_, i) => ({
    id: `f${i}`,
    family: i % 3 === 0 ? `Ｎｏｔｏ　Sans ${i % 17}` : i % 3 === 1 ? `Source 日本語 ${i % 11}` : `Inter ${i % 7}`,
    style: i % 2 ? 'Bold' : 'Regular',
    postscript: `Face-${i}-${i % 5 === 0 ? 'İstanbul' : 'Latin'}`,
  }))
  const queries = ['', 'noto', 'ＳＣ bold', 'source 日本語', 'inter regular', 'face-12', 'İSTANBUL', 'missing', '  ']
  for (const query of queries) expect(searchFontChoices(fonts, query)).toEqual(referenceSearchFonts(fonts, query))
  const normalize = vi.spyOn(String.prototype, 'normalize')
  expect(searchFontChoices(fonts, 'noto bold').length).toBeGreaterThan(0)
  normalize.mockClear()
  expect(searchFontChoices(fonts, 'inter regular').length).toBeGreaterThan(0)
  expect(normalize.mock.calls.length).toBeLessThanOrEqual(1)
  // In-place object mutation is detected by the field signature guard.
  fonts[0].family = 'Updated Family 更新'
  expect(searchFontChoices(fonts, 'updated')).toEqual(referenceSearchFonts(fonts, 'updated'))
})

// ---------------------------------------------------------------------------
// Local home visible entries sorted cache
// ---------------------------------------------------------------------------
function referenceVisibleHome<T extends HomeListEntry>(entries: readonly T[], options: Parameters<typeof visibleHomeEntries<T>>[1]): T[] {
  const query = options.query.trim().toLocaleLowerCase()
  const visible = entries.filter(entry => {
    if (options.section === 'trash') { if (!entry.deleted) return false }
    else if (entry.deleted || options.section === 'templates' || options.section === 'libraries') return false
    else if (options.section === 'drafts' && options.organization.membership[entry.id]) return false
    else if (options.section === 'starred' && !options.organization.starred.includes(entry.id)) return false
    else if (options.section === 'projects') {
      if (!options.folderId || options.organization.membership[entry.id] !== options.folderId) return false
    }
    if (options.format !== 'all') {
      const lower = entry.name.trim().toLowerCase()
      const explicit = entry.format
      const format = explicit ? explicit : lower.endsWith('.fig') || lower.endsWith('.jam') || lower.endsWith('.deck') ? 'fig' : lower.endsWith('.sketch') ? 'sketch' : 'fd'
      if (format !== options.format) return false
    }
    return !query || entry.name.toLocaleLowerCase().includes(query)
  })
  const direction = options.direction === 'asc' ? 1 : -1
  const locale = options.locale === 'en' ? 'en' : 'zh-Hans'
  return [...visible].sort((a, b) => {
    const compared = options.sort === 'name'
      ? a.name.localeCompare(b.name, locale) || a.updatedAt - b.updatedAt
      : a.updatedAt - b.updatedAt || a.name.localeCompare(b.name, locale)
    return compared * direction
  })
}

test('home filter preserves exact locale/stable ordering and detects in-place entry changes', () => {
  const entries: Array<HomeListEntry & { format?: HomeFileFormat }> = Array.from({ length: 300 }, (_, i) => ({
    id: `entry-${i}`,
    name: i % 7 === 0 ? `同名设计 ${i % 13}` : i % 5 === 0 ? `Board ${i}.fig` : i % 11 === 0 ? `Poster ${i}.sketch` : `file ${i}`,
    updatedAt: Math.floor(i / 3),
    deleted: i % 19 === 0,
    format: i % 17 === 0 ? 'fig' : undefined,
  }))
  const organization: HomeOrganization = {
    folders: [{ id: 'folder-1', name: 'Client' }],
    membership: Object.fromEntries(entries.filter((_, i) => i % 4 === 0).map(e => [e.id, 'folder-1'])),
    starred: entries.filter((_, i) => i % 6 === 0).map(e => e.id),
  }
  const sections: HomeSection[] = ['recent', 'drafts', 'starred', 'projects', 'trash']
  const sorts: HomeSortKey[] = ['updated', 'name']
  const directions: HomeSortDirection[] = ['asc', 'desc']
  const queries = ['', 'board', '同名', 'poster', 'FILE 1', 'missing']
  for (const section of sections) for (const sort of sorts) for (const direction of directions) {
    for (const locale of ['en', 'zh-Hans']) for (const query of queries) {
      const options = { section, folderId: section === 'projects' ? 'folder-1' : undefined, query,
        format: 'all' as const, sort, direction, organization, locale }
      expect(visibleHomeEntries(entries, options).map(e => e.id)).toEqual(referenceVisibleHome(entries, options).map(e => e.id))
    }
  }
  const options = { section: 'recent' as const, query: 'renamed', format: 'all' as const,
    sort: 'name' as const, direction: 'asc' as const, organization, locale: 'en' }
  expect(visibleHomeEntries(entries, options)).toEqual([])
  entries[1].name = 'Renamed entry'
  expect(visibleHomeEntries(entries, options).map(e => e.id)).toEqual(['entry-1'])
  // Reordering the same array in place invalidates the cached order snapshot.
  entries.reverse()
  const expected = referenceVisibleHome(entries, { ...options, query: 'entry' }).map(e => e.id)
  expect(visibleHomeEntries(entries, { ...options, query: 'entry' }).map(e => e.id)).toEqual(expected)
})

// ---------------------------------------------------------------------------
// Layer tree search scratch reuse
// ---------------------------------------------------------------------------
test('layer tree search index reuse returns exact rows across changing queries', () => {
  const doc = blank(), frame = node('frame', 0, 0, 10, 10)
  frame.id = 'frame'; frame.name = 'Frame 主画板'
  doc.nodes = { frame }; doc.pages[0].children = ['frame']
  for (let i = 0; i < 250; i += 1) {
    const group = node('group', 0, 0, 10, 10)
    group.id = `g${i}`; group.name = `Group ${i}`; doc.nodes[group.id] = group; frame.children.push(group.id)
    for (let j = 0; j < 4; j += 1) {
      const child = node('text', 0, 0, 10, 10)
      child.id = `t${i}-${j}`; child.name = `Card ${i} Row ${j}`; doc.nodes[child.id] = child; group.children.push(child.id)
    }
  }
  const cache = new LayerRowsCache(), page = doc.pages[0].id
  const queries = ['card 12', 'CARD 1', 'group', 'row 3', 'missing', '主画板', 'card 240', 't24']
  for (let round = 0; round < 3; round += 1) {
    for (const query of queries) {
      const actual = cache.read(doc, page, new Set(), query)
      expect(actual).toEqual(layerTreeRows(doc, page, new Set(), query))
    }
  }
})

// ---------------------------------------------------------------------------
// Sketch find/replace color projection cache
// ---------------------------------------------------------------------------
test('color plan projection preserves option parity and reflects document snapshots', () => {
  const doc = blank()
  const a = node('rectangle'), b = node('text')
  a.fills = [{ ...paint('#ff0000'), opacity: 0.4 }]
  b.fills = [{ ...paint('#ffffff') }]
  const hidden = node('rectangle')
  hidden.fills = [paint('#123456')]
  doc.nodes = { [a.id]: a, [b.id]: b, [hidden.id]: hidden }
  doc.pages[0].children = [a.id, b.id, hidden.id]
  const options: FindColorOptions = {
    find: { color: '#ff0000', opacity: 0.4 }, replace: { color: '#0000ff', opacity: 1 },
    allOpacities: false, preserveOpacity: true,
  }
  const first = colorPlan(doc, options)
  expect(first).toEqual(colorPlan(doc, options))
  expect(first.changes.map(change => [change.id, change.path, change.next])).toEqual([
    [a.id, 'fills.0.color', { color: '#0000ff', opacity: 0.4 }],
  ])
  expect(colorPlan(doc, { ...options, allOpacities: true }).changes).toHaveLength(1)
  // A changed mutable document is never served from the old projection.
  a.fills = [{ ...paint('#ff0000'), opacity: 1 }]
  expect(colorPlan(doc, { ...options, find: { color: '#ff0000', opacity: 1 }, allOpacities: false }).changes)
    .toEqual([{ id: a.id, path: 'fills.0.color', next: { color: '#0000ff', opacity: 1 } }])
  const hiddenPlan = colorPlan(doc, { ...options, find: { color: '#123456', opacity: 1 }, replace: { color: '#222222', opacity: 1 }, allOpacities: false })
  expect(hiddenPlan.changes.map(change => change.id)).toEqual([hidden.id])
})
