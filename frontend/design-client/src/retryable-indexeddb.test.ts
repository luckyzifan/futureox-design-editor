import { afterEach, expect, test, vi } from 'vitest'
import { retryableIndexedDbOpen } from './retryable-indexeddb'

afterEach(() => vi.unstubAllGlobals())

function fixture() {
  const requests: Array<{
    result: { close: ReturnType<typeof vi.fn>; onversionchange?: () => void }
    error?: Error; onerror?: () => void; onblocked?: () => void; onsuccess?: () => void
  }> = []
  const nativeOpen = vi.fn(() => {
    const request = { result: { close: vi.fn() } }
    requests.push(request)
    return request
  })
  vi.stubGlobal('indexedDB', { open: nativeOpen })
  const open = retryableIndexedDbOpen('optional-cache', 1, () => {}, 'upgrade blocked')
  return { open, nativeOpen, requests }
}

test('retries synchronous and asynchronous failures with one shared healthy open', async () => {
  const { open, nativeOpen, requests } = fixture()
  nativeOpen.mockImplementationOnce(() => { throw new Error('temporary open failure') })
  await expect(open()).rejects.toThrow('temporary open failure')

  const first = open()
  expect(open()).toBe(first)
  const failed = expect(first).rejects.toThrow('storage unavailable')
  requests[0].error = new Error('storage unavailable')
  requests[0].onerror?.()
  await failed

  const healthy = open()
  expect(open()).toBe(healthy)
  requests[1].onsuccess?.()
  await expect(healthy).resolves.toBe(requests[1].result)
  expect(open()).toBe(healthy)
  expect(nativeOpen).toHaveBeenCalledTimes(3)
})

test('a persistent blocker cannot queue more native opens and its late success is closed', async () => {
  const { open, nativeOpen, requests } = fixture()
  const first = open()
  const blocked = expect(first).rejects.toThrow('upgrade blocked')
  requests[0].onblocked?.()
  await blocked
  for (let i = 0; i < 100; i++) {
    expect(open()).toBe(first)
    await expect(open()).rejects.toThrow('upgrade blocked')
  }
  expect(nativeOpen).toHaveBeenCalledTimes(1)
  requests[0].onsuccess?.()
  expect(requests[0].result.close).toHaveBeenCalledOnce()

  const connection = open()
  expect(connection).not.toBe(first)
  expect(open()).toBe(connection)
  expect(open()).toBe(connection)
  requests[1].onsuccess?.()
  await expect(connection).resolves.toBe(requests[1].result)
  const onVersionChange = requests[1].result.onversionchange!
  onVersionChange()
  expect(requests[1].result.close).toHaveBeenCalledOnce()

  const afterVersionChange = open()
  onVersionChange() // An already retired connection cannot clear the next pending open.
  expect(open()).toBe(afterVersionChange)
  requests[2].onsuccess?.()
  await expect(afterVersionChange).resolves.toBe(requests[2].result)
  expect(nativeOpen).toHaveBeenCalledTimes(3)
})


test('a blocked request ending in error also allows a shared retry', async () => {
  const { open, nativeOpen, requests } = fixture()
  const blocked = expect(open()).rejects.toThrow('upgrade blocked')
  requests[0].onblocked?.()
  await blocked
  requests[0].error = new Error('upgrade aborted')
  requests[0].onerror?.()
  const retry = open()
  expect(open()).toBe(retry)
  requests[1].onsuccess?.()
  await expect(retry).resolves.toBe(requests[1].result)
  expect(nativeOpen).toHaveBeenCalledTimes(2)
})
