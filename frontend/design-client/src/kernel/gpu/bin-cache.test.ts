import { expect, test, vi } from 'vitest'
import { SolidBinPipeline, type SolidBinScene } from './solid-bins'

test('indirect solid bins reuse identical words, invalidating changes to curve offsets and physical storage', () => {
  const queue = { writeBuffer: vi.fn() }
  const device = { queue, createBuffer: ({size}:{size:number}) => ({size, destroy: vi.fn()}) }
  const pipeline = Reflect.construct(SolidBinPipeline, [device, {}, {}, true]) as SolidBinPipeline
  function allocate() {
    Object.assign(pipeline, {records: device.createBuffer({size: 256}), bins:device.createBuffer({size:128})})
  }
  allocate()
  const records = new Uint32Array(12)
  records[11] = 4
  const upload = (scene: SolidBinScene, offset: number) => {
    pipeline.begin()
    expect(pipeline.upload(scene, new Map([[4,offset]]), 1024*1024)).toBe(true)
  }
  const scene = {records, runs: new WeakMap()}
  upload(scene,5)
  upload({...scene,records:records.slice()},5)
  expect(queue.writeBuffer).toHaveBeenCalledTimes(1)
  upload(scene,6)
  records[0] = 1
  upload(scene,6)
  expect(queue.writeBuffer).toHaveBeenCalledTimes(3)
  pipeline.destroy()
  allocate()
  upload(scene,6)
  expect(queue.writeBuffer).toHaveBeenCalledTimes(4)
  pipeline.destroy()
})
