import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import {
  PLUGIN_LIMITS, openPlugin, pluginBundleFromFiles, pluginBundleFromZip, pluginUiSrcdoc,
  type PluginFile,
} from './index'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function makeEditor() {
  const editor = new Editor(blank('Plugin UI assets #5136'))
  editors.push(editor)
  return editor
}

function makeFolderFiles(entries: Record<string, Uint8Array>): PluginFile[] {
  return Object.entries(entries).map(([name, bytes]) => ({
    name: name.split('/').at(-1) || name,
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
  }))
}

function load(mode: 'zip' | 'folder', entries: Record<string, Uint8Array>) {
  return mode === 'zip' ? pluginBundleFromZip(zipSync(entries)) : pluginBundleFromFiles(makeFolderFiles(entries))
}

function manifest(extra: Record<string, unknown> = {}) {
  return {
    name: 'Codegen Offline Formatter',
    id: 'local.codegen.formatter.5136',
    api: '1.0.0',
    main: 'dist/code.js',
    ui: 'dist/index.html',
    editorType: ['dev'],
    capabilities: ['codegen'],
    codegenLanguages: [{ label: 'HTML', value: 'html' }],
    networkAccess: { allowedDomains: ['none'] },
    ...extra,
  }
}

function formatterEntries(scriptBytes: number) {
  const script = `const formatter = "offline-formatter-marker";\n${'/*pad*/'.repeat(Math.ceil(scriptBytes / 7))}`
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font:12px sans-serif}</style></head><body><script type="module">${script}</script></body></html>`
  return {
    'manifest.json': strToU8(JSON.stringify(manifest())),
    'dist/code.js': strToU8(`
      figma.showUI(__html__, { visible: false, width: 320, height: 240 });
      figma.ui.postMessage({ type: 'FORMAT', id: 1, language: 'HTML', code: '<p>hi</p>' });
    `),
    'dist/index.html': strToU8(html),
  }
}

describe('#5136 bounded local UI script/style assets', () => {
  it.each(['zip', 'folder'] as const)('admits an unchanged ~1.05 MB self-contained formatter HTML and preserves UI messages/offline CSP (%s)', async mode => {
    const entries = formatterEntries(1_050_000)
    expect(new TextDecoder().decode(entries['dist/index.html']).length).toBeGreaterThan(PLUGIN_LIMITS.uiBytes)
    const bundle = await load(mode, entries)
    expect(bundle.ui).toContain('offline-formatter-marker')
    const editor = makeEditor()
    const posted: unknown[] = []
    const run = await openPlugin(editor, bundle, {
      mode: 'codegen',
      onPostMessage: message => posted.push(message),
    })
    try {
      expect(run.ui?.html).toBe(bundle.ui)
      expect(run.ui?.html?.length).toBeGreaterThan(PLUGIN_LIMITS.uiBytes)
      expect(posted).toEqual([{ type: 'FORMAT', id: 1, language: 'HTML', code: '<p>hi</p>' }])
      expect(bundle.manifest.networkDomains).toEqual([])
      const srcdoc = pluginUiSrcdoc(run.ui!.html!)
      expect(srcdoc).toContain('offline-formatter-marker')
      expect(srcdoc).toContain("connect-src 'none'")
    } finally {
      run.close()
    }
  })

  it.each(['zip', 'folder'] as const)('inlines safe relative local script/style assets and rejects traversal or missing assets (%s)', async mode => {
    const app = `window.__formatter = true;\n${'/*asset*/'.repeat(120_000)}`
    const css = `body{color:#123456}\n${'/*style*/'.repeat(10_000)}`
    const entries = {
      'manifest.json': strToU8(JSON.stringify(manifest())),
      'dist/code.js': strToU8('figma.showUI(__html__, { width: 320, height: 240 }); figma.closePlugin()'),
      'dist/index.html': strToU8('<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><script type="module" src="./app.js"></script></body></html>'),
      'dist/app.js': strToU8(app),
      'dist/style.css': strToU8(css),
    }
    const bundle = await load(mode, entries)
    expect(bundle.ui).toContain(app)
    expect(bundle.ui).toContain(css)
    expect(bundle.ui).not.toContain('src="./app.js"')

    const traversal = {
      ...entries,
      'dist/index.html': strToU8('<!doctype html><script src="../outside.js"></script>'),
      'outside.js': strToU8('globalThis.__outside = true'),
    }
    await expect(async () => load(mode, traversal)).rejects.toMatchObject({
      code: 'invalid_plugin',
      message: expect.stringMatching(/climb|inside the plugin package/),
    })

    const missing = {
      ...entries,
      'dist/index.html': strToU8('<!doctype html><script src="./missing.js"></script>'),
    }
    await expect(async () => load(mode, missing)).rejects.toMatchObject({
      code: 'missing_source',
      message: expect.stringMatching(/Missing plugin UI asset/),
    })

    const remote = {
      ...entries,
      'dist/index.html': strToU8('<!doctype html><script src="https://cdn.invalid/app.js"></script><p>offline</p>'),
    }
    const remoteBundle = await load(mode, remote)
    expect(remoteBundle.ui).toContain('https://cdn.invalid/app.js')
    expect(remoteBundle.ui).not.toContain('window.__formatter = true')
  })

  it.each(['zip', 'folder'] as const)('keeps the 512 KiB markup limit and rejects oversized local UI asset controls (%s)', async mode => {
    const markupOnly = {
      'manifest.json': strToU8(JSON.stringify(manifest())),
      'dist/code.js': strToU8('figma.closePlugin()'),
      'dist/index.html': strToU8('x'.repeat(PLUGIN_LIMITS.uiBytes + 1)),
    }
    await expect(async () => load(mode, markupOnly)).rejects.toMatchObject({
      code: 'plugin_too_large',
      message: expect.stringMatching(new RegExp(`${PLUGIN_LIMITS.uiBytes + 1} bytes.*${PLUGIN_LIMITS.uiBytes} bytes`)),
    })

    const oversizedScript = {
      ...markupOnly,
      'dist/index.html': strToU8(`<script>${'x'.repeat(PLUGIN_LIMITS.uiAssetBytes + 1)}</script>`),
    }
    await expect(async () => load(mode, oversizedScript)).rejects.toMatchObject({
      code: 'plugin_too_large',
      message: expect.stringMatching(/local UI assets are too large/),
    })

    const manyScripts = Array.from({ length: PLUGIN_LIMITS.uiAssets + 1 }, () => `<script>${'y'.repeat(40_000)}</script>`).join('')
    const tooMany = {
      ...markupOnly,
      'dist/index.html': strToU8(`<!doctype html>${manyScripts}`),
    }
    await expect(async () => load(mode, tooMany)).rejects.toMatchObject({
      code: 'plugin_too_large',
      message: expect.stringMatching(/too many local UI assets/),
    })

    const smallLegacy = {
      ...markupOnly,
      'dist/index.html': strToU8(Array.from({ length: 20 }, () => '<script>x</script>').join('')),
    }
    const legacyBundle = await load(mode, smallLegacy)
    expect(legacyBundle.ui).toContain('<script>x</script>')
  })
})
