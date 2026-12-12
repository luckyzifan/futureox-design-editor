import { beforeAll, expect, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { encodeDisplayHalfFloat, handleDisplayEncodeRequest } from './display-encode'
import { initializeKernelModule } from './module'
import { defaultColorSettings, type ColorSettings } from '../color'

beforeAll(async () => {
  await initializeKernelModule(
    new Uint8Array(
      await readFile(new URL('../../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
  )
})

const sha256 = (half: Uint16Array) =>
  createHash('sha256')
    .update(new Uint8Array(half.buffer, half.byteOffset, half.byteLength))
    .digest('hex')

/** Frames deliberately include out-of-range, negative, tiny and subnormal-like
 * samples: whatever the kernel does with them, both realms must agree on the
 * exact same bytes. Non-finite samples are covered separately because the
 * kernel itself rejects them (structured failure on both paths). */
function frame(kind: string, width = 8, height = 4): Float32Array {
  const linear = new Float32Array(width * height * 4)
  for (let i = 0; i < linear.length; i += 4) {
    const t = i / linear.length
    if (kind === 'in-range')
      linear.set([t, 1 - t, 0.5 * t + 0.25, 1], i)
    else if (kind === 'negative')
      linear.set([-t, -0.025, -1, -65504], i)
    else if (kind === 'super-range')
      linear.set([1 + t, 4, 65504, 1e6 * (0.5 + t)], i)
    else if (kind === 'tiny')
      linear.set([5e-8, 6e-5 * (1 + t), 1e-30, 0], i)
    else if (kind === 'mixed')
      linear.set([0.25 - t, 2.5 + t, -0.0125, -0.5 * t], i)
    else if (kind === 'random') {
      let seed = 0x2f6e2b1
      const random = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return seed / 0x3fffffff - 1
      }
      linear.set([random(), random() * 10, random() * -2, random()], i)
    } else if (kind === 'non-finite')
      linear.set([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, t], i)
  }
  return linear
}

const settingsCases: Array<[string, ColorSettings, 'srgb' | 'display-p3']> = [
  ['default srgb', defaultColorSettings(), 'srgb'],
  ['p3 wide document', { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }, 'display-p3'],
  ['high peak', { ...defaultColorSettings(), peakLuminanceNits: 10000, referenceWhiteNits: 300 }, 'srgb'],
]

const BYTE_KINDS = ['in-range', 'negative', 'super-range', 'tiny', 'mixed', 'random'] as const

for (const [settingsName, settings, space] of settingsCases) {
  for (const kind of BYTE_KINDS) {
    test(`worker encode is bit-identical to the synchronous encode (${settingsName}, ${kind})`, async () => {
      const linear = frame(kind)
      const settingsJson = JSON.stringify(settings)
      // The synchronous main-thread path (flag off) — exactly what
      // ColorPresenter.present runs today.
      const sync = encodeDisplayHalfFloat(linear, settingsJson, space)
      expect(sync).toBeInstanceOf(Uint16Array)
      expect(sync.length).toBe(linear.length)
      // The worker realm receives the request through a structured clone and a
      // transferred buffer; clone+transfer preserves the exact bytes.
      const transferred = structuredClone(linear)
      const reply = await handleDisplayEncodeRequest({
        id: 7,
        linear: transferred,
        settingsJson,
        space,
      })
      expect(reply.id).toBe(7)
      expect(reply.failure).toBeUndefined()
      const half = reply.half
      expect(half).toBeInstanceOf(Uint16Array)
      if (!half) return
      expect(half.length).toBe(sync.length)
      expect(sha256(half)).toBe(sha256(sync))
    })
  }
}

for (const [settingsName, settings, space] of settingsCases) {
  test(`non-finite input fails identically and closed on both paths (${settingsName})`, async () => {
    const linear = frame('non-finite')
    const settingsJson = JSON.stringify(settings)
    // The kernel itself rejects the buffer; the synchronous path throws.
    expect(() => encodeDisplayHalfFloat(linear, settingsJson, space)).toThrow()
    // The worker realm reports the same outcome as a structured, content-free
    // failure instead of bytes, so the presenter can never write stale or
    // wrong colours.
    const reply = await handleDisplayEncodeRequest({
      id: 1,
      linear: structuredClone(linear),
      settingsJson,
      space,
    })
    expect(reply.half).toBeUndefined()
    expect(reply.failure).toBe('encode-failed')
  })
}

test('the shared encode is deterministic across repeated and realm-shaped calls', () => {
  const settingsJson = JSON.stringify(defaultColorSettings())
  const linear = frame('random')
  const first = sha256(encodeDisplayHalfFloat(linear, settingsJson, 'srgb'))
  expect(sha256(encodeDisplayHalfFloat(linear, settingsJson, 'srgb'))).toBe(first)
  // A copy of the input (what a transfer produces in the worker realm) encodes
  // to the same bytes as the original (what the sync path encodes).
  expect(sha256(encodeDisplayHalfFloat(new Float32Array(linear), settingsJson, 'srgb'))).toBe(first)
  // A fresh settingsJson text hashes stably too (no realm-dependent drift).
  const other = JSON.stringify({ ...defaultColorSettings(), peakLuminanceNits: 4000 })
  expect(sha256(encodeDisplayHalfFloat(linear, other, 'srgb'))).toBe(
    sha256(encodeDisplayHalfFloat(new Float32Array(linear), other, 'srgb')),
  )
})
