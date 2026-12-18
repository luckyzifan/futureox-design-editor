import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, cp, writeFile, readFile, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from '../../design-client/node_modules/vite/dist/node/index.js'
import { productionPublicAssets, copyProductionPublic } from '../../design-client/scripts/production-public.mjs'
import { assertCleanRendererStaging, isExcludedRendererPath, packageRendererFilter } from '../scripts/package-source.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const publicDir = path.join(root, 'frontend/design-client/public')

test('actual Vite production build excludes references and preserves font, branding and licenses', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'futureox-distribution-'))
  try {
    await writeFile(path.join(temp, 'index.html'), '<!doctype html><title>Distribution contract</title>')
    await build({ configFile: false, root: temp, publicDir, plugins: [productionPublicAssets()], logLevel: 'silent', build: { outDir: 'dist', emptyOutDir: true } })
    await assert.rejects(access(path.join(temp, 'dist/fidelity')), { code: 'ENOENT' })
    await assert.rejects(access(path.join(temp, 'dist/figma-blur-verify.html')), { code: 'ENOENT' })
    await assert.rejects(access(path.join(temp, 'dist/canvas-chrome-verify.html')), { code: 'ENOENT' })
    await assert.rejects(access(path.join(temp, 'dist/sdf-shadow-verify.html')), { code: 'ENOENT' })
    await access(path.join(temp, 'dist/color-fixtures/PROVENANCE.json'))
    await access(path.join(temp, 'dist/color-fixtures/p3-red-icc.png'))
    for (const name of ['fonts/NotoSansSC.ttf', 'fonts/OFL.txt', 'fonts/source.json', 'branding/futureox-desgin.svg', 'licenses/lucide-react-LICENSE.txt', 'licenses/NotoSansSC-OFL.txt', 'licenses/inventory.json']) {
      assert.deepEqual(await readFile(path.join(temp, 'dist', name)), await readFile(path.join(publicDir, name)))
    }
    // Exclusion must never delete the original reference/evidence source.
    await access(path.join(publicDir, 'fidelity/mcp-2026-10-06/provenance.json'))
    await access(path.join(publicDir, 'figma-blur-verify.html'))
    await access(path.join(publicDir, 'canvas-chrome-verify.html'))
    await access(path.join(publicDir, 'sdf-shadow-verify.html'))
  } finally { await rm(temp, { recursive: true, force: true }) }
})
test('asset copier refuses source/output overlap', async () => {
  await assert.rejects(copyProductionPublic(publicDir, publicDir), /separate directories/)
  await assert.rejects(copyProductionPublic(publicDir, path.join(publicDir, 'dist')), /separate directories/)
})
test('native font and package paths retain notices and reject stale reference output', async () => {
  const buildSource = await readFile(path.join(root, 'frontend/design-desktop/scripts/build.mjs'), 'utf8')
  assert.match(buildSource, /\['OFL.txt', 'source.json'\]/)
  const packageSource = await readFile(path.join(root, 'frontend/design-desktop/scripts/package.mjs'), 'utf8')
  assert.match(packageSource, /dist\/renderer\/fidelity/)
  assert.match(packageSource, /figma-blur-verify\.html/)
  assert.match(packageSource, /canvas-chrome-verify\.html/)
  assert.match(packageSource, /sdf-shadow-verify\.html/)
  const lucide = await readFile(path.join(publicDir, 'licenses/lucide-react-LICENSE.txt'), 'utf8')
  assert.match(lucide, /ISC License/); assert.match(lucide, /Cole Bemis/); assert.match(lucide, /The MIT License/)
})

