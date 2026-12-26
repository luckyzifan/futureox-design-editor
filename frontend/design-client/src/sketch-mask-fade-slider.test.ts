import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import type { DesignDocument } from './model'

function archive(progressive = true, alphaMask = false) {
  const id = (index: number) => '55000000-0000-4000-8000-' + String(index).padStart(12, '0')
  const color = (alpha: number) => ({ _class: 'color', red: 1, green: 0, blue: 0, alpha })
  const layer = (index: number) => ({
    _class: 'rectangle', do_objectID: id(index), name: 'Shape' + index,
    frame: { _class: 'rect', x: 0, y: 0, width: 32, height: 32 },
    points: ['{0, 0}', '{1, 0}', '{1, 1}', '{0, 1}'].map(point => ({ _class: 'curvePoint', point, curveMode: 1, cornerRadius: 0 })),
    style: { _class: 'style', fills: [{ _class: 'fill', isEnabled: true, fillType: 0, color: color(1) }] },
  })
  const mask = layer(3)
  const contextSettings = {
    _class: 'graphicsContextSettings', opacity: 0.6, blendMode: 0, isProgressive: progressive,
    gradient: { _class: 'gradient', gradientType: 0, from: '{0, 0.5}', to: '{1, 0.5}', elipseLength: 0,
      stops: [0, 1].map(position => ({ _class: 'gradientStop', position, color: color(1 - position) })) },
  }
  const layers = [{ ...mask, hasClippingMask: true, clippingMaskMode: Number(alphaMask), style: { ...mask.style, contextSettings } }, layer(4)]
  const path = 'pages/' + id(2)
  const entries = {
    'meta.json': { version: 197, compatibilityVersion: 99, appVersion: '2026.4.1' },
    'user.json': {},
    'document.json': { _class: 'document', do_objectID: id(1), colorSpace: 2,
      pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: path }] },
    [path + '.json']: { _class: 'page', name: 'Page', do_objectID: id(2), layers },
  }
  return zipSync(Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, strToU8(JSON.stringify(item))])))
}

function read(bytes: Uint8Array) {
  const doc = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
  const mask = Object.values(doc.nodes).find(n => n.name === 'Shape3')
  if (!mask?.mask) throw Error('Missing imported mask')
  return { mask, doc }
}

test('native progressive outline mask retains its inactive slider without multiplying the fade', () => {
  const { mask, doc } = read(archive())
  expect(mask.sketchFade?.enabled).toBe(true)
  expect(mask.opacity).toBe(1)
  const output = export_sketch_json(serializeDocumentJson(doc))
  const files = unzipSync(output)
  const path = Object.keys(files).find(name => name.startsWith('pages/'))!
  expect(JSON.parse(strFromU8(files[path])).layers[0].style.contextSettings.opacity).toBe(0.6)
  expect(read(output).mask.opacity).toBe(1)
  mask.opacity = 0.75
  expect(read(export_sketch_json(serializeDocumentJson(doc))).mask.opacity).toBe(0.75)
})

test('an inactive ramp or alpha mask leaves the layer opacity intact', () => {
  expect(read(archive(false)).mask.opacity).toBe(0.6)
  expect(read(archive(true, true)).mask.opacity).toBe(0.6)
})
