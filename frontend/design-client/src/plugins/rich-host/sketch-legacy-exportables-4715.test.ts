import { randomUUID } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromZip } from './index'

const prefix = 'LegacyExportSelection.sketchplugin/Contents/Sketch/'
async function bundle() {
  return pluginBundleFromZip(zipSync({
    [prefix + 'manifest.json']: strToU8(JSON.stringify({
      name: 'Legacy export selection', identifier: 'qa.sketch.legacy-export-selection', version: '1',
      commands: [{ name: 'Select', identifier: 'select', handler: 'onRun', script: 'main.js' }],
    })),
    [prefix + 'main.js']: strToU8(`
      function onRun(context) {
        const page = context.document.currentPage();
        page.deselectAllLayers();
        const entries = page.exportableLayers().objectEnumerator();
        let layer;
        while ((layer = entries.nextObject())) layer.select_byExpandingSelection(true, true);
        context.document.showMessage(String(page.selectedLayers().layers().count()));
      }`),
  }))
}

it.each([false, true])('selects current-page presets and slices with or without explicit settings (empty=%s)', async empty => {
  const doc = blank('Export selection')
  doc.schemaVersion = 10
  const group = node('group', 0, 0, 240, 320)
  const plain = node('rectangle', 1, 1, 5, 5)
  const slice = node('slice', 8, 8, 20, 20)
  const other = node('rectangle', 12, 14, 24, 24)
  const layers = Array.from({ length: 128 }, (_, i) => node('rectangle', i % 16 * 12, Math.floor(i / 16) * 12, 10, 10))
  const expected = empty ? [] : layers.filter((_, i) => i % 16 === 0)
  for (const [i, n] of [...expected, other].entries()) {
    n.exportSettings = [{ id: randomUUID(), format: i % 2 ? 'eps' : 'png', scale: 1, suffix: '' }]
  }
  group.children = layers.map(x => x.id)
  for (const n of [group, plain, other, ...layers, ...(empty ? [] : [slice])]) doc.nodes[n.id] = n
  doc.pages[0].children = empty ? [group.id, plain.id] : [group.id, plain.id, slice.id]
  doc.pages.push({ id: randomUUID(), name: 'Other page', children: [other.id], background: '#ffffff' })
  const ed = new Editor(doc)
  let reopened: Editor | undefined
  try {
    const original = encodeDocumentBinary(ed.authoredDocument)
    reopened = new Editor(decodeDocumentBinary(original) as DesignDocument)
    const run = await bundle()
    for (const e of [ed, reopened]) {
      e.select([plain.id])
      const handle = await openPlugin(e, run, { command: 'select' })
      const ids = [...expected.map(n => n.id), ...(empty ? [] : [slice.id])]
      expect(handle.notifications).toEqual([String(ids.length)])
      handle.close()
      expect(e.state.selection).toEqual(ids)
      expect(encodeDocumentBinary(e.authoredDocument)).toEqual(original)
    }
  } finally { reopened?.dispose(); ed.dispose() }
})

it('rejects a bounded page search without changing the existing selection', async () => {
  const doc = blank('Bounded export selection')
  doc.schemaVersion = 10
  const group = node('group', 0, 0, 50, 50)
  const slice = node('slice', 8, 8, 15, 15)
  group.children = [slice.id]
  doc.nodes[group.id] = group
  doc.nodes[slice.id] = slice
  doc.pages[0].children = [group.id]
  const e = new Editor(doc)
  try {
    const original = encodeDocumentBinary(e.authoredDocument)
    e.select([group.id])
    await expect(openPlugin(e, await bundle(), { command: 'select', limits: { findNodes: 1 } }))
      .rejects.toMatchObject({ code: 'plugin_limit' })
    expect(e.state.selection).toEqual([group.id])
    expect(encodeDocumentBinary(e.authoredDocument)).toEqual(original)
  } finally { e.dispose() }
})
