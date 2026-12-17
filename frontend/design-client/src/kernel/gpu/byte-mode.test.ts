import { afterEach, expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function fixture() {
  vi.stubGlobal('OffscreenCanvas', class {})
  const driver = new WebGpuDriver(false) as any
  const generic = {}, specialized = {}
  const layouts = vi.fn(() => ({}))
  const create = vi.fn(async (_descriptor: GPURenderPipelineDescriptor) => specialized)
  Object.assign(driver, {
    device: { createPipelineLayout: layouts, createRenderPipelineAsync: create },
    layout: {}, paintPipeline: generic, compositorModule: {},
  })
  return { driver, create, generic, specialized }
}
test('byte mode programs use one device registry, switch at the next display scene and leave readback generic', async () => {
  const { driver, generic, specialized, create } = fixture()
  driver.selectBytePrograms(false)
  expect(create).not.toHaveBeenCalled()
  driver.selectBytePrograms(true)
  driver.selectBytePrograms(true)
  expect(driver.bytePaintPipeline(29)).toBe(generic)
  await vi.waitFor(() => expect(driver.byteProgramsReady).toBe(true))
  expect(driver.bytePaintPipeline(29)).toBe(generic)
  const modes = create.mock.calls.map(([descriptor]) => descriptor.fragment?.constants?.COMPOSITOR_MODE)
  expect(modes).toEqual([0, 2, 3, 12, 25, 28, 29, 35])
  driver.selectBytePrograms(true)
  expect(driver.bytePaintPipeline(29)).toBe(specialized)
  expect(driver.bytePaintPipeline(61)).toBe(generic)
  driver.selectBytePrograms(false)
  expect(driver.bytePaintPipeline(29)).toBe(generic)
  expect(create).toHaveBeenCalledTimes(8)
})
test('optional byte program failure never publishes a partial set or retries every frame', async () => {
  const { driver, generic, create } = fixture()
  create.mockRejectedValueOnce(new Error('compile failure'))
  driver.selectBytePrograms(true)
  await vi.waitFor(() => expect(driver.pipelines.ready).toBe(7))
  driver.selectBytePrograms(true)
  expect(driver.bytePaintPipeline(29)).toBe(generic)
  expect(create).toHaveBeenCalledTimes(8)
})
test('a late device completion cannot populate a replacement registry', async () => {
  const { driver, generic } = fixture()
  driver.selectBytePrograms(true)
  driver.device = {}
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(driver.byteProgramsReady).toBe(false)
  expect(driver.modePipelines.size).toBe(0)
  expect(driver.bytePaintPipeline(29)).toBe(generic)
})
test('existing specialization control and managed device keep byte variants disabled', () => {
  const { driver, create } = fixture()
  vi.stubEnv('VITE_DESIGN_SHADER_SPECIALIZATION','0')
  driver.selectBytePrograms(true)
  vi.unstubAllEnvs()
  driver.managed = true
  driver.selectBytePrograms(true)
  expect(create).not.toHaveBeenCalled()
})
