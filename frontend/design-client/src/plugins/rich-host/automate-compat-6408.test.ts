import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, uid } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromZip } from './index'

it('legacy Sketch page selectedLayers supports direct enumeration and older live layers() accessor', async () => {
  const d = blank('Selection compatibility')
  const group = node('group', 0, 0, 100, 100)
  const a = node('rectangle', 0, 0, 10, 10)
  const b = node('rectangle', 20, 0, 10, 10)
  const outer = node('rectangle', 200, 0, 10, 10)
  group.children = [a.id, b.id]
  d.pages[0].children = [group.id]
  d.pages.push({ ...d.pages[0], id: uid(), name: 'Other', children: [outer.id] })
  d.nodes = Object.fromEntries([group, a, b, outer].map(n => [n.id, n]))
  const e = new Editor(d)
  try {
    e.select([a.id, b.id])
    const before = encodeDocumentBinary(e.authoredDocument)
    const root = 'test.sketchplugin/Contents/Sketch/'
    const bundle = await pluginBundleFromZip(zipSync({
      [root + 'manifest.json']: strToU8(JSON.stringify({
        name: 'Legacy selection API', identifier: 'local.legacy.selection.api',
        commands: [{ identifier: 'run', name: 'Run', script: 'main.js' }],
      })),
      [root + 'main.js']: strToU8(`function onRun(context) {
        const doc = context.document, page = doc.currentPage()
        const selection = page.selectedLayers()
        const iterator = selection.objectEnumerator()
        const first = iterator.nextObject(), second = iterator.nextObject()
        if (selection.count() !== 2 || iterator.nextObject() !== null ||
            selection.layers().count() !== 2 || first.parentGroup() !== second.parentGroup())
          throw Error('selection enumeration failed')
        // Selection values remain snapshots while the legacy layers accessor stays live.
        page.deselectAllLayers()
        if (selection.count() !== 2 || selection.layers().count() !== 0)
          throw Error('legacy live accessor failed')
        first.parentGroup().select_byExtendingSelection(true, true)
        const now = page.selectedLayers()
        if (now.count() !== 1 || now.firstObject() !== first.parentGroup())
          throw Error('parent selection failed')
        const sketch = require('sketch'), other = sketch.getSelectedDocument().pages[1]
        if (!other.selectedLayers.isEmpty) throw Error('non-active selection leaked')
        if (other.layers.length !== 1) throw Error('non-active page changed')
      }`),
    }))
    const run = await openPlugin(e, bundle, { command: 'run' })
    run.close()
    expect(e.state.selection).toEqual([group.id])
    expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
    expect(e.canUndo).toBe(false)
  } finally { e.dispose() }
})
