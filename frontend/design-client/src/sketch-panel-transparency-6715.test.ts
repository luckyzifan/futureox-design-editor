import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { build } from 'vite'
import { expect, test } from 'vitest'

test('#6715 the bundled Sketch panels use the Chromium filter and respect reduced transparency in dark mode', async () => {
  // The CSS minifier can collapse a standard/prefixed pair to just the latter.
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: {
      write: false,
      rolldownOptions: { input: fileURLToPath(new URL('./sketch-workspace.css', import.meta.url)) },
    },
  })
  const assets = (Array.isArray(result) ? result : [result]).flatMap(output => 'output' in output ? output.output : [])
  const css = assets.find(asset => asset.type === 'asset' && asset.fileName.endsWith('.css'))
  if (css?.type !== 'asset') throw new Error('Missing bundled Sketch stylesheet')
  const sheet = postcss.parse(css.source.toString())
  const panels: string[] = []
  const surfaces: string[] = []
  sheet.walkRules(rule => {
    rule.walkDecls('backdrop-filter', decl => {
      if (decl.value === 'var(--sketch-copenhagen-backdrop)') panels.push(rule.selector)
    })
    rule.walkDecls('--sketch-copenhagen-surface', () => { surfaces.push(rule.selector) })
  })
  expect(panels.join(',')).toContain('.layers-panel')
  expect(panels.join(',')).toContain('.properties-content')
  // Later reduced-transparency overrides must have at least the dark rule's specificity.
  expect(surfaces).toHaveLength(3)
  expect(surfaces[1].replace(/:where\([^)]*\)\s*/, '')).toBe(surfaces[2])
})
