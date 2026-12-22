import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { openPlugin } from './runtime'

function includeBundle(main: string, ui = '<!doctype html><html><body><div id="root">Include accessibility annotations</div></body></html>'): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Include – Accessibility Annotations',
      id: '1208180794570801545',
      api: '1.0.0',
      main: 'dist/code.js',
      ui: 'dist/ui.html',
      editorType: ['figma', 'dev'],
      capabilities: ['inspect'],
      permissions: ['currentuser'],
      documentAccess: 'dynamic-page',
      networkAccess: { allowedDomains: ['https://include-analytics.ebaydesign.tech'] },
    }),
    main,
    ui,
  }
}

describe('#5294 Include-like built plugin bundle', () => {
  it('parses modern classic bundle syntax and opens the plugin UI', async () => {
    const editor = new Editor(blank('Include'))
    const messages: unknown[] = []
    const bundle = includeBundle([
      'class IncludeSteps {',
      '  #steps = [];',
      '  static { this.version = 17; }',
      '  add(step) { this.#steps.push(step); return this.#steps.length; }',
      '}',
      'const steps = new IncludeSteps();',
      'figma.showUI(__html__, { width: 700, height: 518, themeColors: true });',
      "figma.once('run', () => figma.ui.postMessage({ type: 'ready', count: steps.add('landmarks'), version: IncludeSteps.version }));",
    ].join('\n'))
    try {
      const run = await openPlugin(editor, bundle, { onPostMessage: value => messages.push(value) })
      try {
        expect(messages).toEqual([{ type: 'ready', count: 1, version: 17 }])
        expect(run.ui).toMatchObject({ width: 700, height: 518, visible: true })
        expect(run.ui?.html).toContain('Include accessibility annotations')
      } finally { run.close() }
    } finally { editor.dispose() }
  })

  it('keeps malformed bundle syntax rejected without opening the UI or mutating the document', async () => {
    const editor = new Editor(blank('Include malformed'))
    const before = editor.authoredDocument
    const uiPanels: unknown[] = []
    try {
      await expect(openPlugin(editor, includeBundle('function broken( {'), {
        onUi: value => uiPanels.push(value),
      })).rejects.toMatchObject({ code: 'plugin_error' })
      expect(uiPanels).toEqual([])
      expect(editor.authoredDocument).toBe(before)
      expect(editor.canUndo).toBe(false)
    } finally { editor.dispose() }
  })
})