test('distributed notices match installed runtime packages', async () => {
  const inventory = JSON.parse(await readFile(path.join(publicDir, 'licenses/inventory.json'), 'utf8'))
  for (const item of inventory.packages) {
    if(item.package==='flo_curves'){
      const vendored=path.join(root,'vendor/flo_curves')
      const cargo=await readFile(path.join(vendored,'Cargo.toml'),'utf8')
      assert.equal(item.version,cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1])
      assert.deepEqual(await readFile(path.join(publicDir,'licenses',item.file)),await readFile(path.join(vendored,'LICENSE')))
      continue
    }
    if (item.source?.startsWith('https://crates.io/crates/')) {
      const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--offline', '--format-version', '1',
        '--manifest-path', path.join(root, 'design-studio/Cargo.toml')], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }))
      const installed = metadata.packages.find(p => p.name === item.package && p.version === item.version)
      assert.ok(installed, `Missing native dependency ${item.package}`)
      assert.deepEqual(await readFile(path.join(publicDir, 'licenses', item.file)),
        await readFile(path.join(path.dirname(installed.manifest_path), 'LICENSE')))
      continue
    }
    const installed = path.join(root, 'frontend/design-client/node_modules', item.package)
    const metadata = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'))
    assert.equal(item.version, metadata.version, `Refresh notice inventory for ${item.package}`)
    if (item.package !== 'kiwi-schema') assert.deepEqual(await readFile(path.join(publicDir, 'licenses', item.file)), await readFile(path.join(installed, 'LICENSE')))
  }
})

