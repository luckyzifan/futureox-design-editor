import { describe, expect, it } from 'vitest'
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
