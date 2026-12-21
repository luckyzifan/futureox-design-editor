import { expect, test } from 'vitest'
import {
  createHomeFolder, deleteHomeFolder, homeFileFormat, loadHomeOrganization, moveHomeEntries,
  parseHomeOrganization, removeHomeEntries, saveHomeOrganization, toggleHomeStar, visibleHomeEntries,
} from './home-organization'

const designs = [
  { id: 'a', name: 'Alpha', updatedAt: 1, deleted: false },
  { id: 'b', name: 'Board.fig', updatedAt: 2, deleted: false },
  { id: 'c', name: 'Poster.sketch', updatedAt: 3, deleted: true },
]

test('corrupt organization data fails closed and never widens into document fields', () => {
  expect(parseHomeOrganization(null)).toEqual({ folders: [], membership: {}, starred: [] })
  expect(parseHomeOrganization({ folders: [{ id: '../x', name: 'Bad' }, { id: 'folder-1', name: '  Client  ' }], membership: { '../a': 'folder-1', a: 'missing', b: 'folder-1' }, starred: ['ok', 4] })).toEqual({
    folders: [{ id: 'folder-1', name: 'Client' }],
    membership: { b: 'folder-1' },
    starred: ['ok'],
  })
  const storage = new Map<string, string>()
  const memory = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } }
  saveHomeOrganization(memory, { folders: [{ id: 'folder-1', name: 'Client' }], membership: { a: 'folder-1' }, starred: ['a'] })
  expect(loadHomeOrganization(memory).membership).toEqual({ a: 'folder-1' })
  storage.set('futureox.home.organization.v1', '{')
  expect(loadHomeOrganization(memory)).toEqual({ folders: [], membership: {}, starred: [] })
})

test('drafts are unfiled designs, stars do not move them, and format follows the file suffix', () => {
  let organization = createHomeFolder({ folders: [], membership: {}, starred: [] }, 'Client', 'folder-1')
  organization = moveHomeEntries(organization, ['a'], 'folder-1')
  organization = toggleHomeStar(organization, 'b')
  const options = { query: '', format: 'all' as const, sort: 'updated' as const, direction: 'desc' as const, organization, locale: 'en' }
  expect(visibleHomeEntries(designs, { ...options, section: 'drafts' }).map(entry => entry.id)).toEqual(['b'])
  expect(visibleHomeEntries(designs, { ...options, section: 'starred' }).map(entry => entry.id)).toEqual(['b'])
  expect(visibleHomeEntries(designs, { ...options, section: 'projects', folderId: 'folder-1' }).map(entry => entry.id)).toEqual(['a'])
  expect(visibleHomeEntries(designs, { ...options, section: 'trash' }).map(entry => entry.id)).toEqual(['c'])
  organization = deleteHomeFolder(organization, 'folder-1')
  expect(visibleHomeEntries(designs, { ...options, organization, section: 'drafts' }).map(entry => entry.id)).toEqual(['b', 'a'])
  expect(homeFileFormat('Board.fig')).toBe('fig')
  expect(homeFileFormat('Poster.sketch')).toBe('sketch')
  expect(homeFileFormat('未命名设计')).toBe('fd')
})

test('permanently deleted designs drop star and folder metadata without touching other entries', () => {
  let organization = createHomeFolder({ folders: [], membership: {}, starred: [] }, 'Client', 'folder-1')
  organization = moveHomeEntries(organization, ['a', 'b'], 'folder-1')
  organization = toggleHomeStar(organization, 'a')
  organization = toggleHomeStar(organization, 'b')
  const next = removeHomeEntries(organization, ['a'])
  expect(next.membership).toEqual({ b: 'folder-1' })
  expect(next.starred).toEqual(['b'])
  expect(removeHomeEntries(next, ['missing'])).toBe(next)
})
