import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { commandSearchEntries } from './command-search'
import { acceptedDeclaredPlugins } from './plugins/catalog'
import type { ShortcutContext } from './shortcut-profiles'

const root = new URL('../../../testing/fixtures/regression/plugin-compat-20261219/',import.meta.url)
const manifests = [
  ['00000000-0000-0000-0000-000000000001', 'figma/piechart/manifest.json'],
  ['00000000-0000-0000-0000-000000000002', 'sketch/hello-world/plugin.sketchplugin/Contents/Sketch/manifest.json'],
]
const plugins = acceptedDeclaredPlugins(manifests.map(([grant, manifestPath]) => ({grant, manifestPath, manifestText:readFileSync(new URL(manifestPath,root),'utf8')})))
test.each(['figma','sketch'] as const)('official packages command search layout %s', uiMode => {
  expect(plugins.map(p=>p.id)).toEqual(['pie-chart-sample','com.sketchapp.examples.helloworld'])
  const editor = new Editor(blank())
  try {
    const context: ShortcutContext = {profile: uiMode === 'figma' ? 'figma-like':'sketch-like',platform:'linux',desktop:true,uiMode}
    const result=commandSearchEntries(editor,context,'en',{plugins}).filter(e=>e.action.kind==='run-plugin')
    expect(result.map(x=>x.label)).toEqual([uiMode==='figma'?'Run plugin: Pie Chart Sample':'Hello World: Hello World!'])
  } finally { editor.dispose() }
})

test('native shared package remains available across repeated layout switches', () => {
  const native = acceptedDeclaredPlugins([{grant:'00000000-0000-0000-0000-000000000003',manifestText:JSON.stringify({
    schema:'futureox.native-plugin@1',id:'qa.native-layout',name:'Native shared',executables:{'linux-x64':'bin/example'},
  })}])
  expect(native).toHaveLength(1)
  const editor = new Editor(blank())
  try {
    for (const uiMode of ['figma','sketch','figma','sketch'] as const) {
      const context: ShortcutContext = {profile:uiMode === 'figma'?'figma-like':'sketch-like',platform:'linux',desktop:true,uiMode}
      const rows = commandSearchEntries(editor,context,'en',{plugins:[...plugins,...native]}).filter(e=>e.action.kind==='run-plugin')
      expect(rows.map(x=>x.label)).toEqual([uiMode==='figma'?'Run plugin: Pie Chart Sample':'Hello World: Hello World!','Run plugin: Native shared'])
      expect(rows.every(row=>!row.disabled)).toBe(true)
    }
  } finally {editor.dispose()}
})
