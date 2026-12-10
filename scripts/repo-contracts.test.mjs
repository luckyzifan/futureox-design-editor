import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkRepoContracts } from './check-repo-contracts.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function createTempRepo(t, files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-repo-contracts-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
  return dir
}

test('current repository passes all repository contract checks', () => {
  const result = checkRepoContracts(REPO_ROOT)
  assert.deepEqual(result.violations, [])
  assert.equal(result.ok, true)
})

test('negative control: catches forbidden Node/Electron imports in design-client runtime code', async t => {
  const dir = await createTempRepo(t, {
    'frontend/design-client/src/bad-runtime.ts': "import fs from 'node:fs'\nexport const x = fs\n",
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'client-runtime-boundary' && v.file === 'frontend/design-client/src/bad-runtime.ts'))
})

test('negative control: catches design-client or React imports in design-mcp/src', async t => {
  const dir = await createTempRepo(t, {
    'frontend/design-mcp/src/bad-adapter.mjs': "import { Editor } from '../../design-client/src/engine'\nexport default Editor\n",
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'mcp-thin-adapter-boundary'))
})

test('negative control: catches missing SQLite WAL/FULL/BEGIN IMMEDIATE pragmas', async t => {
  const dir = await createTempRepo(t, {
    'design-studio/crates/design-desktop-backend/src/workspace.rs': 'fn open() { let _ = "PRAGMA journal_mode=DELETE"; }\n',
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.equal(res.violations.filter(v => v.rule === 'sqlite-durability-boundary').length, 3)
})

test('negative control: catches local Electron runner missing freshness check and cleanup', async t => {
  const dir = await createTempRepo(t, {
    'frontend/design-desktop/scripts/unsafe-runner.mjs': 'import { _electron } from "@playwright/test"\nawait _electron.launch({ args: ["."] })\n',
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'electron-runner-freshness'))
  assert.ok(res.violations.some(v => v.rule === 'electron-runner-cleanup'))
})

test('negative control: catches mocked coreDesktop in an electron-named E2E test', async t => {
  const dir = await createTempRepo(t, {
    'frontend/design-desktop/test/fake-electron.test.mjs': 'window.coreDesktop = { save: () => {} }\n',
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'electron-test-no-mock-bridge'))
})

test('negative control: catches broken relative Markdown links, machine-local paths, and bad SKILL.md frontmatter', async t => {
  const dir = await createTempRepo(t, {
    'README.md': 'See [missing](docs/DOES_NOT_EXIST.md)\nPath: /Users/alice/secret\n',
    '.agents/skills/demo/SKILL.md': '# Missing frontmatter\n',
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'markdown-relative-links'))
  assert.ok(res.violations.some(v => v.rule === 'no-machine-local-paths'))
  assert.ok(res.violations.some(v => v.rule === 'skill-frontmatter-contract'))
})

test('negative control: catches React or presentation imports in pure kernel policy modules', async t => {
  const dir = await createTempRepo(t, {
    'frontend/design-client/src/kernel/render-flag-policy.ts': "import { MAX_PREVIEW_SCALE_RATIO } from './tile-preview'\nexport const r = MAX_PREVIEW_SCALE_RATIO\n",
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'pure-policy-no-react'))
})

test('negative control: catches a vendored moxcms version that no longer satisfies the workspace requirement', async t => {
  const dir = await createTempRepo(t, {
    'design-studio/Cargo.toml': '[workspace.dependencies]\nmoxcms = { version = "0.9", features = ["extended_range"] }\n\n[patch.crates-io]\nmoxcms = { path = "../vendor/moxcms" }\n',
    'vendor/moxcms/Cargo.toml': '[package]\nname = "moxcms"\nversion = "0.8.1"\n',
    'design-studio/Cargo.lock': '[[package]]\nname = "futureox-design-kernel"\nversion = "0.1.0"\ndependencies = [\n "moxcms 0.9.1",\n]\n\n[[package]]\nname = "moxcms"\nversion = "0.8.1"\n\n[[package]]\nname = "moxcms"\nversion = "0.9.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "396077b717181ce3f9a6b66739b269b82d756be5ec0f76be0bc40a7c51775830"\n',
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'vendored-patch-semver' && v.file === 'vendor/moxcms/Cargo.toml'))
})

test('negative control: catches a Cargo.lock that links registry moxcms past a valid vendor patch', async t => {
  const dir = await createTempRepo(t, {
    'design-studio/Cargo.toml': '[workspace.dependencies]\nmoxcms = { version = "0.9", features = ["extended_range"] }\n\n[patch.crates-io]\nmoxcms = { path = "../vendor/moxcms" }\n',
    'vendor/moxcms/Cargo.toml': '[package]\nname = "moxcms"\nversion = "0.9.1"\n',
    'design-studio/Cargo.lock': '[[package]]\nname = "futureox-design-kernel"\nversion = "0.1.0"\ndependencies = [\n "moxcms 0.9.1",\n]\n\n[[package]]\nname = "moxcms"\nversion = "0.9.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "396077b717181ce3f9a6b66739b269b82d756be5ec0f76be0bc40a7c51775830"\n',
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'vendored-patch-semver' && v.file === 'design-studio/Cargo.lock'))
})

test('negative control: accepts a matching vendored moxcms version and lock linkage', async t => {
  const dir = await createTempRepo(t, {
    'design-studio/Cargo.toml': '[workspace.dependencies]\nmoxcms = { version = "0.9", features = ["extended_range"] }\n\n[patch.crates-io]\nmoxcms = { path = "../vendor/moxcms" }\n',
    'vendor/moxcms/Cargo.toml': '[package]\nname = "moxcms"\nversion = "0.9.1"\n',
    'design-studio/Cargo.lock': '[[package]]\nname = "futureox-design-kernel"\nversion = "0.1.0"\ndependencies = [\n "moxcms 0.9.1",\n]\n\n[[package]]\nname = "moxcms"\nversion = "0.8.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "bb85c154ba489f01b25c0d36ae69a87e4a1c73a72631fc6c0eb6dde34a73e44b"\n\n[[package]]\nname = "moxcms"\nversion = "0.9.1"\n',
  })
  const res = checkRepoContracts(dir)
  assert.deepEqual(res.violations.filter(v => v.rule === 'vendored-patch-semver'), [])
})

test('negative control: catches corrupted Markdown control characters', async t => {
  const dir = await createTempRepo(t, {
    'testing/README.md': 'powershell --log-dir .\\test-results\n`\\.\\pipe\x0cutureox-design-*`\n',
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'docs-control-characters' && v.file === 'testing/README.md'))
})

test('negative control: catches duplicated plugin host coverage rows', async t => {
  const dir = await createTempRepo(t, {
    'docs/FIGMA_PLUGIN_HOST_V1.md': [
      '| `figma.createPaintStyle` | partial | First |',
      '| `figma.createPaintStyle` | partial | Duplicate |',
      '',
    ].join('\n'),
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.rule === 'docs-duplicate-table-rows' && v.file === 'docs/FIGMA_PLUGIN_HOST_V1.md'))
})
