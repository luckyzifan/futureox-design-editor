import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { loadPrototypePlayer, loadVariablesPanel } from './design-tools-loaders'

const source = (file: string) => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')

describe('#4795 renderer cold-start bundle boundaries', () => {
  test('clipboard export is lazy and no longer statically mixed into editor commands', () => {
    const commands = source('editor-commands.ts')
    expect(commands).not.toMatch(/import\s*\{[^}]*copySelectionAsset[^}]*\}\s*from\s*['"]\.\/clipboard-export['"]/)
    expect(commands.match(/await import\('\.\/clipboard-export'\)/g)?.length).toBeGreaterThanOrEqual(3)
  })

  test('the image assistant opens the dock state without a static/dynamic import conflict', () => {
    const session = source('design-ai/image-assistant-session.ts')
    expect(session).not.toMatch(/import\('\.\/design-agent-dock'\)/)
    expect(session).toMatch(/import\s*\{\s*openAgentDock\s*\}\s*from\s*['"]\.\/design-agent-dock['"]/)
  })

  test('HTML handoff has no static runtime importer and stays on demand', () => {
    const importers = [
      'NodeExportPanel.tsx', 'ComponentPanel.tsx', 'SketchComponentsView.tsx', 'DevInspector.tsx',
      'ExportPanel.tsx', 'AutomationPanel.tsx', 'tailwind-handoff.ts', 'clipboard-export.ts', 'App.tsx',
    ]
    for (const file of importers) {
      const text = source(file)
      expect(text, file).not.toMatch(/from\s*['"][^'"]*html-handoff['"]/)
      expect(text, file).not.toMatch(/from\s*['"]\.\/html-handoff['"]/)
    }
    expect(source('clipboard-export.ts')).toMatch(/import\('\.\/html-handoff-utils'\)/)
    expect(source('NodeExportPanel.tsx')).toMatch(/import\('\.\/html-handoff'\)/)
    expect(source('ExportPanel.tsx')).toMatch(/import\('\.\/html-handoff'\)/)
  })

  test('panel retry entries use tiny wrappers instead of query-suffixed duplicate chunks', () => {
    const loaders = source('design-tools-loaders.ts')
    expect(loaders).not.toMatch(/\?panel-retry/)
    expect(loaders).toMatch(/import\('\.\/panel-entry-prototype'\)/)
    expect(loaders).toMatch(/import\('\.\/panel-retry-prototype'\)/)
    expect(loaders).toMatch(/import\('\.\/panel-entry-variables'\)/)
    expect(loaders).toMatch(/import\('\.\/panel-retry-variables'\)/)
    expect(source('panel-entry-prototype.tsx')).toMatch(/export \{ PrototypePlayer \} from '\.\/PrototypePlayer'/)
    expect(source('panel-retry-prototype.tsx')).toMatch(/export \{ PrototypePlayer \} from '\.\/PrototypePlayer'/)
    expect(source('panel-entry-variables.tsx')).toMatch(/export \{ VariablesPanel \} from '\.\/VariablesPanel'/)
    expect(source('panel-retry-variables.tsx')).toMatch(/export \{ VariablesPanel \} from '\.\/VariablesPanel'/)
  })

  test('panel loaders resolve the same component through initial and retry entries', async () => {
    const prototype = await loadPrototypePlayer(0)
    const prototypeRetry = await loadPrototypePlayer(1)
    expect(typeof prototype.default).toBe('function')
    expect(prototypeRetry.default).toBe(prototype.default)
    const variables = await loadVariablesPanel(0)
    const variablesRetry = await loadVariablesPanel(1)
    expect(typeof variables.default).toBe('function')
    expect(variablesRetry.default).toBe(variables.default)
  })

  test('Sketch export failure formatting has no static/dynamic import conflict', () => {
    expect(source('App.tsx')).not.toMatch(/await import\('\.\/sketch-export-failure-text'\)/)
    const library = source('SketchLibraryWorkspace.tsx')
    expect(library).not.toMatch(/await import\('\.\/sketch-export-failure-text'\)/)
    expect(library).toMatch(/import \{ sketchExportFailureText \} from '\.\/sketch-export-failure-text'/)
  })

  test('the app shell defers canvas, inspector, settings and export panels and prewarms after Home', () => {
    const app = source('App.tsx')
    expect(app).toMatch(/from\s*['"]\.\/app-lazy['"]/)
    expect(app).toMatch(/preloadEditorChunks\(\)/)
    for (const file of ['Canvas', 'Layers', 'Inspector', 'SettingsDialog', 'ColorPanel', 'DesignTools', 'CommandSearch', 'SketchWindowTools', 'SketchComponentsView']) {
      expect(app, file).not.toMatch(new RegExp(`import\\s*\\{[^}]*\\b${file}\\b[^}]*\\}\\s*from\\s*['"]\\./${file}['"]`))
    }
    expect(app).not.toMatch(/from\s*['"]\.\/sketch-import-warning-catalog['"]/)
    expect(app).not.toMatch(/from\s*['"]\.\/DesignAgentDock['"]/)
    const lazy = source('app-lazy.tsx')
    for (const target of ['Canvas', 'Layers', 'Inspector', 'SettingsDialog', 'ColorPanel', 'DesignTools', 'SketchComponentsView', 'SketchWindowTools', 'CommandSearch', 'ShortcutReference', 'ImportNotice', 'SourceDocumentStatus']) {
      expect(lazy, target).toMatch(new RegExp(`import\\('\\./${target}'\\)`))
    }
  })

  test('assistant styles and warning catalog are not pulled into Home stylesheets or imports', () => {
    expect(source('PageList.tsx')).not.toMatch(/design-agent\.css/)
    expect(source('App.tsx')).not.toMatch(/design-agent\.css/)
    expect(source('main.tsx')).not.toMatch(/design-agent\.css/)
    expect(source('chrome-polish.css')).toMatch(/\.page-ai-pop\s*\{/)
    const utilImports = source('html-handoff-utils.ts').split(/\r?\n/).filter(line => line.includes("from './automation/export'"))
    expect(utilImports).toEqual(["import type { exportDesignCode } from './automation/export'"])
    expect(source('import-design-bytes.ts')).not.toMatch(/from\s*['"]\.\/export['"]/)
    expect(source('home-artboard-preview.ts')).not.toMatch(/import\s*\{[^}]*targetBounds[^}]*\}\s*from\s*['"]\.\/export['"]/)
    expect(source('ReviewsPanel.tsx')).not.toMatch(/from\s*['"]\.\/export['"]/)
  })

  test('#7169 keeps editor-only pickers, panels and dialogs decoupled from Home static imports', () => {
    const app = source('App.tsx')
    for (const file of [
      'TextEditor', 'FigmaFontPicker', 'GlassEffectPanel', 'ReviewsPanel', 'AppDesignToolbar',
      'ColorPickerPopover', 'FramePresetPanel', 'SketchFindColor', 'SketchGridSettingsDialog',
      'SketchPrototypePopup', 'CodeConnectPanel', 'BatchRenameDialog',
    ]) {
      expect(app, file).not.toMatch(new RegExp(`from\\s*['"]\\./${file}['"]`))
    }
    expect(source('editor-commands.ts')).not.toMatch(/from\s*['"]\.\/GlassEffectPanel['"]/)
    expect(source('sketch-effect-command.ts')).not.toMatch(/from\s*['"]\.\/GlassEffectPanel['"]/)
    expect(source('utility-tools.tsx')).not.toMatch(/from\s*['"]\.\/ReviewsPanel['"]/)
    expect(source('app-export-actions.ts')).not.toMatch(/from\s*['"]\.\/SketchImageAppearanceDialog['"]/)
  })
})
