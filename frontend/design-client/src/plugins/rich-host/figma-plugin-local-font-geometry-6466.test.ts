import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, validateDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const font = readFileSync(new URL('../../../public/fonts/inter/Inter-Medium.ttf', import.meta.url)).toString('base64')
const face = { id: 'fixture-inter-medium', family: 'Inter', style: 'Medium', index: 0, weight: 500, italic: false }
const systemFonts = { list: async () => [face], read: async () => ({ face, data: font }) }
function bundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({ id: 'local.font.geometry.6466', name: 'Pending font geometry', main: 'code.js', ui: 'ui.html', api: '1.0.0', editorType: ['figma'] }),
    main, ui: '<p>Font geometry</p>',
  }
}
for (const fromUI of [false, true]) for (const range of [false, true]) {
  test('pending local font geometry is synchronous and cold-reopen exact ' + fromUI + ' range=' + range, async () => {
    const editor = new Editor(blank('Pending font geometry')), before = encodeDocumentBinary(editor.authoredDocument)
    const messages: unknown[] = []
    const script = `
      async function work() {
        await figma.loadFontAsync({family:'Inter',style:'Medium'})
        const parent=figma.createFrame(), text=figma.createText()
        text.characters='Four Blue'
        text.fontSize=24
        ${range ? "text.setRangeFontName(0,4,{family:'Inter',style:'Medium'})" : "text.fontName={family:'Inter',style:'Medium'}"}
        parent.appendChild(text)
        const width=text.width,height=text.height
        const cover=figma.createFrame()
        cover.resize(width,height)
        parent.appendChild(cover)
        figma.ui.postMessage({id:text.id,cover:cover.id,width,height})
        figma.closePlugin()
      }
      ${fromUI ? "figma.showUI(__html__,{visible:false});figma.ui.onmessage=work" : "work()"}
    `
    try {
      const run = await openPlugin(editor, bundle(script), { systemFonts, onPostMessage: message => messages.push(message) })
      if (fromUI) await run.deliver({})
      run.close()
      const report = messages[0] as {id:string;cover:string;width:number;height:number}
      const after = editor.authoredDocument, text = after.nodes[report.id], cover = after.nodes[report.cover]
      expect(text.text).toBe('Four Blue')
      expect(Object.keys(after.fonts ?? {})).toHaveLength(1)
      expect(report.width).toBeGreaterThan(1)
      expect(report.width).toBeCloseTo(text.width, 6); expect(report.height).toBeCloseTo(text.height, 6)
      expect(cover.width).toBeCloseTo(text.width, 6); expect(cover.height).toBeCloseTo(text.height, 6)
      const fd = encodeDocumentBinary(after), cold = validateDocument(decodeDocumentBinary(fd))
      expect(encodeDocumentBinary(cold)).toEqual(fd)
      editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before); expect(editor.canUndo).toBe(false)
      editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd)
    } finally { editor.dispose() }
  })
}
test('preload and pure geometry read do not author a font or create history', async () => {
  const editor = new Editor(blank('Preload only')), before = encodeDocumentBinary(editor.authoredDocument)
  try {
    const run = await openPlugin(editor, bundle(`async function work() { await figma.loadFontAsync({family:'Inter',style:'Medium'}); figma.currentPage.children.length; figma.closePlugin() } work()`), { systemFonts })
    run.close()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
test('geometry read with staged face followed by failure leaves authored font state and history unchanged', async () => {
  const editor = new Editor(blank('Rollback geometry')), before = encodeDocumentBinary(editor.authoredDocument)
  try {
    await expect(openPlugin(editor, bundle(`async function work() { await figma.loadFontAsync({family:'Inter',style:'Medium'}); const t=figma.createText();t.fontName={family:'Inter',style:'Medium'};t.characters='Four';t.width;throw Error('after geometry') } work()`), { systemFonts })).rejects.toThrow('after geometry')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
