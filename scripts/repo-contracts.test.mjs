import { execFileSync } from 'node:child_process'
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

test('ICC resolution requires the direct vendored dependency in both manifests', async t => {
  const manifest = 'design-studio/Cargo.toml'
  const kernel = 'design-studio/crates/design-kernel/Cargo.toml'
  const vendor = 'vendor/moxcms/Cargo.toml'
  const workspace = '[workspace.dependencies]\nmoxcms = { version = "0.8.1" }\n[patch.crates-io]\nmoxcms = { path = "../vendor/moxcms" }\n'
  const dir = await createTempRepo(t, {
    [manifest]: workspace,
    [kernel]: '[dependencies]\nmoxcms.workspace = true\n',
    [vendor]: '[package]\nname = "moxcms"\nversion = "0.8.1"\n',
  })
  const violations = () => checkRepoContracts(dir).violations.filter(row => row.rule === 'vendored-icc-dependency')
  assert.deepEqual(violations().map(row => row.file), [manifest])
  await writeFile(path.join(dir, manifest), workspace.replace('version =', 'path = "../vendor/moxcms", version ='))
  assert.deepEqual(violations(), [])
  await writeFile(path.join(dir, kernel), '[dependencies]\nmoxcms = "0.8.1"\n')
  assert.deepEqual(violations().map(row => row.file), [kernel])
})

test('ICC lock gate rejects a registry moxcms and a vendor/lock version drift', async t => {
  const manifest = 'design-studio/Cargo.toml'
  const kernel = 'design-studio/crates/design-kernel/Cargo.toml'
  const vendor = 'vendor/moxcms/Cargo.toml'
  const lock = 'design-studio/Cargo.lock'
  const dir = await createTempRepo(t, {
    [manifest]: '[workspace.dependencies]\nmoxcms = { path = "../vendor/moxcms", version = "0.8.1" }\n',
    [kernel]: '[dependencies]\nmoxcms.workspace = true\n',
    [vendor]: '[package]\nname = "moxcms"\nversion = "0.8.1"\n',
    [lock]: '[[package]]\nname = "moxcms"\nversion = "0.8.1"\n',
  })
  const violations = () => checkRepoContracts(dir).violations.filter(row => row.rule === 'vendored-icc-dependency')
  assert.deepEqual(violations(), [])
  await writeFile(path.join(dir, lock), '[[package]]\r\nname = "moxcms"\r\nversion = "0.8.1"\r\n')
  assert.deepEqual(violations(), [])
  await writeFile(path.join(dir, lock), '[[package]]\nname = "moxcms"\nversion = "0.9.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "x"\n')
  assert.deepEqual(violations().map(row => row.file), [lock])
  await writeFile(path.join(dir, lock), '[[package]]\nname = "moxcms"\nversion = "0.9.1"\n')
  assert.deepEqual(violations().map(row => row.file), [lock])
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

test('negative control: catches reintroduced collaboration, web server, cursor chat, or PWA manifest artifacts in pure-local desktop repo', async t => {
  const dir = await createTempRepo(t, {
    'design-studio/crates/design-server/Cargo.toml': '[package]\nname = "futureox-design-server"\n',
    'frontend/design-client/src/CloudWorkspacePanel.tsx': 'export function CloudWorkspacePanel() { return null }\n',
    'frontend/design-client/src/CursorChat.tsx': 'export function CursorChat() { return null }\n',
    'frontend/design-client/public/manifest.webmanifest': '{"name":"Futureox"}\n',
    'frontend/design-client/index.html': '<!doctype html><link rel="manifest" href="/manifest.webmanifest"/>\n',
    'frontend/design-desktop/src/preload.cjs': "const api = { cloud: Object.freeze({ status: () => invoke('cloud-status') }) }\n",
    'frontend/design-desktop/src/main.mjs': "registerMethods('cloud', cloud, ['status'])\n",
    'frontend/design-client/src/persistence.ts': "export class Backend { list() { return fetch('/api/design/documents') } }\n",
  })
  const res = checkRepoContracts(dir)
  assert.equal(res.ok, false)
  const rules = res.violations.filter(v => v.rule === 'pure-local-desktop-only').map(v => v.file)
  assert.ok(rules.includes('design-studio/crates/design-server'))
  assert.ok(rules.includes('frontend/design-client/src/CloudWorkspacePanel.tsx'))
  assert.ok(rules.includes('frontend/design-client/src/CursorChat.tsx'))
  assert.ok(rules.includes('frontend/design-client/public/manifest.webmanifest'))
  assert.ok(rules.includes('frontend/design-client/index.html'))
  assert.ok(rules.includes('frontend/design-desktop/src/preload.cjs'))
  assert.ok(rules.includes('frontend/design-desktop/src/main.mjs'))
  assert.ok(rules.includes('frontend/design-client/src/persistence.ts'))
})

test('publication boundary checks staged bytes, private directories and dependencies, without blocking public protocols',async t=>{
  const dir = await createTempRepo(t,{
    'commercial/tools/data.bin':'sample',
    'src/example.ts':'// SPDX-License-Identifier: LicenseRef-Futureox-'+'Commercial',
    'package.json':JSON.stringify({dependencies:{['@futureox/design-'+'pro']:'*'}}),
    'src/open.ts':'// SPDX-License-Identifier: AGPL-3.0-only',
    'examples/package.json':JSON.stringify({name:'@futureox/design-protocol'}),
  })
  const git=(...args)=>execFileSync('git',args,{cwd:dir,stdio:'ignore'})
  git('init','-q')
  git('add','.')
  await writeFile(path.join(dir,'src/example.ts'),'// unrelated local changes')
  const blocked=()=>checkRepoContracts(dir).violations.filter(v=>v.rule==='community-product-boundary').map(v=>v.file)
  assert.deepEqual(blocked(),['commercial/tools/data.bin','package.json','src/example.ts'])
  git('rm','--cached','-r','commercial','package.json')
  git('add','src/example.ts')
  assert.deepEqual(blocked(),[])
})
