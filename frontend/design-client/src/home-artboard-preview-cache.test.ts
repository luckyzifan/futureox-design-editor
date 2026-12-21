import { afterEach, describe, expect, test, vi } from 'vitest'
import { cachedHomePreview, clearHomePreviewCache, rememberHomePreview } from './home-artboard-preview'

afterEach(() => clearHomePreviewCache())

describe('home artboard preview cache', () => {
  test('recently used previews survive the bounded 48-entry eviction and evicted URLs are revoked', () => {
    const created: string[] = []
    const revoked: string[] = []
    let sequence = 0
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:preview-${++sequence}`
      created.push(url)
      return url
    })
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revoked.push(url) })
    try {
      const blob = new Blob(['preview'])
      const first = rememberHomePreview('doc-0', 1, blob)
      for (let index = 1; index < 48; index++) rememberHomePreview(`doc-${index}`, 1, blob)
      // Touch the oldest entry so it becomes most-recently-used before the next insert.
      expect(cachedHomePreview('doc-0', 1)).toBe(first)
      rememberHomePreview('doc-48', 1, blob)
      expect(cachedHomePreview('doc-0', 1)).toBe(first)
      expect(cachedHomePreview('doc-1', 1)).toBeUndefined()
      expect(revoked).toEqual(['blob:preview-2'])
      expect(created).toHaveLength(49)
      expect(rememberHomePreview('doc-0', 1, blob)).toBe(first)
      clearHomePreviewCache()
    } finally {
      create.mockRestore()
      revoke.mockRestore()
    }
  })
})
