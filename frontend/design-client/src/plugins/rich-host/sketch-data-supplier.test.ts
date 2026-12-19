import { expect, it } from 'vitest'
import { parseSketchManifest } from './sketch-plugin'

const lifecycle = { script:'plugin.js', handlers:{ actions:{ Startup:'register', SupplyNames:'supplyNames' } } }
it('reports a data-only Sketch action manifest as unsupported before exposing commands', () => {
  expect(() => parseSketchManifest({suppliesData:true,commands:[lifecycle]})).toThrow(
    'Sketch data supplier actions are not supported in the local plugin host',
  )
})
it.each([
  { name:'explicit handler', command:{...lifecycle,identifier:'manual',handler:'manualRun'} },
  { name:'handlers.run', command:{...lifecycle,identifier:'manual',handlers:{...lifecycle.handlers,run:'manualRun'}} },
])('keeps an explicitly runnable Sketch command: $name', ({command}) => {
  expect(parseSketchManifest({suppliesData:true,commands:[command]}).commands)
    .toEqual([{identifier:'manual',name:'manual',script:'plugin.js',handler:'manualRun'}])
})
it('leaves non-supplier action manifests unchanged', () => {
  expect(parseSketchManifest({commands:[lifecycle]}).commands[0].handler).toBe('register')
})
