import assert from 'node:assert/strict'
import test from 'node:test'
import { portableWindowsBundleRoot } from '../scripts/release-windows-zip.mjs'

test('portable archive inspection requires one unambiguous Windows file tree', () => {
  const rows = ['futureox-win/', 'futureox-win/futureox-desgin.exe', 'futureox-win/resources/app.asar']
  assert.equal(portableWindowsBundleRoot(rows, ['drwx', '-rwx', '-rw-']), 'futureox-win')
  assert.throws(() => portableWindowsBundleRoot([...rows, 'another/'], ['drwx','-rwx','-rw-','drwx']), /one distribution directory/)
  assert.throws(() => portableWindowsBundleRoot([...rows, rows[2].toUpperCase()], ['drwx','-rwx','-rw-','-rw-']), /Duplicate/)
  assert.throws(() => portableWindowsBundleRoot(rows, ['drwx','lrwx','-rw-']), /regular files and directories/)
})
