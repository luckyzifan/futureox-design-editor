import { expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'

test('only a live shared queue with outstanding navigation reserves frame headroom',()=>{
  const device={}, measure=vi.fn((ms:number)=>ms)
  const driver=Object.assign(Object.create(WebGpuDriver.prototype), {
    device, rasterPacer:{device,pacer:{recommendedSliceCommands:measure}},
    submissionSequence:3, completedSubmissionSequence:3, presenter:{navigationAwaitingPixels:true},
  })
  expect(driver.rasterCommandLimit(8)).toBe(2048)
  expect(measure).not.toHaveBeenCalled()
  driver.submissionSequence++
  expect(driver.rasterCommandLimit(8)).toBe(6)
  driver.presentationDevice={}
  expect(driver.rasterCommandLimit(8)).toBe(8)
  driver.presentationDevice=undefined
  driver.presenter.navigationAwaitingPixels=false
  expect(driver.rasterCommandLimit(8)).toBe(8)
  driver.device={}
  expect(driver.rasterCommandLimit(8)).toBe(2048)
})
