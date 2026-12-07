import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { updateFeedRecord, writeUpdateFeed } from '../scripts/windows-update-feed.mjs'

async function archive(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-win-update-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const zip = path.join(root, 'futureox-design-0.1.0-windows-x64.zip')
  await writeFile(zip, 'portable zip bytes')
  return { root, zip, outDir: path.join(root, 'feed') }
}

test('the emitted feed and runtime configuration are disabled by default', async t => {
  const { zip, outDir } = await archive(t)
  const result = await writeUpdateFeed({ archive: zip, version: '0.1.0', outDir, baseUrl: 'https://updates.example.invalid/win' })
  assert.equal(result.feed.enabled, false)
  assert.equal(result.feed.feedUrl, null)
  assert.equal(result.feed.releases.length, 1)
  assert.match(result.feed.releases[0].sha256, /^[a-f0-9]{64}$/)
  assert.equal(result.feed.releases[0].url, 'https://updates.example.invalid/win/futureox-design-0.1.0-windows-x64.zip')
  const config = JSON.parse(await readFile(result.configPath, 'utf8'))
  assert.equal(config.enabled, false)
  assert.equal(config.feedUrl, null)
})

test('enabling updates requires an explicit HTTPS feed and never defaults to a remote host', async t => {
  const { zip, root } = await archive(t)
  assert.throws(() => updateFeedRecord({ archive: zip, version: '0.1.0', enabled: true }),
    /requires an explicit feed base URL/)
  assert.throws(() => updateFeedRecord({ archive: zip, version: '0.1.0', enabled: true, baseUrl: 'http://updates.example.invalid' }),
    /requires HTTPS/)
  assert.throws(() => updateFeedRecord({ archive: zip, version: '0.1.0', enabled: false, baseUrl: 'ftp://updates.example.invalid' }),
    /http\(s\)/)
  assert.throws(() => updateFeedRecord({ archive: zip, version: 'next', enabled: false }), /release version/)
  assert.throws(() => updateFeedRecord({ archive: path.join(root, 'missing.zip'), version: '0.1.0', enabled: false }), /missing/)
  const enabled = updateFeedRecord({ archive: zip, version: '0.1.0', enabled: true, baseUrl: 'https://updates.example.invalid' })
  assert.equal(enabled.enabled, true)
  assert.match(enabled.feedUrl, /^https:\/\/updates\.example\.invalid\/futureox-design-0\.1\.0-windows-x64\.zip$/)
})