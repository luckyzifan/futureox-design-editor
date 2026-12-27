import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { access, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from '../../design-client/node_modules/vite/dist/node/index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const client = path.join(root, 'frontend/design-client')
const generated = path.join(client, 'src/generated/design-kernel/design_kernel.js')
const wasm = path.join(client, 'public/kernel/design_kernel_bg.wasm')
const ready = existsSync(generated) && existsSync(wasm)

test('renderer production build keeps Home preload small, splits editor chunks and emits one panel implementation chunk', { skip: ready ? false : 'generated kernel bindings are not present' }, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'futureox-coldstart-bundle-'))
  const previousSourcemap = process.env.VITE_SOURCEMAP
  process.env.VITE_SOURCEMAP = '0'
  try {
    const { default: configure } = await import('../../design-client/vite.config.ts')
    const config = await configure({ command: 'build', mode: 'production' })
    const output = await build({
      ...config,
      configFile: false,
      root: client,
      base: './',
      logLevel: 'silent',
      build: { ...config.build, sourcemap: false, outDir: temp, emptyOutDir: true },
    })
    const html = await readFile(path.join(temp, 'index.html'), 'utf8')
    const assets = path.join(temp, 'assets')
    const assetNames = await readdir(assets)
    const script = /<script[^>]+src="\.\/assets\/([^"]+\.js)"/.exec(html)?.[1]
    assert.ok(script, 'index.html must reference a relative module entry for the design-app:// protocol')
    if (process.platform === 'win32') {
      // A missing preload tag alone doesn't keep a static import off the Home path.
      const chunks = new Map([output].flat().flatMap(result => result.output)
        .filter(item => item.type === 'chunk').map(chunk => [chunk.fileName, chunk]))
      const home = new Set([`assets/${script}`])
      for (const file of home) {
        const chunk = chunks.get(file)
        assert.ok(chunk, `missing startup chunk ${file}`)
        for (const dep of chunk.imports) if (chunks.has(dep)) home.add(dep)
      }
      for (const component of ['CanvasFreehandToolbar.tsx', 'ColorPickerPopover.tsx']) {
        const owners = [...chunks.values()].filter(chunk =>
          Object.keys(chunk.modules).some(id => id.replaceAll('\\', '/').endsWith('/' + component)))
        assert.ok(owners.length, `missing editor component ${component}`)
        assert.ok(owners.every(chunk => !home.has(chunk.fileName)), `Home eagerly imports ${component}`)
      }
    }
    const preloads = [...html.matchAll(/<link rel="modulepreload"[^>]+href="\.\/assets\/([^"]+\.js)"/g)].map(match => match[1])
    const cssLinks = [...html.matchAll(/href="\.\/assets\/([^"]+\.css)"/g)].map(match => match[1])
    assert.ok(preloads.length <= 8, `expected only the large Home chunks preloaded, got ${preloads.length}`)
    assert.ok(!preloads.includes(script), 'Home must not preload its own module entry')
    for (const forbidden of ['import-svg-core', 'export-', 'design-agent', 'sketch-import-warning-catalog', 'selection-scale', 'PrototypePlayer', 'ColorPickerPopover']) {
      assert.equal(preloads.some(name => name.startsWith(forbidden)), false, `${forbidden} must not be synchronously preloaded`)
    }
    assert.doesNotMatch(html, /design-agent-[A-Za-z0-9_-]+\.css/)
    const scriptBytes = (await stat(path.join(assets, script))).size
    assert.ok(scriptBytes < 1.5 * 1024 * 1024, `entry script grew to ${scriptBytes} bytes`)
    let linkedJs = scriptBytes
    for (const name of preloads) linkedJs += (await stat(path.join(assets, name))).size
    assert.ok(linkedJs < 4 * 1024 * 1024, `Home linked JS grew to ${linkedJs} bytes`)
    let cssBytes = 0
    for (const name of cssLinks) cssBytes += (await stat(path.join(assets, name))).size
    assert.ok(cssBytes < 600 * 1024, `Home CSS grew to ${cssBytes} bytes`)
    for (const match of html.matchAll(/(?:src|href)="\.\/assets\/([^"]+)"/g)) {
      await access(path.join(assets, match[1]))
    }
    assert.doesNotMatch(html, /(?:src|href)="\/assets\//)
    for (const name of ['Canvas', 'Layers', 'Inspector', 'SettingsDialog', 'ExportPanel', 'clipboard-export']) {
      assert.ok(assetNames.some(file => file.startsWith(`${name}-`)), `missing split ${name} chunk`)
    }
    const prototypeChunks = assetNames.filter(name => /^PrototypePlayer-[A-Za-z0-9_-]+\.js$/.test(name))
    assert.equal(prototypeChunks.length, 1, `expected one PrototypePlayer implementation chunk, got ${prototypeChunks.join(', ')}`)
    assert.ok((await stat(path.join(assets, prototypeChunks[0]))).size < 120 * 1024)
    const variablesChunks = assetNames.filter(name => /^VariablesPanel-[A-Za-z0-9_-]+\.js$/.test(name))
    assert.equal(variablesChunks.length, 1, `expected one VariablesPanel implementation chunk, got ${variablesChunks.join(', ')}`)
    assert.ok(assetNames.filter(name => /^panel-(?:entry|retry)-(?:prototype|variables)-[A-Za-z0-9_-]+\.js$/.test(name)).length === 4)
  } finally {
    if (previousSourcemap === undefined) delete process.env.VITE_SOURCEMAP
    else process.env.VITE_SOURCEMAP = previousSourcemap
    await rm(temp, { recursive: true, force: true })
  }
})
