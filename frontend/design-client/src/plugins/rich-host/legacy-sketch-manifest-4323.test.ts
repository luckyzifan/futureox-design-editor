import { strToU8, zipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { pluginBundleFromFiles } from './load-folder'
import { pluginBundleFromZip } from './load-zip'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

// Name Artboards v1.7 source manifest: trailing comma after the command object
// and numeric `version: 1.4`. Strict JSON parsing must reject it unchanged.
const legacyManifest = `{
    "name": "Name Artboards",
    "description": "Create text layers for the names of all artboards.",
    "author": "Julius Tarng",
    "version": 1.4,
    "identifier": "com.tarng.sketch-name-artboards",
    "compatibleVersion": 39,
    "bundleVersion": 1,
    "commands":
      [
        {
          "name": "Name Artboards",
          "identifier": "name-artboards",
          "shortcut": "ctrl cmd n",
          "script": "Name Artboards.cocoascript"
        },
      ],
    "menu":
      {
        "isRoot": true,
        "items":
        [
          "name-artboards"
        ]
      }
}`

const cases = [
  ['Name Artboards.sketchplugin/Contents/Sketch/manifest.json', true],
  ['Name Artboards.sketchplugin\\Contents\\Sketch\\manifest.json', true],
  ['Contents/Sketch/manifest.json', true],
  ['Figma/manifest.json', false],
  ['NotContents/Sketch/manifest.json', false],
] as const

function populatedEditor() {
  const doc = blank('Legacy Sketch manifest')
  for (const [index, name] of ['Artboard 1', 'Artboard 2'].entries()) {
    const frame = node('frame', index * 420, 0, 360, 240)
    frame.name = name
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
  }
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

it.each(cases)('provides only the correct strict JSON diagnostic for %s', async (name, sketch) => {
  const message = sketch
    ? 'Sketch manifest.json is not valid JSON. Use an updated Sketch plugin package with a valid JSON manifest.'
    : 'manifest.json is not valid JSON'
  const expected = { code: 'invalid_manifest', message }
  const editor = populatedEditor()
  const before = encodeDocumentBinary(editor.authoredDocument)
  const revision = editor.state.version
  await expect(Promise.resolve().then(() => pluginBundleFromZip(zipSync({ [name]: strToU8(legacyManifest) }))))
    .rejects.toMatchObject(expected)
  await expect(pluginBundleFromFiles([{
    name: 'manifest.json', webkitRelativePath: name, size: legacyManifest.length, text: async () => legacyManifest,
  }])).rejects.toMatchObject(expected)
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  expect(editor.state.version).toBe(revision)
  expect(editor.canUndo).toBe(false)
})

it('keeps strict JSON parsing for valid legacy manifests with numeric version', async () => {
  const manifest = legacyManifest.replace('},\n      ]', '}\n      ]')
  const entries = {
    'Name Artboards.sketchplugin/Contents/Sketch/manifest.json': strToU8(manifest),
    'Name Artboards.sketchplugin/Contents/Sketch/Name Artboards.cocoascript': strToU8('function onRun() {}'),
  }
  const zipped = pluginBundleFromZip(zipSync(entries))
  expect(zipped.manifest.name).toBe('Name Artboards')
  const folder = await pluginBundleFromFiles(Object.entries(entries).map(([name, bytes]) => ({
    name: name.slice(name.lastIndexOf('/') + 1),
    webkitRelativePath: name,
    size: bytes.byteLength,
    text: async () => new TextDecoder().decode(bytes),
  })))
  expect(folder.manifest.name).toBe('Name Artboards')
})
