import { expect, it } from 'vitest'
import { parseSketchManifest } from './sketch-plugin'

const lifecycle = { script:'plugin.js', handlers:{ actions:{ Startup:'register', SupplyNames:'supplyNames' } } }
it('keeps the supported Startup action and rejects unregistered suppliers', () => {
  expect(parseSketchManifest({ suppliesData: true, commands: [lifecycle] }).commands[0].supplierActions)
    .toEqual(lifecycle.handlers.actions)
  const unregistered = { script: 'plugin.js', handlers: { actions: { SupplyNames: 'supplyNames' } } }
  expect(() => parseSketchManifest({ suppliesData: true, commands: [unregistered] })).toThrow(/Startup lifecycle/)
  const manual = { identifier: 'manual', script: 'main.js', handler: 'run' }
  const mixed = parseSketchManifest({ suppliesData: true, commands: [unregistered, manual] })
  expect(mixed.commands.map(command => command.identifier)).toEqual(['manual'])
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
