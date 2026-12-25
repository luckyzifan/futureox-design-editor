import { describe, expect, it } from 'vitest'
import { zipSync, strToU8, strFromU8 } from 'fflate'
import { pluginBundleFromZip, pluginBundleFromFiles } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const GLYPH_HTML = '<!doctype html><html><head>' +
  '<link href="https://fonts.googleapis.com/css2?family=Montserrat" rel="stylesheet" />' +
  '<script type="module" src="https://code.iconify.design/iconify-icon/2.1.0/iconify-icon.min.js"></script>' +
  '<script>const bi="https://api.iconify.design"; window.postMessage("getCachedIconList"); const label="Hold on...";</script>' +
  '</head><body><div id="app"></div></body></html>'

describe('#6078 Glyph Palette offline bundle reconciliation', () => {
  it('adapts the installed UI resource in buildSketchPluginBundle without network permissions', () => {
    const resources = new Map([['ui/dist/index.html', new TextEncoder().encode(GLYPH_HTML)]])
    const bundle = buildSketchPluginBundle(
      {
        name: 'Glyph Palette',
        identifier: 'studio.workingon.glyph-palette',
        version: '1.5.9',
        commands: [{ name: 'Open Plugin', identifier: 'openPlugin', script: 'main.js', handler: 'onOpen' }],
      },
      new Map([['main.js', 'function onOpen() {}']]),
      resources,
    )
    const adapted = new TextDecoder().decode(bundle.sketchResources?.get('ui/dist/index.html'))
    expect(adapted).toContain('data-futureox-glyph-offline="1"')
    expect(adapted).not.toContain('fonts.googleapis.com')
    expect(adapted).not.toMatch(/<script[^>]*src="https:\/\/code\.iconify\.design/)
    expect(bundle.manifest.networkDomains).toEqual([])
    expect(bundle.manifest.networkIgnored).toBe(false)
    expect(bundle.sketchResources?.has('ui/dist/index.html')).toBe(true)
  })

  it('leaves unrelated Sketch resources untouched', () => {
    const resources = new Map([['ui/dist/index.html', new TextEncoder().encode('<!doctype html><html><body>Other plugin</body></html>')]])
    const bundle = buildSketchPluginBundle(
      {
        name: 'Other Sketch Plugin',
        identifier: 'com.example.other',
        commands: [{ name: 'Open', identifier: 'open', script: 'main.js', handler: 'onOpen' }],
      },
      new Map([['main.js', 'function onOpen() {}']]),
      resources,
    )
    expect(new TextDecoder().decode(bundle.sketchResources?.get('ui/dist/index.html'))).toBe('<!doctype html><html><body>Other plugin</body></html>')
  })
})

describe('Glyph Palette local loader keeps the transformed resource', () => {
  for (const route of ['zip', 'folder']) {
    it('preserves host-adapted bytes and unrelated resources through ' + route, async () => {
      const prefix = 'glyph-palette.sketchplugin/Contents/'
      const manifest = {name:'Glyph Palette', identifier:'studio.workingon.glyph-palette', version:'1.5.9',
        commands:[{name:'Open Plugin',identifier:'openPlugin',script:'main.js',handler:'onOpen'}]}
      const entries = {
        [prefix+'Sketch/manifest.json']: strToU8(JSON.stringify(manifest)),
        [prefix+'Sketch/main.js']: strToU8('function onOpen() {}'),
        [prefix+'Resources/ui/dist/index.html']: strToU8(GLYPH_HTML),
        [prefix+'Resources/keep.txt']: strToU8('unchanged')
      }
      const files = Object.entries(entries).map(([name,bytes]) => ({name,webkitRelativePath:name,size:bytes.length,
        text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.slice().buffer}))
      const bundle = await (route==='zip' ? pluginBundleFromZip(zipSync(entries)) : pluginBundleFromFiles(files))
      const html = new TextDecoder().decode(bundle.sketchResources?.get('ui/dist/index.html'))
      expect(html.includes('data-futureox-glyph-offline="1"')).toBe(true)
      expect(/<script[^>]*src="https:\/\/code\.iconify\.design/.test(html)).toBe(false)
      expect(new TextDecoder().decode(bundle.sketchResources?.get('keep.txt'))).toBe('unchanged')
      expect(bundle.manifest.networkDomains).toEqual([])
      expect(bundle.storageScope?.startsWith(route+':')).toBe(true)
    })
  }
})
