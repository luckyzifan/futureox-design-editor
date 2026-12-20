import { expect, test } from 'vitest'
import { expandSketchImports } from './sketch-imports'
import { PLUGIN_LIMITS } from './limits'

test('a nested Sketch import may use its sibling but cannot escape, load URLs or use a drive', () => {
  const files = new Map([
    ['tools/nested/run.js', "@import '../lib.js'\n@import '../lib.js'\nrun()"],
    ['tools/lib.js', "@import './nested/run.js'\nfunction run() {}"],
  ])
  const source = expandSketchImports(files).get('tools/nested/run.js')
  expect(source?.match(/function run/g)).toHaveLength(1)
  for (const target of ['../outside.js', '/abs.js', 'C:\\scripts\\host.js', 'https://host/script.js', 'bad\0name']) {
    expect(() => expandSketchImports(new Map([['main.js', "@import '" + target + "'"]])))
      .toThrow(expect.objectContaining({ code: 'invalid_plugin' }))
  }
})

test('the host charges all expanded modules and rejects deep chains atomically', () => {
  const sources = new Map([['run.js', "@import 'big.js'"], ['big.js', 'x'.repeat(PLUGIN_LIMITS.mainBytes / 2 + 1)]])
  expect(() => expandSketchImports(sources)).toThrow(expect.objectContaining({ code: 'plugin_too_large' }))
  expect(sources.get('run.js')).toBe("@import 'big.js'")
  const chain = new Map<string,string>()
  for (let i = 0; i < 65; i++) chain.set(i + '.js', i === 64 ? 'end()' : "@import '" + (i+1) + ".js'")
  expect(() => expandSketchImports(chain)).toThrow(expect.objectContaining({ code: 'plugin_too_large' }))
})
