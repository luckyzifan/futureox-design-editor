import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureLiveFontPreviews } from './font-family-groups'
import { bytesToBase64 } from './shared/encoding'

describe('ensureLiveFontPreviews document.fonts lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('evicts previous documents embedded FontFaces from document.fonts on document switch', async () => {
    const added = new Set<unknown>()
    const deleted: unknown[] = []
    class FakeFontFace {
      family: string
      source: unknown
      constructor(family: string, source: unknown) {
        this.family = family
        this.source = source
      }
      async load() {
        return this
      }
    }

    vi.stubGlobal('window', {})
    vi.stubGlobal('FontFace', FakeFontFace)
    vi.stubGlobal('document', {
      fonts: {
        add(face: unknown) {
          added.add(face)
        },
        delete(face: unknown) {
          added.delete(face)
          deleted.push(face)
        },
      },
    })

    const fakePayload = bytesToBase64(new Uint8Array([0, 1, 0, 0, 1, 2, 3, 4]))
    ensureLiveFontPreviews({
      'custom-doc1-font': { family: 'Custom One', postscript: 'CustomOne-Regular', data: fakePayload },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(added.size).toBe(1)
    expect(deleted).toHaveLength(0)

    // Switching to another document removes doc1's FontFace from document.fonts.
    ensureLiveFontPreviews({
      'custom-doc2-font': { family: 'Custom Two', postscript: 'CustomTwo-Regular', data: fakePayload },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(deleted).toHaveLength(1)
    expect(added.size).toBe(1)
  })
})
