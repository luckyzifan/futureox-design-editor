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

test('a small integer byte blend reads the original destination and copies the affected area once', () => {
  const {driver, renderer, source: dst, saved: tile} = fixture()
  const area = {x: -10, y: 13, w: 7, h: 5}
  const src = {rect: area, texture: {width: 7, height: 5}}
  const pass = vi.fn()
  Object.assign(driver, {pass})
  tile.rect = area
  expect(renderer.merge(src,dst,'normal',.8)).toBe(dst)
  expect(pass).toHaveBeenCalledTimes(1)
  expect(pass.mock.calls[0][0]).toBe(tile.texture)
  expect(pass.mock.calls[0][1][16]).toBe(29)
  expect(pass.mock.calls[0][2]).toEqual([src.texture,dst.texture])
  expect(driver.copyColorRegion).toHaveBeenCalledExactlyOnceWith(dst.texture,tile.texture,
    {x:0,y:0,w:7,h:5},[3,4])
  expect(renderer.release).toHaveBeenCalledWith(tile)
})

test.each(['readback', 'fractional', 'large', 'off'])('retain the original painter for %s', scenario => {
  const { driver, renderer, source: dst, saved } = fixture()
  const src = { rect: {x:-10,y:13,w:7,h:5}, texture: {width:7,height:5} }
  if (scenario === 'readback') renderer.outputFrame.readback = true
  if (scenario === 'fractional') src.rect.x += 0.25
  if (scenario === 'large') src.rect = {...dst.rect}
  if (scenario === 'off') vi.stubEnv('VITE_DESIGN_REGIONAL_BLEND','0')
  const pass = vi.fn()
  Object.assign(driver, {pass})
  renderer.copy = vi.fn(() => saved)
  try {
    renderer.merge(src,dst)
    expect(pass.mock.calls[0][0]).toBe(dst.texture)
    expect(driver.copyColorRegion).not.toHaveBeenCalled()
  } finally { vi.unstubAllEnvs() }
})
