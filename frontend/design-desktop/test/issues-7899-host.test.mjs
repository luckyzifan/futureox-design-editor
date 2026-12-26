import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readDesignClipboard } from '../src/clipboard.mjs'
import { appendDiagnosticSync, diagnosticFileAdapter, writeDiagnosticExport } from '../src/diagnostic-file.mjs'
import { sanitizeChildEnvironment } from '../src/document-capacity.mjs'
import { LOCAL_WINDOW_OWNER_MARKER, seedLocalWindowProfile, sweepOrphanedLocalWindowProfiles } from '../src/local-window-profile.mjs'
import { desktopMemoryBudgetCeilingMib, selectMemoryGovernorPolicy } from '../src/memory-policy.mjs'

function scratch(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'host-7899-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const row = { time: 100, severity: 'error', component: 'desktop', code: 'HOST_ERROR' }
const prior = JSON.stringify({ schema: 1, dropped: 2, records: [row] })

test('truncated crash journals preserve previous records and count one loss on recovery', async t => {
  const dir = scratch(t)
  const adapter = diagnosticFileAdapter(dir)
  await adapter.write(prior)
  const journal = path.join(dir, '.local-errors-v1.pending.json')
  const damage = data => writeFileSync(journal, data, { mode: 0o600 })
  damage('{"truncated')
  const snapshot = JSON.parse(await adapter.read())
  assert.equal(snapshot.dropped, 3)
  assert.equal(snapshot.records[0].code, row.code)
  assert.deepEqual(await adapter.update(state => state), snapshot)
  assert.equal(existsSync(journal), false)
  damage(Buffer.from([0xf0, 0x90]))
  const next = appendDiagnosticSync(dir, { ...row, time: 200 })
  assert.equal(next.dropped, 4)
  assert.equal(next.records.length, 2)
  assert.equal(existsSync(journal), false)
  damage('{')
  await adapter.write(prior)
  assert.equal(existsSync(journal), false)
})

test('diagnostic export rejects linked ancestors even above the immediate parent', async t => {
  const dir = scratch(t)
  const outside = path.join(dir, 'outside')
  mkdirSync(path.join(outside, 'child'), { recursive: true })
  symlinkSync(outside, path.join(dir, 'linked'), 'junction')
  await assert.rejects(writeDiagnosticExport(path.join(dir, 'linked', 'child', 'out.json'), prior), /Unsafe/)
  assert.equal(existsSync(path.join(outside, 'child', 'out.json')), false)
})

test('small machines and unknown host samples cannot grant an 8 GiB budget', () => {
  const GiB = 1024 ** 3
  assert.ok(desktopMemoryBudgetCeilingMib({ total: 4 * GiB, available: 2 * GiB }) <= 1536)
  assert.ok(desktopMemoryBudgetCeilingMib({ total: 4 * GiB }) <= 3072)
  assert.ok(desktopMemoryBudgetCeilingMib({ available: GiB }) <= 768)
  const input = { documentMemoryBytes: 4 * GiB }
  assert.ok(selectMemoryGovernorPolicy(input).groupBudgetBytes <= GiB)
  assert.throws(() => selectMemoryGovernorPolicy({ ...input, configured: '8192' }), TypeError)
})

const clipboard = types => ({ read: async () => [{ types: Object.keys(types), getType: async type => types[type] }] })
const readHtml = html => readDesignClipboard(clipboard({ 'text/html': new Blob([html]) }), 4096)
test('actual UTF-8 and binary clipboard sizes share the limit across representations', async () => {
  const big = { code: 'CLIPBOARD_TOO_LARGE' }
  await assert.rejects(readDesignClipboard(clipboard({ 'text/plain': { size: 1, text: async () => '界界' } }), 5), big)
  await assert.rejects(readDesignClipboard(clipboard({ 'image/png': { size: 1, arrayBuffer: async () => new ArrayBuffer(6) } }), 5), big)
  await assert.rejects(readDesignClipboard(clipboard({
    'text/html': new Blob(['abc']), 'text/plain': { size: 1, text: async () => '界' },
  }), 5), big)
})
test('inline SVG keeps CDATA, comments and closing-tag examples in quoted attributes', async () => {
  const svg = '<svg><style><![CDATA[/* </svg> */]]></style><!-- </svg> --><rect title="</svg>" width="10"/></svg>'
  assert.deepEqual(await readHtml(svg), { svg })
})
test('only Figma carriers outside raw text and unrelated attributes are active', async () => {
  const marker = '<!--(figma)QUJDRA==(/figma)-->'
  for (const fake of ['<script>const x = "' + marker + '"</script>', '<style>' + marker + '</style>',
    '<span title="' + marker + '"></span>', '<textarea>' + marker + '</textarea>']) {
    assert.deepEqual(await readHtml(fake), { html: fake })
    assert.deepEqual(await readHtml(fake + marker.replace('QUJDRA==', 'Wg==')), { figma: 'Wg==' })
  }
})
test('a linked LevelDB manifest aborts publication of the entire partition', { skip: process.platform === 'win32' }, t => {
  const dir = scratch(t)
  const storage = path.join('Partitions', 'forma-desktop', 'Local Storage')
  const level = path.join(dir, storage, 'leveldb')
  const peer = path.join(dir, 'peer')
  mkdirSync(level, { recursive: true })
  mkdirSync(peer)
  writeFileSync(path.join(level, 'CURRENT'), 'MANIFEST-000001\n')
  symlinkSync('CURRENT', path.join(level, 'MANIFEST-000001'))
  const result = seedLocalWindowProfile(dir, peer)
  assert.equal(result.copied, 0)
  assert.ok(result.skipped > 0)
  assert.equal(existsSync(path.join(peer, storage)), false)
})
test('an unreadable owner is never proof that a peer is dead', t => {
  const dir = scratch(t)
  const peer = path.join(dir, 'local-window-active')
  mkdirSync(peer)
  writeFileSync(path.join(peer, LOCAL_WINDOW_OWNER_MARKER), '{corrupt')
  const result = sweepOrphanedLocalWindowProfiles(dir, { now: Date.now() + 3600000, unmarkedGraceMs: 0 })
  assert.deepEqual(result.kept, ['local-window-active'])
  assert.ok(existsSync(peer))
})
test('strip OpenSSL module loaders without dropping unrelated child settings', () => {
  assert.deepEqual(sanitizeChildEnvironment({ LANG: 'en', OPENSSL_CONF: 'a', OPENSSL_MODULES: 'b', OpenSSL_Engines: 'c' }), { LANG: 'en' })
})
