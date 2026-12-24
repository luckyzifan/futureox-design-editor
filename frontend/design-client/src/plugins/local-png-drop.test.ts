import { expect, it, vi } from 'vitest'
import { Editor } from '../engine'
import { blank } from '../model'
import { bytesToBase64 } from '../shared/encoding'
import { installDom } from '../test-dom'
import { openPlugin, parsePluginManifest } from './rich-host'
import { PLUGIN_LIMITS } from './rich-host/limits'
import { bindLocalPngDrop, offerLocalPngDrop } from './local-png-drop'

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 48, 138, 154, 246, 31, 0, 4, 6, 2, 34, 190, 188, 9, 73, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
function testFile(overrides: Partial<File> = {}) {
  let reads = 0
  const file = { name: 'picture.png', type: 'image/png', size: png.length,
    arrayBuffer: async () => { reads++; return png.slice().buffer }, ...overrides } as File
  return { file, reads: () => reads }
}
const manifest = parsePluginManifest({ name:'Local PNG',id:'test.local-png',main:'main.js',api:'1.0.0',editorType:['figma'] })

it.each(['false', 'true', 'undefined'])('passes only gesture bytes, preserving the default drop rule for %s', async returned => {
  const editor = new Editor(blank('PNG drop'))
  const plugin = await openPlugin(editor, { manifest, ui: null, main: `
    function handle(event) {
      if(event.x!==5 || event.absoluteY!==-12 || event.node.id!==figma.currentPage.id || event.items.length)
        throw new Error('wrong event')
      const [file] = event.files
      if (file.name!=='picture.png' || file.type!=='image/png' || 'path' in file) throw new Error('wrong file')
      file.getBytesAsync().then(bytes=>figma.notify([...bytes].join(',')))
      figma.off('drop',handle)
      return ${returned}
    }
    figma.on('drop',handle)
  ` })
  const errors: unknown[] = []
  const stop = bindLocalPngDrop(editor, plugin, error => errors.push(error))
  const { file, reads } = testFile()
  try {
    expect(await offerLocalPngDrop(editor, [file], { x:5,y:-12 }, () => true)).toBe(returned === 'false')
    expect(plugin.notifications).toEqual([Array.from(png).join(',')])
    expect(errors).toEqual([])
    expect(offerLocalPngDrop(editor, [file], { x:5,y:-12 }, () => true)).toBeUndefined()
    expect(reads()).toBe(1)
  } finally { stop(); plugin.close(); editor.dispose() }
})

it('preserves the normal import path for out-of-scope and stale drops', async () => {
  const editor = new Editor(blank('PNG limit'))
  const plugin = await openPlugin(editor, { manifest, ui: null, main: `figma.on('drop',()=>{ figma.createEllipse(); return false })` })
  const before = editor.authoredDocument
  const stop = bindLocalPngDrop(editor, plugin, error => { throw error })
  const point = { x:0,y:0 }
  try {
    for (const overrides of [{size: PLUGIN_LIMITS.imageBytes+1}, {type:'image/jpeg'}, {size:0}]) {
      const { file, reads } = testFile(overrides)
      expect(offerLocalPngDrop(editor, [file], point, () => true)).toBeUndefined()
      expect(reads()).toBe(0)
    }
    const { file } = testFile()
    expect(offerLocalPngDrop(editor, [file,file], point, () => true)).toBeUndefined()
    const turn = offerLocalPngDrop(editor, [file], point, () => true)
    expect(offerLocalPngDrop(editor, [file], point, () => true)).toBeUndefined()
    stop()
    expect(await turn).toBe(false)
    expect(editor.authoredDocument).toEqual(before)
  } finally { stop(); plugin.close(); editor.dispose() }
})

it('#4189 delivers bounded pluginDrop SVG items and DropFile.getTextAsync for Icon Drag-and-Drop', async () => {
  const editor = new Editor(blank('Icon Drop'))
  const plugin = await openPlugin(editor, { manifest, ui: null, main: `
    figma.on('drop', event => {
      if (event.items.length === 1 && event.items[0].type === 'image/svg+xml') {
        const rect = figma.createRectangle()
        rect.name = 'Dropped-' + (event.dropMetadata && event.dropMetadata.icon || '') + ':' + event.items[0].data.length
        rect.x = event.x
        rect.y = event.y
        return false
      }
      if (event.files.length === 1) {
        event.files[0].getTextAsync().then(text => figma.notify('text:' + text.length))
        return false
      }
    })
  ` })
  try {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#0066ff"/></svg>'
    expect(await plugin.dispatchItemDrop([{ type: 'image/svg+xml', data: svg }], 24, 36, { icon: 'star' })).toBe(true)
    const dropped = Object.values(editor.state.doc.nodes).find(n => n.name === 'Dropped-star:' + svg.length)
    expect(dropped).toBeTruthy()
    expect(dropped?.transform[4]).toBe(24)
    expect(dropped?.transform[5]).toBe(36)
    // Unsupported MIME types and >8 items fail closed without mutating the document.
    expect(await plugin.dispatchItemDrop([{ type: 'text/html', data: '<script/>' }], 0, 0)).toBe(false)
    expect(await plugin.dispatchItemDrop(Array.from({ length: 9 }, () => ({ type: 'text/plain', data: 'a' })), 0, 0)).toBe(false)
    // Dropped PNG also exposes getTextAsync().
    expect(await plugin.dispatchPngDrop('a.png', png, 1, 2, () => true)).toBe(true)
    expect(plugin.notifications.some(m => m.startsWith('text:'))).toBe(true)
  } finally { plugin.close(); editor.dispose() }
})

