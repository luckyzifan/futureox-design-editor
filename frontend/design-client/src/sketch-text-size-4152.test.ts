import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { parseDocumentJson } from './document-compact-json'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { blank, defaultTextStyle, node, type DesignDocument } from './model'

test.each([
  ['中文abcd', 'Noto Sans SC', 'NotoSansSC.ttf'],
  ['ABCDef', 'Roboto', 'roboto/Roboto-Variable.ttf'],
])('#4152 a leading run in %s does not change the inherited size after two Sketch reopens', (content, family, file) => {
  const font = (name: string) => readFileSync(new URL('../public/fonts/' + name, import.meta.url)).toString('base64')
  let doc = blank()
  doc.schemaVersion = 38
  doc.fonts = {
    body: { family: 'Inter', data: font('inter/Inter-Regular.ttf') },
    heading: { family, data: font(file) },
  }
  const text = node('text', 0, 0, 300, 72)
  text.text = content
  text.fontSize = 24
  text.textStyle = { ...defaultTextStyle(), fontId: 'body' }
  text.textRuns = [{ start: 0, end: 2, fontId: 'heading', fontSize: 29 }]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  for (let round = 0; round < 2; round++) {
    const archive = export_sketch_json(JSON.stringify(doc))
    if (round === 0) {
      const files = unzipSync(archive)
      const key = Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
      const page = JSON.parse(strFromU8(files[key]))
      const model = page.layers[0].userInfo['com.futureox.design-kernel'].textModel
      expect(model.fontSize).toBe(24)
      delete model.fontSize
      files[key] = strToU8(JSON.stringify(page))
      const legacy = parseDocumentJson<{ document: DesignDocument }>(import_sketch_json(zipSync(files, { level: 0 })))
      const original = Object.values(legacy.document.nodes).find(n => n.kind === 'text' && n.text === content)!
      expect(original.fontSize).toBe(24)
      expect(original.textRuns?.[0]?.fontSize).toBe(29)
    }
    doc = parseDocumentJson<{ document: DesignDocument }>(import_sketch_json(archive)).document
    const layer = Object.values(doc.nodes).find(n => n.kind === 'text' && n.text === content)!
    expect(layer.fontSize).toBe(24)
    expect(layer.textRuns?.map(r => [r.start, r.end, r.fontSize])).toEqual([[0, 2, 29]])
  }
}, 60000)
