import { deflateSync } from 'fflate'
import { describe, expect, test } from 'vitest'
import { WorkspacePager, type WorkspacePageEntry } from './workspace-pager'

function makeEntry(id: string, json: string, revision = 1): WorkspacePageEntry<string> {
  return {
    revision,
    name: `Project ${id}`,
    hash: id.padEnd(64, '0'),
    updatedAt: 1000,
    bytes: json.length * 2,
    snapshot: {
      bytes: json.length * 2,
      read: () => ({ json }),
      swapSource: { kind: 'json', json },
    },
    prepared: `prepared:${id}`,
  }
}

describe('WorkspacePager (Linux-style two-tier RAM + compressed Zswap)', () => {
  test('pages cold projects out to compressed zswap and restores them on demand at high compression ratio', async () => {
    const docJson = JSON.stringify({
      id: 'proj',
      pages: [{ id: 'p1', children: Array.from({ length: 120 }, (_, i) => `n${i}`) }],
      nodes: Object.fromEntries(
        Array.from({ length: 120 }, (_, i) => [
          `n${i}`,
          { id: `n${i}`, kind: 'rectangle', width: 240, height: 120, fills: [{ kind: 'solid', color: '#3366ff' }] },
        ]),
      ),
    })
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 2,
      ramMaxBytes: 1024 * 1024,
      swapMaxEntries: 8,
      swapMaxBytes: 512 * 1024,
    })

    pager.put('a', makeEntry('a', docJson))
    pager.put('b', makeEntry('b', docJson))
    pager.put('c', makeEntry('c', docJson))

    expect([...pager.ramEntries.keys()]).toEqual(['b', 'c'])
    const stats = pager.stats()
    expect(stats.swapEntries).toBe(1)
    expect(stats.swapPageOuts).toBe(1)
    expect(stats.swapBytes).toBeLessThan(docJson.length / 4)

    const restored = pager.get('a', 1)
    expect(restored).toBeDefined()
    expect(restored?.revision).toBe(1)
    const pending = restored?.snapshot.read()
    expect(pending).toBeInstanceOf(Promise)
    const text = await pending
    expect(text?.json).toBe(docJson)
    expect(pager.stats().swapPageIns).toBe(1)
  })

  test('raw-deflate swap falls back to synchronous inflate when DecompressionStream is unavailable', async () => {
    const json = JSON.stringify({ note: '布局🙂', payload: 'x'.repeat(4096) })
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 1,
      ramMaxBytes: 1024 * 1024,
      swapMaxEntries: 4,
      swapMaxBytes: 512 * 1024,
    })
    pager.put('a', makeEntry('a', json, 1))
    pager.put('b', makeEntry('b', json, 1))
    const original = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream')
    Object.defineProperty(globalThis, 'DecompressionStream', { value: undefined, configurable: true, writable: true })
    try {
      const restored = pager.get('a', 1)
      expect(restored).toBeDefined()
      const text = await restored?.snapshot.read()
      expect(text?.json).toBe(json)
    } finally {
      if (original) Object.defineProperty(globalThis, 'DecompressionStream', original)
      else delete (globalThis as { DecompressionStream?: unknown }).DecompressionStream
    }
  })

  test('2-bit S3-FIFO / CLOCK counter shields hot projects from one-hit tab scans', () => {
    const json = '{"nodes":' + JSON.stringify('x'.repeat(2048)) + '}'
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 3,
      ramMaxBytes: 1024 * 1024,
      swapMaxEntries: 8,
      swapMaxBytes: 512 * 1024,
    })
    pager.put('hot', makeEntry('hot', json))
    pager.put('cold1', makeEntry('cold1', json))
    pager.put('cold2', makeEntry('cold2', json))

    // Hit 'hot' twice so it gets frequency protection over scan-only tabs.
    expect(pager.get('hot')?.name).toBe('Project hot')
    expect(pager.get('hot')?.name).toBe('Project hot')

    pager.put('scan1', makeEntry('scan1', json))
    pager.put('scan2', makeEntry('scan2', json))

    // 'hot' must remain resident in Tier-0 RAM while unreferenced tabs swap out.
    expect(pager.ramEntries.has('hot')).toBe(true)
    expect(pager.ramEntries.has('cold1')).toBe(false)
    expect(pager.stats().swapEntries).toBeGreaterThanOrEqual(2)
  })

  test('invalidates stale swapped revisions and never corrupts BOM or lone surrogates', () => {
    const json = '{"a":"' + 'k'.repeat(2048) + '"}'
    const pager = new WorkspacePager<string>({
      ramMaxEntries: 1,
      ramMaxBytes: 1024 * 1024,
      swapMaxEntries: 4,
      swapMaxBytes: 512 * 1024,
    })
    pager.put('a', makeEntry('a', json, 1))
    pager.put('b', makeEntry('b', json, 1))
    // Mismatched revision probe returns undefined without destroying the valid
    // Zswap slot (symmetric with Tier-0 RAM); explicit forget() evicts it (#7949).
    expect(pager.get('a', 2)).toBeUndefined()
    expect(pager.stats().swapEntries).toBe(1)
    expect(pager.get('a', 1)?.revision).toBe(1)
    pager.forget('a')
    expect(pager.stats().swapEntries).toBe(0)

    const loneSurrogate = '\uD800' + 'x'.repeat(2048)
    pager.put('surrogate', makeEntry('surrogate', loneSurrogate, 1))
    pager.put('bom', makeEntry('bom', '\uFEFF' + json, 1))
    pager.put('other', makeEntry('other', json, 1))
    // Lone surrogates and a BOM are never pushed through UTF-8 zswap.
    expect(pager.get('surrogate', 1)).toBeUndefined()
    expect(pager.get('bom', 1)).toBeUndefined()
    pager.clear()
    expect(pager.ramBytes).toBe(0)
    expect(pager.swapBytes).toBe(0)
  })

  test('page-out compresses through a worker when available and restores the pending swap', async () => {
    const prior = (globalThis as { Worker?: unknown }).Worker
    class FakeWorker {
      onmessage: ((event: { data: { id: string; bytes?: Uint8Array } }) => void) | null = null
      onerror: ((event: unknown) => void) | null = null
      onmessageerror: (() => void) | null = null
      terminate() {}
      postMessage(message: { id: string; utf8: Uint8Array }) {
        queueMicrotask(() => {
          const bytes = deflateSync(new Uint8Array(message.utf8), { level: 1 })
          this.onmessage?.({ data: { id: message.id, bytes } })
        })
      }
    }
    ;(globalThis as { Worker?: unknown }).Worker = FakeWorker
    try {
      const json = '{"nodes":' + JSON.stringify('y'.repeat(4096)) + '}'
      const pager = new WorkspacePager<string>({
        ramMaxEntries: 1, ramMaxBytes: 1024 * 1024, swapMaxEntries: 4, swapMaxBytes: 512 * 1024,
      })
      pager.put('a', makeEntry('a', json, 1))
      pager.put('b', makeEntry('b', json, 1))
      expect(pager.stats().swapEntries).toBe(1)
      expect(pager.stats().swapBytes).toBe(0)
      const restored = pager.get('a', 1)
      expect(restored).toBeDefined()
      expect((await restored?.snapshot.read())?.json).toBe(json)
      await Promise.resolve()
      expect(pager.stats().swapBytes).toBeGreaterThan(0)
      expect(pager.stats().swapBytes).toBeLessThan(json.length / 4)
    } finally {
      if (prior === undefined) delete (globalThis as { Worker?: unknown }).Worker
      else (globalThis as { Worker?: unknown }).Worker = prior
    }
  })

  test('pools a single swap worker across repeated evictions instead of respawning per eviction', async () => {
    const prior = (globalThis as { Worker?: unknown }).Worker
    let constructions = 0
    class CountingWorker {
      onmessage: ((event: { data: { id: string; bytes?: Uint8Array } }) => void) | null = null
      onerror: ((event: unknown) => void) | null = null
      onmessageerror: (() => void) | null = null
      constructor() { constructions += 1 }
      terminate() {}
      postMessage(message: { id: string; utf8: Uint8Array }) {
        queueMicrotask(() => {
          const bytes = deflateSync(new Uint8Array(message.utf8), { level: 1 })
          this.onmessage?.({ data: { id: message.id, bytes } })
        })
      }
    }
    ;(globalThis as { Worker?: unknown }).Worker = CountingWorker
    try {
      const json = '{"nodes":' + JSON.stringify('z'.repeat(4096)) + '}'
      const pager = new WorkspacePager<string>({
        ramMaxEntries: 1, ramMaxBytes: 1024 * 1024, swapMaxEntries: 8, swapMaxBytes: 512 * 1024,
      })
      for (const id of ['p1', 'p2', 'p3', 'p4', 'p5']) {
        pager.put(id, makeEntry(id, json, 1))
      }
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(constructions).toBe(1)
      expect(pager.stats().swapEntries).toBe(4)
      expect((await pager.get('p1', 1)?.snapshot.read())?.json).toBe(json)
      expect((await pager.get('p3', 1)?.snapshot.read())?.json).toBe(json)
    } finally {
      if (prior === undefined) delete (globalThis as { Worker?: unknown }).Worker
      else (globalThis as { Worker?: unknown }).Worker = prior
    }
  })
})
