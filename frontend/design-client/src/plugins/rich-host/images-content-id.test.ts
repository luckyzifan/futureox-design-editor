import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { imageContentId } from './images'

test('imageContentId matches Node SHA-1 for block boundaries and subarray offsets', () => {
  const reference = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest('hex')
  for (const length of [0, 1, 2, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1023, 1024, 4097]) {
    const bytes = new Uint8Array(length)
    for (let index = 0; index < length; index++) bytes[index] = (index * 131 + 17) & 0xff
    expect(imageContentId(bytes), `length ${length}`).toBe(reference(bytes))
  }
  const padded = new Uint8Array(2000)
  for (let index = 0; index < padded.length; index++) padded[index] = (index * 37 + 11) & 0xff
  for (const [start, length] of [[1, 55], [7, 64], [33, 513], [501, 1000]] as const) {
    const view = padded.subarray(start, start + length)
    expect(imageContentId(view), `view ${start}:${length}`).toBe(reference(view))
  }
})
