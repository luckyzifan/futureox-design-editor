import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { emptySystem } from '../../design-system'
import { Editor } from '../../engine'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, pluginBundleFromZip } from './index'

function fixture() {
  const doc = blank('Navigator style names')
  doc.schemaVersion = 6
  const system = (doc.designSystem = emptySystem())
  system.styles['flat'] = { name: '矩形', kind: 'paint', value: [paint('#ff6600')] }
  system.styles['grouped'] = { name: 'Brand/Primary', kind: 'paint', value: [paint('#0d99ff')] }
  const rect = node('rectangle', 0, 0, 100, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = new Editor(doc)
  editor.select([rect.id])
  return { editor, rect }
}

it('returns flat and grouped local paint style names without a synthesized undefined group', async () => {
  const { editor, rect } = fixture()
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const posted: unknown[] = []
    const bundle = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ name: 'Navigator probe', id: 'local.navigator.probe', api: '1.0.0', main: 'code.js', editorType: ['figma'] })),
      'code.js': strToU8(`(() => {
        function separateString(str) {
          const parts = str.split('/')
          return [parts[0], parts.length > 1 ? parts[1] : '']
        }
        const styles = figma.getLocalPaintStyles()
        const items = styles.map(style => {
          let styleParent = ''
          let styleName = style.name
          if (style.name.includes('/')) [styleParent, styleName] = separateString(style.name)
          return {
            raw: style.name,
            name: styleName,
            parent: styleParent,
            description: style.description,
            label: (styleName + ' ' + styleParent).trim(),
            color: style.paints[0].color,
          }
        })
        figma.currentPage.selection[0].fillStyleId = styles.find(style => style.name === 'Brand/Primary').id
        figma.ui.postMessage(items)
        figma.closePlugin('done')
      })()`),
    }))
    const run = await openPlugin(editor, bundle, { onPostMessage: message => posted.push(message) })
    expect(run.closeMessage).toBe('done')
    run.close()
    expect(posted[0]).toEqual([
      { raw: '矩形', name: '矩形', parent: '', description: '', label: '矩形', color: { r: 1, g: 0.4, b: 0 } },
      { raw: 'Brand/Primary', name: 'Primary', parent: 'Brand', description: '', label: 'Primary Brand', color: { r: 13 / 255, g: 153 / 255, b: 1 } },
    ])
    for (const item of posted[0] as Array<{ label: string }>) expect(item.label).not.toContain('undefined')
    expect(editor.authoredDocument.nodes[rect.id].styleRefs?.fills).toBe('grouped')
    const saved = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument)
    expect(saved.designSystem?.styles.flat.name).toBe('矩形')
    expect(saved.designSystem?.styles.grouped.name).toBe('Brand/Primary')
    expect(before).not.toEqual(encodeDocumentBinary(editor.authoredDocument))
  } finally {
    editor.dispose()
  }
})

it('normalizes a missing style name in the plugin snapshot instead of returning undefined', async () => {
  const doc = blank('Missing style name')
  doc.schemaVersion = 6
  const system = (doc.designSystem = emptySystem())
  system.styles['blank'] = { name: '', kind: 'paint', value: [paint('#123456')] }
  const editor = new Editor(doc)
  try {
    const posted: unknown[] = []
    const bundle = await pluginBundleFromZip(zipSync({
      'manifest.json': strToU8(JSON.stringify({ name: 'Blank name probe', id: 'local.blank.style', api: '1.0.0', main: 'code.js', editorType: ['figma'] })),
      'code.js': strToU8('figma.ui.postMessage(figma.getLocalPaintStyles().map(s => ({name: s.name, description: s.description}))); figma.closePlugin()'),
    }))
    const run = await openPlugin(editor, bundle, { onPostMessage: message => posted.push(message) })
    run.close()
    expect(posted).toEqual([[{ name: 'Style', description: '' }]])
  } finally {
    editor.dispose()
  }
})
