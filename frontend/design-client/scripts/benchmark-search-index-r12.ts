// Paired microbenchmark for R12 search-index caches. Pure CPU, synthetic data;
// validates exact output parity before timing. Run: bun scripts/benchmark-search-index-r12.ts
import { searchFontChoices, type FontChoice } from '../src/font-management'
import { visibleHomeEntries, type HomeListEntry, type HomeOrganization, type HomeSection, type HomeSortKey, type HomeSortDirection } from '../src/home-organization'

type Case = {
  name: string
  setup: () => { truth: string; base: () => string; opt: () => string; queries: string[] }
}
const cases: Case[] = []

const norm = (value: string) => value.normalize('NFKC').toLocaleLowerCase().trim()
cases.push({
  name: 'font-search-5000',
  setup: () => {
    const fonts: FontChoice[] = Array.from({ length: 5000 }, (_, i) => ({
      id: `f${i}`,
      family: i % 3 === 0 ? `Ｎｏｔｏ Sans ${i % 29}` : i % 3 === 1 ? `Source 日本語 ${i % 17}` : `Inter ${i % 11}`,
      style: i % 2 ? 'Bold' : 'Regular',
      postscript: `Face-${i}-${i % 5 === 0 ? 'İstanbul' : 'Latin'}`,
    }))
    const queries = ['', 'noto', 'ＳＣ bold', 'source 日本語', 'inter regular', 'face-12', 'İSTANBUL', 'missing', 'bold', 'regular', 'face']
    const reference = (query: string) => {
      const tokens = norm(query).split(/\s+/).filter(Boolean)
      return fonts.filter(font => {
        const text = norm(`${font.family} ${font.style || ''} ${font.postscript || ''}`)
        return tokens.every(token => text.includes(token))
      }).map(font => font.id).join(',')
    }
    const truth = queries.map(reference).join('|')
    return {
      truth,
      queries,
      base: () => queries.map(reference).join('|'),
      opt: () => queries.map(query => searchFontChoices(fonts, query).map(f => f.id).join(',')).join('|'),
    }
  },
})

cases.push({
  name: 'home-organization-5000',
  setup: () => {
    const entries: HomeListEntry[] = Array.from({ length: 5000 }, (_, i) => ({
      id: `entry-${i}`,
      name: i % 7 === 0 ? `同名设计 ${i % 17}` : i % 5 === 0 ? `Board ${i}.fig` : i % 11 === 0 ? `Poster ${i}.sketch` : `file ${i}`,
      updatedAt: Math.floor(i / 4), deleted: i % 19 === 0,
    }))
    const organization: HomeOrganization = {
      folders: [{ id: 'folder-1', name: 'Client' }],
      membership: Object.fromEntries(entries.filter((_, i) => i % 4 === 0).map(entry => [entry.id, 'folder-1'])),
      starred: entries.filter((_, i) => i % 6 === 0).map(entry => entry.id),
    }
    const configs: Array<{ options: Parameters<typeof visibleHomeEntries<HomeListEntry>>[1]; query: string }> = []
    for (const sort of ['updated', 'name'] as HomeSortKey[]) for (const direction of ['asc', 'desc'] as HomeSortDirection[]) {
      for (const query of ['', 'board', '同名', 'poster', 'FILE 1', 'missing']) {
        configs.push({ query, options: { section: 'recent' as HomeSection, query, format: 'all', sort, direction, organization, locale: sort === 'name' ? 'zh-Hans' : 'en' } })
      }
    }
    const reference = (options: Parameters<typeof visibleHomeEntries<HomeListEntry>>[1]) => {
      const query = options.query.trim().toLocaleLowerCase()
      const visible = entries.filter(entry => {
        if (entry.deleted) return false
        if (options.format !== 'all') {
          const lower = entry.name.trim().toLowerCase()
          const format = lower.endsWith('.fig') || lower.endsWith('.jam') || lower.endsWith('.deck') ? 'fig' : lower.endsWith('.sketch') ? 'sketch' : 'fd'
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
      }).map(entry => entry.id).join(',')
    }
    const truth = configs.map(c => reference(c.options)).join('|')
    // Warm the sorted cache; the UI then re-filters on each keystroke.
    for (const c of configs) visibleHomeEntries(entries, c.options)
    return {
      truth,
      queries: configs.map(c => c.query),
      base: () => configs.map(c => reference(c.options)).join('|'),
      opt: () => configs.map(c => visibleHomeEntries(entries, c.options).map(entry => entry.id).join(',')).join('|'),
    }
  },
})

function median(values: number[]) { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)] }
for (const item of cases) {
  const test = item.setup()
  const baseOut = test.base(), optOut = test.opt()
  if (baseOut !== test.truth || optOut !== test.truth) throw new Error(`${item.name}: parity failed`)
  const base: number[] = [], opt: number[] = []
  for (let round = 0; round < 9; round += 1) {
    for (const run of round % 2 === 0 ? [['base', test.base, base], ['opt', test.opt, opt]] as const : [['opt', test.opt, opt], ['base', test.base, base]] as const) {
      const start = performance.now()
      run[1]()
      run[2].push(performance.now() - start)
    }
  }
  const b = median(base), o = median(opt)
  console.log(JSON.stringify({ case: item.name, baseMs: +b.toFixed(2), optMs: +o.toFixed(2), speedup: +(b / o).toFixed(2), parity: 'ok' }))
}
