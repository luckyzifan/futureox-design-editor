import { expect, test } from 'vitest'
import { adler32, crc32, crc32Update } from './checksums'

test('shared checksums match the standard CRC-32/Adler-32 vectors and incremental CRC chaining', () => {
  const bytes = new TextEncoder().encode('123456789')
  expect(crc32(bytes)).toBe(0xcbf43926)
  expect(adler32(bytes)).toBe(0x091e01de)
  expect(crc32Update(crc32(bytes.subarray(0, 4)), bytes.subarray(4))).toBe(0xcbf43926)
})
