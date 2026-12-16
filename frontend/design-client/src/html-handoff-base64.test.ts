import { unzipSync } from 'fflate'
import { describe, expect, test } from 'vitest'
import { codeExportZip, type DesignCodeResult } from './html-handoff'

function codeResult(entries: readonly { path: string; base64: string }[]): DesignCodeResult {
  return {
    html: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><main class="design-scene"></main></body></html>',
    css: '.design-scene{}',
    assets: entries.map(({ path, base64 }) => ({
      path,
      emitted: true,
      dataUrl: `data:image/png;base64,${base64}`,
    })),
  } as unknown as DesignCodeResult
}

function referenceDecode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0))
}

function referenceEncode(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(binary)
}

function patternBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length)
  let state = seed >>> 0
  for (let i = 0; i < length; i++) {
    state ^= state << 13; state >>>= 0
    state ^= state >>> 17
    state ^= state << 5; state >>>= 0
    out[i] = state & 0xff
  }
  if (length) { out[0] = 0; out[length - 1] = 0xff }
  if (length > 2) out[length >> 1] = 0x80
  return out
}

function atobError(base64: string): { name: string; message: string } {
  try {
    atob(base64)
  } catch (error) {
    const failure = error as Error
    return { name: failure.name, message: failure.message }
  }
  throw new Error(`reference atob unexpectedly accepted ${JSON.stringify(base64)}`)
}

describe('codeExportZip embedded asset base64 decoding', () => {
  test('decodes byte-identically to the reference across sizes and byte offsets', () => {
    const sizes = [1, 2, 3, 4, 5, 6, 7, 8, 15, 16, 17, 31, 63, 64, 65, 255, 256, 257, 1023, 1024, 1025, 65537, 256 * 1024]
    const entries: { path: string; base64: string; bytes: Uint8Array }[] = []
    sizes.forEach((size, index) => {
      const bytes = patternBytes(size, 0x9e3779b9 + index * 7919)
      const path = `assets/asset-${index}.png`
      entries.push({ path, base64: referenceEncode(bytes), bytes })
    })
    const allBytes = new Uint8Array(256)
    for (let i = 0; i < 256; i++) allBytes[i] = i
    entries.push({ path: 'assets/all-bytes.png', base64: referenceEncode(allBytes), bytes: allBytes })

    const files = unzipSync(codeExportZip(codeResult(entries)))
    for (const entry of entries) {
      const decoded = files[entry.path]
      expect(decoded, entry.path).toBeDefined()
      const expected = referenceDecode(entry.base64)
      expect(expected.length).toBe(entry.bytes.length)
      expect(Buffer.compare(Buffer.from(decoded), Buffer.from(expected))).toBe(0)
      expect(Buffer.compare(Buffer.from(decoded), Buffer.from(entry.bytes))).toBe(0)
    }
  })

  test('preserves atob-compatible padding and ASCII whitespace handling', () => {
    const variants = [
      'YQ==', 'YQ', 'YWI=', 'YWI', 'YWJj', 'AA', 'AAA', 'AAAA', '////', 'iVBORw0KGgo=',
      'YQ==\n', 'YQ==\r\n', '\tYQ==\f', 'Y Q = = ', 'Y\nW\rJ\tj', 'AAAA\r\nAAAA',
    ]
    const entries = variants.map((base64, index) => ({ path: `assets/variant-${index}.png`, base64 }))
    const files = unzipSync(codeExportZip(codeResult(entries)))
    for (let i = 0; i < variants.length; i++) {
      const expected = referenceDecode(variants[i])
      const decoded = files[`assets/variant-${i}.png`]
      expect(decoded.length).toBe(expected.length)
      expect(Buffer.compare(Buffer.from(decoded), Buffer.from(expected))).toBe(0)
    }
  })

  test('keeps atob error identity for invalid, unicode, surrogate and bad-padding inputs', () => {
    const invalids = [
      'YQ=', '====', '=YQ==', 'YQ===', '!!!!', 'A', 'YQ==YQ==', 'AA=A', 'a-b_', 'a+b/9', '\u00e9',
      '中文', 'QQ==\uD800', '\u00a0', 'YQ==\u000b', 'YQ==\u0000', 'YWJj\u200b', 'YQ==\u3000', '   =',
    ]
    for (const base64 of invalids) {
      const expected = atobError(base64)
      let actual: { name: string; message: string } | undefined
      try {
        codeExportZip(codeResult([{ path: 'assets/invalid.png', base64 }]))
      } catch (error) {
        const failure = error as Error
        actual = { name: failure.name, message: failure.message }
      }
      expect(actual, JSON.stringify(base64)).toEqual(expected)
    }
  })

  test('retains existing structural validation before decoding', () => {
    expect(() => codeExportZip(codeResult([{ path: 'assets/ok.png', base64: 'AA==' }]))).not.toThrow()
    expect(() => codeExportZip(codeResult([{ path: '../escape.png', base64: 'AA==' }]))).toThrow('Invalid asset output path')
    expect(() => codeExportZip(codeResult([{ path: 'assets/empty.png', base64: '' }]))).toThrow('Invalid embedded asset')
    const noComma = {
      html: '<main class="design-scene"></main>',
      css: '',
      assets: [{ path: 'assets/no-comma.png', emitted: true, dataUrl: 'data:image/png;base64' }],
    } as unknown as DesignCodeResult
    expect(() => codeExportZip(noComma)).toThrow('Invalid embedded asset')
    const skipped = {
      html: '<main class="design-scene"></main>',
      css: '',
      assets: [
        { path: 'assets/not-emitted.png', emitted: false, dataUrl: 'data:image/png;base64,!!!!' },
        { path: 'assets/no-data.png', emitted: true },
      ],
    } as unknown as DesignCodeResult
    expect(Object.keys(unzipSync(codeExportZip(skipped))).sort()).toEqual(['design-manifest.json', 'index.html', 'styles.css'])
  })
})