it('#4932 delivers official files-only SVG drops with exact DropFile bytes and creates a node', async () => {
  const dom = installDom(['DOMParser'])
  const editor = new Editor(blank('Official Icon Drop'))
  const plugin = await openPlugin(editor, { manifest, ui: null, main: `
    figma.on('drop', event => {
      const file = event.files[0]
      if (event.items.length || event.files.length !== 1 || !file || file.name !== 'content.svg' || file.type !== 'image/svg+xml') {
        throw new Error('wrong files-only event')
      }
      Promise.all([file.getBytesAsync(), file.getTextAsync()]).then(([bytes, text]) => {
        if (bytes.length !== text.length || event.dropMetadata.parentingStrategy !== 'page') throw new Error('wrong file bytes')
        const icon = figma.createNodeFromSvg(text)
        icon.name = 'Official:' + file.name
        icon.x = event.absoluteX
        icon.y = event.absoluteY
      })
      return false
    })
  ` })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24z" fill="#3459d4"/></svg>'
  const file = { name: 'content.svg', type: 'image/svg+xml', base64: bytesToBase64(new TextEncoder().encode(svg)) }
  try {
    expect(await plugin.dispatchUiDrop({ files: [file] }, 40, 56, { parentingStrategy: 'page' })).toBe(true)
    await vi.waitFor(() => {
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'Official:content.svg')).toBe(true)
    })
    const dropped = Object.values(editor.state.doc.nodes).find(node => node.name === 'Official:content.svg')!
    expect(dropped.transform[4]).toBe(40)
    expect(dropped.transform[5]).toBe(56)

    const beforeInvalid = editor.authoredDocument
    expect(await plugin.dispatchUiDrop({ files: [{ ...file, type: 'text/html' }] }, 0, 0)).toBe(false)
    expect(await plugin.dispatchUiDrop({ files: [{ ...file, base64: '***' }] }, 0, 0)).toBe(false)
    expect(await plugin.dispatchUiDrop({ files: [{ ...file, name: 'x'.repeat(256) }] }, 0, 0)).toBe(false)
    const largeText = bytesToBase64(new Uint8Array(300 * 1024))
    expect(await plugin.dispatchUiDrop({ files: ['a.txt', 'b.txt'].map(name => ({ name, type: 'text/plain', base64: largeText })) }, 0, 0)).toBe(false)
    expect(await plugin.dispatchUiDrop({ files: Array.from({ length: 9 }, () => file) }, 0, 0)).toBe(false)
    expect(await plugin.dispatchUiDrop({ files: [] }, 0, 0)).toBe(false)
    expect(editor.authoredDocument).toEqual(beforeInvalid)
  } finally {
    plugin.close()
    editor.dispose()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})


it('#5805 reports invalid PNG dimensions before a plugin sees a local gesture', async () => {
  const editor = new Editor(blank('Invalid PNG drop'))
  const plugin = await openPlugin(editor, { manifest, ui: null, main: `
    figma.on('drop',()=>{ figma.createEllipse(); figma.notify('guest called'); return false })` })
  const before = editor.authoredDocument, errors: unknown[] = []
  const stop = bindLocalPngDrop(editor, plugin, error => errors.push(error))
  const zero = png.slice(); new DataView(zero.buffer).setUint32(16, 0)
  try {
    for (const bytes of [new Uint8Array([137,80,78,71,13,10,26,10,1,2,3]), zero]) {
      const { file } = testFile({size:bytes.length,arrayBuffer:async()=>bytes.slice().buffer})
      expect(await offerLocalPngDrop(editor,[file],{x:0,y:0},()=>true)).toBe(true)
      expect(editor.authoredDocument).toEqual(before)
      expect(plugin.notifications).not.toContain('guest called')
    }
    expect(errors).toHaveLength(2)
    for (const error of errors) expect(error).toMatchObject({code:'invalid_value',message:expect.stringContaining('Invalid PNG image')})
  } finally { stop(); plugin.close(); editor.dispose() }
})
