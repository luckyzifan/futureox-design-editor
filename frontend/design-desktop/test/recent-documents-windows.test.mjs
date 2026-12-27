import assert from 'node:assert/strict'
import test from 'node:test'
import {
  recentMenuItemLabel,
  RecentDocumentsStore,
  sanitizeRecentDocuments,
} from '../src/recent-documents.mjs'

test('Windows deduplicates drive paths and refuses both UNC separator variants without rewriting the path used for opening', async () => {
  const drive = 'C:\\Design Work\\草稿.FD'
  const driveAlias = 'c:/design work/草稿.fd'
  const network = '\\\\server\\shared\\概念.sketch'
  const networkAlias = '//SERVER/shared/概念.sketch'
  assert.deepEqual(sanitizeRecentDocuments([drive, driveAlias, network, networkAlias], 'win32'), [drive])

  const recents = new RecentDocumentsStore({ platform: 'win32', getSystemRecent: () => [driveAlias, networkAlias] })
  await recents.load()
  recents.add(drive)
  recents.add(network)
  assert.deepEqual(recents.list(), [drive])
})

test('Windows recent menu disambiguates case variants in different folders; Linux stays case-sensitive', () => {
  const first = 'C:\\交付\\Mockup.FD'
  const second = 'D:/归档/mockup.fd'
  assert.equal(recentMenuItemLabel(first, [first, second], 'win32'), 'Mockup.FD (交付)')
  assert.equal(recentMenuItemLabel(second, [first, second], 'win32'), 'mockup.fd (归档)')
  const posix = ['/handoff/Mockup.FD', '/archive/mockup.fd']
  assert.equal(recentMenuItemLabel(posix[0], posix, 'linux'), 'Mockup.FD')
  assert.deepEqual(sanitizeRecentDocuments(posix, 'linux'), posix)
})
