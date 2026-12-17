import { expect, test, vi } from 'vitest'
import { GpuRenderer } from './renderer'
import type { Driver, Rect } from './types'

function fixture() {
  const driver = { name: 'webgpu', managed: false, hdr: false, displayMath: false, copyColorRegion: vi.fn() }
  const renderer = new GpuRenderer(driver as unknown as Driver) as any
  const source = { rect: { x: -13, y: 9, w: 32, h: 24 },
    texture: { width: 32, height: 24, resource: { format: 'rgba8unorm' } } }
  const region = { x: -10, y: 13, w: 17, h: 15 }
  const saved = { rect: region, texture: { width: 17, height: 15, resource: { format: 'rgba8unorm' } } }
  renderer.scene = { integratedBlur: true }
  renderer.outputFrame = { present: true, readback: false }
  renderer.acquire = vi.fn(() => saved)
  renderer.release = vi.fn()
  renderer.run = vi.fn()
  return { driver, renderer, source, region, saved }
}

test('byte display copies an exact cropped backdrop without a sampling pass', () => {
  const { driver, renderer, source, region, saved } = fixture()
  expect(renderer.copy(source, region)).toBe(saved)
  expect(driver.copyColorRegion).toHaveBeenCalledExactlyOnceWith(saved.texture, source.texture,
    { x: 3, y: 4, w: 17, h: 15 }, [0, 0])
  expect(renderer.run).not.toHaveBeenCalled()
})

test.each(['readback', 'export', 'fractional', 'outside', 'hdr', 'float', 'scissor', 'format mismatch', 'constant', 'large'])(
  'byte display preserves mode 0 for %s', scenario => {
    const { driver, renderer, source, region, saved } = fixture()
    if (scenario === 'readback') renderer.outputFrame.readback = true
    if (scenario === 'export') renderer.outputFrame.present = false
    if (scenario === 'fractional') region.x += 0.5
    if (scenario === 'outside') region.y = 8
    if (scenario === 'hdr') driver.hdr = true
    if (scenario === 'float') source.texture.resource.format = 'rgba16float'
    if (scenario === 'scissor') renderer.drawRegion = (r: Rect) => r
    if (scenario === 'format mismatch') saved.texture.resource.format = 'rgba16float'
    if (scenario === 'constant') Object.assign(source.texture, { uniformColor: true })
    if (scenario === 'large') source.rect.x = region.x = 2 ** 25
    renderer.copy(source, region)
    expect(driver.copyColorRegion).not.toHaveBeenCalled()
    expect(renderer.run).toHaveBeenCalledExactlyOnceWith(0, region, [source])
    if (scenario === 'format mismatch') expect(renderer.release).toHaveBeenCalledWith(saved)
  })
