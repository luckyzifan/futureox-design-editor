import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { pluginBundleFromFiles } from './load-folder'
import { pluginBundleFromZip } from './load-zip'

const cases = [
  ['Name Artboards.sketchplugin/Contents/Sketch/manifest.json', true],
  ['Contents/Sketch/manifest.json', true],
  ['Figma/manifest.json', false],
  ['NotContents/Sketch/manifest.json', false],
] as const
it.each(cases)('provides only the correct strict JSON diagnostic for %s', async (name, sketch) => {
  const manifest = '{"name":"Legacy","commands":[{"name":"Run"},]}'
  const message = sketch
    ? 'Sketch manifest.json is not valid JSON. Use an updated Sketch plugin package with a valid JSON manifest.'
    : 'manifest.json is not valid JSON'
  const expected = { code: 'invalid_manifest', message }
  await expect(Promise.resolve().then(() => pluginBundleFromZip(zipSync({ [name]: strToU8(manifest) }))))
    .rejects.toMatchObject(expected)
  await expect(pluginBundleFromFiles([{
    name: 'manifest.json', webkitRelativePath: name, size: manifest.length, text: async () => manifest,
  }])).rejects.toMatchObject(expected)
})
