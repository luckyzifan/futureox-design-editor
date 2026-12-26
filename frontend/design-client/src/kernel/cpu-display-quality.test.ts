import { expect, test } from 'vitest'
import { completeCpuTile, recordCpuQuality, type CpuDisplayQuality } from './cpu-display-quality'
import { presentKernelStatus } from '../canvas-status-label'

test('native pressure belongs to the whole tile, regardless of partition completion order', () => {
  for (const modes of [['degraded-display', 'exact'], ['exact', 'degraded-display']]) {
    const receipt: CpuDisplayQuality = {}
    for (const mode of modes) recordCpuQuality(receipt, mode)
    expect(completeCpuTile({ ...receipt, cpuDivisor: 1 })).toBe(false)
    expect(completeCpuTile({ cpuDivisor: 1 })).toBe(true)
    expect(completeCpuTile({ cpuDivisor: 2 })).toBe(false)
    expect(completeCpuTile(undefined)).toBe(false)
  }
})

test('readback refuses reduced and malformed receipts, old bridges still work', () => {
  for (const mode of [undefined, 'exact', 'tiled-exact-aligned']) expect(() => recordCpuQuality(undefined, mode)).not.toThrow()
  expect(() => recordCpuQuality(undefined, 'degraded-display')).toThrow(/Exact CPU frame/)
  expect(() => recordCpuQuality({}, 'unknown')).toThrow(/mode/)
  expect(presentKernelStatus('Scene path budget exceeded', 'zh-CN')).toContain('路径过多')
  expect(presentKernelStatus('CPU · 5 ms · 1 图层 · 受限预览', 'en')).toContain('reduced preview')
})
