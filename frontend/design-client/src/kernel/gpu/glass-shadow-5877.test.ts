import { expect, test } from 'vitest'
import { GpuRenderer } from './renderer'
import { castsGlassShadowSilhouette } from './glass-shadow'
import type { Driver, GpuNode } from './types'
import type { Surface } from './renderer-surface-math'
import { effect } from '../../model'

test('#5877 glass shadow geometry carries the fill silhouette mask in mode 6', () => {
  const renderer = new GpuRenderer({ name: 'webgpu', managed: false, scratchBytes: 0 } as Driver) as any
  renderer.scene = { integratedBlur: true }
  const calls: { mode: number; inputs: Surface[]; u: Float32Array }[] = []
  renderer.run = (mode: number, _rect: unknown, inputs: Surface[], configure?: (u: Float32Array) => void) => {
    const u = new Float32Array(256)
    configure?.(u)
    calls.push({ mode, inputs, u })
    return {} as Surface
  }
  const n = {
    matrix: [1, 0, 0, 1, 0, 0],
    effects: [{ kind: 'glass', visible: true }],
  } as unknown as GpuNode
  const fx = effect('shadow')
  fx.shadowKnockout = true
  const source = {} as Surface, blur = {} as Surface, mask = {} as Surface
  expect(castsGlassShadowSilhouette(n)).toBe(true)
  renderer.shadow(source, blur, n, fx, false, false, undefined, { x: 0, y: 0, w: 10, h: 10 }, mask)
  expect(calls[0].mode).toBe(6)
  expect(calls[0].inputs).toEqual([source, blur, mask])
  expect(calls[0].u[42]).toBe(1)
  expect(calls[0].u[41]).toBe(0)
  renderer.shadow(source, blur, n, fx, false, false, undefined, { x: 0, y: 0, w: 10, h: 10 })
  expect(calls[1].inputs).toEqual([source, blur])
  expect(calls[1].u[42]).toBe(0)
  expect(calls[1].u[41]).toBe(1)
})