test('configuration passes its actual captured WASM identity into the production copy plugin', async () => {
  const { default: configure } = await import('../../design-client/vite.config.ts')
  const config = await configure({ command: 'build', mode: 'production' })
  assert.equal(config.build.rolldownOptions.output.sourcemapExcludeSources, true)
  const identity = JSON.parse(config.define.__CORE_RENDER_DIAGNOSTIC_BUILD__)
  assert.equal(identity.producerIdentityStatus, 2)
  const plugin = config.plugins.find(value => value.name === 'futureox-production-public-assets')
  const temp = await mkdtemp(path.join(tmpdir(), 'futureox-config-wasm-'))
  try {
    const from = path.join(temp, 'public'), to = path.join(temp, 'dist')
    await mkdir(path.join(from, 'kernel'), { recursive: true })
    await copyFile(path.join(publicDir, 'kernel/design_kernel_bg.wasm'), path.join(from, 'kernel/design_kernel_bg.wasm'))
    plugin.configResolved({ root: path.join(root, 'frontend/design-client'), publicDir: from, build: { outDir: to } })
    await plugin.writeBundle()
    assert.deepEqual(await readFile(path.join(to, 'kernel/design_kernel_bg.wasm')), await readFile(path.join(publicDir, 'kernel/design_kernel_bg.wasm')))
    await writeFile(path.join(from, 'kernel/design_kernel_bg.wasm'), 'different bytes')
    await assert.rejects(plugin.writeBundle(), /WASM/)
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('desktop renderer staging filter excludes verification HTML and fidelity assets while preserving runtime files', async () => {
  assert.equal(isExcludedRendererPath('index.html'), false)
  assert.equal(isExcludedRendererPath('prototype.html'), false)
  assert.equal(isExcludedRendererPath('assets/prototype.html'), true)
  assert.equal(isExcludedRendererPath('assets/index-123.js'), false)
  assert.equal(isExcludedRendererPath('licenses/NotoSansSC-OFL.txt'), false)
  assert.equal(isExcludedRendererPath('fidelity/mcp-2026-10-06/compare.html'), true)
  assert.equal(isExcludedRendererPath('fidelity/mcp-2026-10-06/provenance.json'), true)
  assert.equal(isExcludedRendererPath('figma-blur-verify.html'), true)
  assert.equal(isExcludedRendererPath('canvas-chrome-verify.html'), true)
  assert.equal(isExcludedRendererPath('sdf-shadow-verify.html'), true)
  assert.equal(isExcludedRendererPath('gpu-benchmark.html'), true)
  assert.equal(isExcludedRendererPath('profile-render.html'), true)
  assert.equal(isExcludedRendererPath('zoom-test-guide.html'), true)
  assert.equal(isExcludedRendererPath('nested/diagnostic.htm'), true)

  const temp = await mkdtemp(path.join(tmpdir(), 'futureox-renderer-stage-'))
  try {
    const rendererSource = path.join(temp, 'dist-renderer')
    const stagedApp = path.join(temp, 'staged-app')
    const retained = [
      ['index.html', '<!doctype html><title>Futureox Design</title>\n'],
      ['assets/index.js', 'console.log("app")\n'],
      ['assets/index.js.map', '{"version":3,"sources":[]}\n'],
      ['assets/index.css', 'body{margin:0}\n'],
      ['fonts/NotoSansSC.ttf', 'font-bytes'],
      ['fonts/OFL.txt', 'OFL-1.1'],
      ['fonts/source.json', '{"font":"NotoSansSC"}\n'],
      ['kernel/design_kernel_bg.wasm', '\0asm\x01\0\0\0'],
      ['branding/futureox-desgin.svg', '<svg/>\n'],
      ['color-fixtures/p3-red-icc.png', 'png-fixture'],
      ['color-fixtures/PROVENANCE.json', '{}\n'],
      ['licenses/react-LICENSE.txt', 'MIT License\n'],
      ['licenses/inventory.json', '{"packages":[]}\n'],
    ]
    const excluded = [
      'fidelity/mcp-2026-10-06/compare.html',
      'fidelity/mcp-2026-10-06/provenance.json',
      'figma-blur-verify.html',
      'canvas-chrome-verify.html',
      'sdf-shadow-verify.html',
      'canvas-check.html',
      'gpu-benchmark.html',
      'profile-render.html',
      'zoom-test-guide.html',
      'diagnostics/extra.htm',
    ]
    for (const [relative, contents] of retained) {
      const target = path.join(rendererSource, relative)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, contents)
    }
    for (const relative of excluded) {
      const target = path.join(rendererSource, relative)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, `<html>${relative}</html>\n`)
    }
    await mkdir(path.join(stagedApp, 'src'), { recursive: true })
    await mkdir(path.join(stagedApp, 'assets/branding'), { recursive: true })
    await writeFile(path.join(stagedApp, 'src/main.mjs'), 'export default 1\n')
    await writeFile(path.join(stagedApp, 'assets/branding/mark.png'), 'png')
    await cp(rendererSource, path.join(stagedApp, 'renderer'), {
      recursive: true,
      filter: packageRendererFilter(rendererSource),
    })

    assertCleanRendererStaging(stagedApp)
    for (const [relative, contents] of retained) {
      assert.equal(await readFile(path.join(stagedApp, 'renderer', relative), 'utf8'), contents, relative)
    }
    for (const relative of excluded) {
      await assert.rejects(access(path.join(stagedApp, 'renderer', relative)), { code: 'ENOENT' }, relative)
      // Source files in dist-renderer remain untouched.
      await access(path.join(rendererSource, relative))
    }

    await writeFile(path.join(stagedApp, 'renderer/gpu-benchmark.html'), '<html>leaked</html>')
    assert.throws(() => assertCleanRendererStaging(stagedApp), /Forbidden verification or excluded files.*gpu-benchmark\.html/)
    await rm(path.join(stagedApp, 'renderer/gpu-benchmark.html'))

    await writeFile(path.join(stagedApp, 'src/debug.html'), '<html>leaked</html>')
    assert.throws(() => assertCleanRendererStaging(stagedApp), /src\/debug\.html/)
    await rm(path.join(stagedApp, 'src/debug.html'))

    await mkdir(path.join(stagedApp, 'src/pet'), { recursive: true })
    await writeFile(path.join(stagedApp, 'src/pet/controller.mjs'), 'retired')
    assert.throws(() => assertCleanRendererStaging(stagedApp), /src\/pet\/controller\.mjs/)
    await rm(path.join(stagedApp, 'src/pet'), { recursive: true, force: true })

    await rm(path.join(stagedApp, 'renderer/index.html'))
    assert.throws(() => assertCleanRendererStaging(stagedApp), /missing index\.html/)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
