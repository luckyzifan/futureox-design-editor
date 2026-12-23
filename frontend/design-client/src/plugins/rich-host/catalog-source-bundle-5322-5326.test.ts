import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { parsePluginManifest } from './manifest'
import { openPlugin } from './runtime'

async function bundle(files: Record<string, string>, entry: string) {
  const { bundlePluginSource } = await import(new URL('../../../../design-desktop/src/plugin-source.mjs', import.meta.url).href)
  return bundlePluginSource({ entry, files, maxBytes: 1024 * 1024 }) as Promise<string>
}

describe('#5322 #5326 #5289 bounded source bundles open real plugin UI', () => {
  it('runs a Dominant Color-like TypeScript module graph and opens hidden UI', async () => {
    const main = await bundle({
      'src/plugin.ts': [
        "import { label } from './colors';",
        "import { isArray } from 'util';",
        'figma.showUI(__html__, { visible: false });',
        "figma.once('run', () => figma.ui.postMessage({ type: 'ready', label: isArray([label]) ? label : 'bad' }));",
      ].join('\n'),
      'src/colors.ts': "export interface RGB { r: number; g: number; b: number }\nexport const label: string = 'Dominant Color';",
    }, 'src/plugin.ts')
    const editor = new Editor(blank('Dominant Color'))
    const messages: unknown[] = []
    try {
      const run = await openPlugin(editor, {
        manifest: parsePluginManifest({
          name: 'Dominant Color Toolkit 🎨', id: '744725347356614754', api: '1.0.0',
          main: 'build/code.js', ui: 'build/ui.html', editorType: ['figma'],
        }),
        main,
        ui: '<!doctype html><html><body><div id="root">Dominant Color UI</div></body></html>',
      }, { onPostMessage: value => messages.push(value) })
      try {
        expect(messages).toEqual([{ type: 'ready', label: 'Dominant Color' }])
        expect(run.ui?.html).toContain('Dominant Color UI')
        expect(run.ui?.visible).toBe(false)
      } finally { run.close() }
    } finally { editor.dispose() }
  })

  it('runs a Polychrom-like nested alias module graph and opens UI', async () => {
    const main = await bundle({
      'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '~utils/*': ['src/utils/*'] } } }),
      'src/api/index.ts': [
        "import { render } from './services/render.ts';",
        "import { format } from '~utils/format.ts';",
        'figma.showUI(__html__, { width: 328, height: 260 });',
        "figma.closePlugin(format(render()));",
      ].join('\n'),
      'src/api/services/render.ts': "export function render(): string { return 'polychrom'; }",
      'src/utils/format.ts': "export function format(value: string): string { return value.toUpperCase(); }",
    }, 'src/api/index.ts')
    const editor = new Editor(blank('Polychrom'))
    try {
      const run = await openPlugin(editor, {
        manifest: parsePluginManifest({
          name: 'Polychrom', id: '1281280685402026529', api: '1.0.0',
          main: 'dist/api.js', ui: 'dist/index.html', editorType: ['figma'],
        }),
        main,
        ui: '<!doctype html><html><body><div id="root">Polychrom UI</div><script>/* bundled */</script></body></html>',
      })
      try {
        expect(run.closeMessage).toBe('POLYCHROM')
        expect(run.ui?.html).toContain('Polychrom UI')
        expect(run.ui).toMatchObject({ width: 328, height: 260 })
      } finally { run.close() }
    } finally { editor.dispose() }
  })
})
