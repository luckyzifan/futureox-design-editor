import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

it('creates auto-sized Figma text that grows after characters are assigned', async () => {
  const manifest = parsePluginManifest({
    id: 'regression.create-text-hug-4908',
    name: 'Create text hug',
    main: 'code.js',
    api: '1.0.0',
    editorType: ['figma'],
  })
  const editor = new Editor(blank('Create text hugging'))
  const replies: unknown[] = []
  const main = `
    const text = figma.createText()
    const initial = { width: text.width, height: text.height, auto: text.textAutoResize }
    text.characters = 'A'
    const short = { width: text.width, height: text.height, auto: text.textAutoResize }
    text.characters = 'Hello Arc'
    const long = { width: text.width, height: text.height, auto: text.textAutoResize }
    figma.ui.postMessage({ initial, short, long })
  `
  try {
    const run = await openPlugin(editor, { manifest, main, ui: null }, { onPostMessage: value => replies.push(value) })
    run.close()
    const report = replies[0] as {
      initial: { width: number; height: number; auto: string }
      short: { width: number; height: number; auto: string }
      long: { width: number; height: number; auto: string }
    }
    expect(report.initial.auto).toBe('WIDTH_AND_HEIGHT')
    expect(report.short.auto).toBe('WIDTH_AND_HEIGHT')
    expect(report.long.auto).toBe('WIDTH_AND_HEIGHT')
    expect(report.short.width).toBeGreaterThan(0)
    expect(report.short.height).toBeGreaterThan(0)
    expect(report.long.width).toBeGreaterThan(report.short.width)
    expect(report.long.width).not.toBe(100)
    expect(report.long.height).not.toBe(40)

    const authored = Object.values(editor.authoredDocument.nodes).find(node => node.kind === 'text')
    expect(authored).toMatchObject({
      text: 'Hello Arc',
      sizing: { width: 'hug', height: 'hug' },
    })
  } finally {
    editor.dispose()
  }
})
