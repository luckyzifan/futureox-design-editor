import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildComponentInventory, parseTreeLine } from '../scripts/release-component-inventory.mjs'
import { readOpenTypeVersion } from '../scripts/release-package-bytes.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const records = ['darwin-arm64', 'linux-x64', 'win32-x64']
const HEX64 = /^[0-9a-f]{64}$/
const CARGO_NOTICES = 'frontend/design-desktop/third-party-notices/cargo'
const REQUIRED_KINDS = ['electron', 'javascript', 'rust', 'native', 'wasm', 'font', 'icon']
const DISTRIBUTIONS = new Set(['in_release_package', 'bundled_in_release_package', 'linked_into_packaged_binary'])

test('the committed 0.0.0.1 records stay per-component traceable and self-consistent', async () => {
  for (const platform of records) {
    const record = JSON.parse(await readFile(path.join(repo, `docs/publication/release-component-inventory-0.0.0.1-${platform}.json`), 'utf8'))
    assert.equal(record.schema, 1)
    assert.equal(record.issue, 88)
    assert.equal(record.platform, platform)
    assert.ok(record.package.filename.length > 0)
    assert.match(record.package.sha256, HEX64)
    assert.match(record.package.sourceCommit, /^[0-9a-f]{40}$/)
    assert.equal(record.package.profile, 'release')
    assert.ok(record.package.rustTarget.length > 0)
    assert.ok(record.package.sizeBytes > 0)
    assert.ok(record.package.files > 0)
    assert.ok(record.package.contentFiles > 0)
    assert.equal(['match', 'mismatch'].includes(record.package.declaredVersusBytes), true)
    assert.equal(record.counts.components, record.components.length)
    assert.equal(Object.values(record.counts.byKind).reduce((sum, value) => sum + value, 0), record.components.length)
    for (const kind of REQUIRED_KINDS) assert.ok(record.counts.byKind[kind] > 0, `${platform}: ${kind}`)
    assert.equal(record.electronRuntimeFiles.length, record.counts.electronFiles)
    assert.equal(record.counts.javascriptDevelopmentLeaked, 0)
    assert.ok(record.counts.javascriptDevelopmentOnly > 0)
    assert.ok(record.counts.lockPackagesNotInPackage > 0)
    for (const item of record.components) {
      assert.equal(typeof item.kind, 'string')
      assert.equal(typeof item.id, 'string')
      assert.equal(DISTRIBUTIONS.has(item.distribution), true, `${platform}: ${item.id}`)
      assert.match(item.sha256, HEX64, `${platform}: ${item.id}`)
      assert.equal(typeof item.traceable, 'boolean')
      assert.ok(Array.isArray(item.notices))
      if (item.traceable) {
        assert.ok(item.license, `${platform}: ${item.id} missing license`)
        assert.ok(item.notices.length > 0, `${platform}: ${item.id} missing notice`)
        assert.equal(item.gap ?? null, null)
      } else {
        assert.ok(item.gap, `${platform}: ${item.id} not traceable without a gap`)
      }
    }
    assert.ok(Array.isArray(record.gaps))
    for (const gap of record.gaps) {
      assert.equal(typeof gap.kind, 'string')
      assert.equal(typeof gap.id, 'string')
      assert.equal(typeof gap.gap, 'string')
    }
  }
})

test('inventory without release bytes names the packaging inputs and does not claim a signed release', () => {
  const report = buildComponentInventory({ releaseDir: path.join(repo, 'frontend/design-desktop/release-missing'), electronDist: null })
  assert.equal(report.scope, 'packaging_inputs_not_a_signed_release')
  assert.equal(report.releaseAcceptance, 'not_closed')
  assert.equal(report.formalSignedPackage, 'not_supplied')
  assert.equal(report.confirmedRuntimeFault, false)
  assert.equal(report.packageResources.status, 'not_run')
  assert.equal(report.packageResources.formalRelease, false)
})

test('font version comes from the shipped TTF name table when no manifest is available', async () => {
  const bytes = await readFile(path.join(repo, 'frontend/design-client/public/fonts/abeezee/ABeeZee-Regular.ttf'))
  assert.equal(readOpenTypeVersion(bytes), '1.003')
  assert.equal(readOpenTypeVersion(Buffer.from('not a font')), null)
  assert.equal(readOpenTypeVersion(bytes.subarray(0, 11)), null)
})
test('local Cargo paths retain package identity on Windows and Unix runners', () => {
  for (const folder of ['/tmp/project', 'D:\\a\\repo name', 'D:/workspace', '\\\\server\\repo']) {
    const entry = parseTreeLine(`editor v0.1.0 (${folder})\tMIT (*)`)
    assert.equal(entry.id, 'editor@0.1.0')
    assert.equal(entry.manifestDir, folder)
    assert.equal(entry.license, 'MIT')
  }
  assert.equal(parseTreeLine('lib v1.2.3 (proc-macro)\tMIT').procMacro, true)
})

test('notices the inventory verifies by their original SHA-256 keep their committed bytes on any checkout', async () => {
  // Recorded hashes describe the committed bytes. A Windows checkout with
  // core.autocrlf=true rewrites text files with CRLF, so every pinned notice
  // has to opt out of that conversion in .gitattributes.
  const provenance = JSON.parse(await readFile(path.join(repo, 'frontend/design-client/public/color-fixtures/PROVENANCE.json'), 'utf8'))
  const notices = await readdir(path.join(repo, CARGO_NOTICES), { recursive: true, withFileTypes: true })
  const pinned = [
    'LICENSE',
    ...Object.values(provenance.notices).map(notice => notice.repoPath),
    ...notices.filter(entry => entry.isFile()).map(entry =>
      path.posix.join(CARGO_NOTICES, path.relative(path.join(repo, CARGO_NOTICES), path.join(entry.parentPath, entry.name)).split(path.sep).join('/')))
  ]
  const files = [...new Set(pinned)]
  // An ordinary source file rides along only to show the lookup is live.
  const converted = 'frontend/design-desktop/package.json'
  const queried = spawnSync('git', ['check-attr', '-z', '--stdin', 'text'], {
    cwd: repo,
    input: [...files, converted].join('\0') + '\0',
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  assert.equal(queried.status, 0, queried.stderr)
  // -z keeps every path byte-exact: <path> NUL text NUL <value> NUL, repeated.
  const fields = queried.stdout.split('\0')
  const attributes = new Map()
  for (let at = 0; fields[at]; at += 3) attributes.set(fields[at], fields[at + 2])
  assert.equal(attributes.size, files.length + 1)
  assert.notEqual(attributes.get(converted), 'unset')
  for (const file of files) assert.equal(attributes.get(file), 'unset', `${file} is converted on checkout; keep it byte-exact in .gitattributes`)
})
