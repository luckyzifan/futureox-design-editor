import { strFromU8, strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin, parseSketchManifest, pluginBundleFromFiles, pluginBundleFromZip } from './index'
import { isSketchBundleSourceFile } from './sketch-plugin'

it('normalizes .sketchscript manifest entries while keeping path gates intact', () => {
  const parsed = parseSketchManifest({
    name: 'Legacy extension',
    identifier: 'local.legacy.extension',
    commands: [
      { identifier: 'lower', name: 'Lower', script: './nested/run.sketchscript', handler: 'onRun' },
      { identifier: 'upper', name: 'Upper', script: 'UPPER.SKETCHSCRIPT', handler: 'onRun' },
    ],
  })
  expect(parsed.commands.map(command => command.script)).toEqual(['nested/run.sketchscript', 'UPPER.SKETCHSCRIPT'])
  expect(() => parseSketchManifest({ commands: [{ script: '../escape.sketchscript' }] })).toThrow(/cannot leave/)
  expect(() => parseSketchManifest({ commands: [{ script: '/absolute.sketchscript' }] })).toThrow(/relative path/)
  expect(isSketchBundleSourceFile('nested/run.sketchscript')).toBe(true)
  expect(isSketchBundleSourceFile('nested/run.SKETCHSCRIPT')).toBe(true)
  expect(isSketchBundleSourceFile('nested/run.native')).toBe(false)
})

for (const mode of ['folder', 'zip']) {
  for (const suffix of ['sketchscript', 'SKETCHSCRIPT', 'cocoascript', 'js']) {
    it(`admits a Sketch .${suffix} command through ${mode} and runs it in the local guest`, async () => {
      const command = `run.${suffix}`
      const prefix = 'local.sketchplugin/Contents/Sketch/'
      const files = {
        [prefix + 'manifest.json']: strToU8(JSON.stringify({
          name: 'Local script suffix test',
          identifier: 'local.script.suffix',
          commands: [{ identifier: 'run', name: 'Run', script: command, handler: 'onRun' }],
        })),
        [prefix + command]: strToU8("function onRun() { require('sketch/ui').message('Local command ran') }"),
      }
      const bundle = mode === 'zip'
        ? await pluginBundleFromZip(zipSync(files))
        : await pluginBundleFromFiles(Object.entries(files).map(([name, data]) => ({
          name: name.slice(name.lastIndexOf('/') + 1),
          webkitRelativePath: name,
          size: data.length,
          text: async () => strFromU8(data),
          arrayBuffer: async () => data.slice().buffer,
        })))
      const editor = new Editor(blank('Sketch extension admission'))
      const notices: string[] = []
      const errors: string[] = []
      try {
        const plugin = await openPlugin(editor, bundle, {
          command: 'run',
          onNotify: text => notices.push(text),
          onError: error => errors.push(String(error)),
        })
        plugin.close()
        expect(notices).toContain('Local command ran')
        expect(errors).toEqual([])
        expect(editor.canUndo).toBe(false)
      } finally {
        editor.dispose()
      }
    })
  }
}
