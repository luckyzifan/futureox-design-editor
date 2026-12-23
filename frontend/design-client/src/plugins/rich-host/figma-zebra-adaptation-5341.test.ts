import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint } from '../../model'
import { openPlugin } from './index'
import { parsePluginManifest, pluginBundleFromSources } from './manifest'
// @ts-expect-error desktop ESM helper imported directly for offline adaptation contract test
import { adaptFigmaCatalogPackage } from '../../../../design-desktop/src/figma-catalog-adaptations.mjs'

describe('#5341 Zebra Figma catalog adaptation', () => {
  it('opens Zebra UI in QuickJS, computes APCA Lc + WCAG 2.1 contrast, resizes on toggleExpand, and picks solid layer fills', async () => {
    const rawManifest = {
      name: 'zebra',
      id: '806578669827234193',
      api: '1.0.0',
      main: 'dist/code.js',
      ui: 'dist/index.html',
      editorType: ['figma'],
    }
    const files = new Map<string, Buffer | string>([
      ['manifest.json', JSON.stringify(rawManifest)],
      ['plugin-src/code.js', "import chroma from 'chroma-js'\nimport { getApcaContrast } from './getApcaContrast'\n"],
      ['ui-src/index.html', '<!doctype html><html><body><div id="root"></div><script type="module" src="./main.jsx"></script></body></html>'],
    ])
    const adapted = adaptFigmaCatalogPackage({ ...rawManifest, sketch: false, native: false }, files)
    expect(adapted).toBe(true)

    const mainCode = Buffer.from(files.get('dist/code.js')!).toString('utf8')
    const uiHtml = Buffer.from(files.get('dist/index.html')!).toString('utf8')
    expect(uiHtml).not.toMatch(/https?:\/\//i)

    const doc = blank('Zebra APCA')
    const filled = node('rectangle', 10, 10, 100, 60)
    filled.name = 'Accent'
    filled.fills = [paint('#ff3366')]
    const empty = node('rectangle', 140, 10, 80, 60)
    empty.name = 'No Fill'
    empty.fills = []
    doc.nodes[filled.id] = filled
    doc.nodes[empty.id] = empty
    doc.pages[0].children.push(filled.id, empty.id)
    const editor = new Editor(doc)

    const uis: Array<{ html: string; width: number; height: number; visible: boolean; title: string }> = []
    const posts: unknown[] = []
    const notifies: string[] = []
    const manifest = parsePluginManifest(rawManifest)
    const bundle = pluginBundleFromSources(manifest, new Map([['dist/code.js', mainCode], ['dist/index.html', uiHtml]]))

    const run = await openPlugin(editor, bundle, {
      onUi: ui => { uis.push({ html: ui.html, width: ui.width, height: ui.height, visible: ui.visible, title: ui.title }) },
      onPostMessage: msg => { posts.push(msg) },
      onNotify: msg => { notifies.push(msg) },
    })

    try {
      expect(uis).toHaveLength(1)
      expect(uis[0].visible).toBe(true)
      expect(uis[0].width).toBe(480)
      expect(uis[0].height).toBe(195)
      expect(uis[0].html).toContain('zebra')

      // Maximum contrast (#000000 on #ffffff) computes high APCA Lc + 21:1 WCAG without table-bound crashes.
      await run.deliver({ type: 'getApcaContrast', foregroundColor: '#000000', backgroundColor: '#ffffff' })
      const maxMsg = posts.at(-1) as { type: string; contrast: { score: number; wcag: number; sentiment: string; fontSizes: number[] } }
      expect(maxMsg.type).toBe('apcaContrastCalculated')
      expect(maxMsg.contrast.score).toBeGreaterThanOrEqual(105)
      expect(maxMsg.contrast.wcag).toBe(21)
      expect(maxMsg.contrast.sentiment).toContain('12px')
      expect(maxMsg.contrast.fontSizes).toHaveLength(9)

      // Mid contrast (#777777 on #ffffff) matches expected APCA + WCAG ~4.5:1.
      await run.deliver({ type: 'getApcaContrast', foregroundColor: '#777777', backgroundColor: '#ffffff' })
      const midMsg = posts.at(-1) as { type: string; contrast: { score: number; wcag: number; sentiment: string } }
      expect(midMsg.contrast.score).toBeGreaterThanOrEqual(68)
      expect(midMsg.contrast.score).toBeLessThanOrEqual(74)
      expect(midMsg.contrast.wcag).toBeGreaterThanOrEqual(4.4)
      expect(midMsg.contrast.wcag).toBeLessThanOrEqual(4.6)

      // Invalid hex returns 0 contrast cleanly.
      await run.deliver({ type: 'getApcaContrast', foregroundColor: 'not-a-color', backgroundColor: '#ffffff' })
      const invalidMsg = posts.at(-1) as { type: string; contrast: { score: number; wcag: number; sentiment: string } }
      expect(invalidMsg.contrast.score).toBe(0)
      expect(invalidMsg.contrast.wcag).toBe(0)
      expect(invalidMsg.contrast.sentiment).toBe('Extremely Low')

      // Expand & collapse resize calls.
      await run.deliver({ type: 'toggleExpand', expanded: true })
      expect(uis.at(-1)?.height).toBe(624)
      await run.deliver({ type: 'toggleExpand', expanded: false })
      expect(uis.at(-1)?.height).toBe(195)

      // Selection fill picker emits exact solid hex and notifies on empty fills.
      editor.select([filled.id])
      await run.deliver({ type: 'selectionModeChange', selectionMode: 'foreground' })
      const pickMsg = posts.at(-1) as { type: string; selectionColor: string }
      expect(pickMsg).toEqual({ type: 'selectionChange', selectionColor: '#ff3366' })

      editor.select([empty.id])
      await run.emit('selectionchange')
      expect(notifies).toContain('Please select a layer that has a solid fill')
    } finally {
      run.close()
      editor.dispose()
    }
  })
})
