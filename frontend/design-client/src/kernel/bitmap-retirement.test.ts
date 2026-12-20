import { expect, test, vi } from 'vitest'
import { BitmapRetirement } from './bitmap-retirement'
test('shared bitmap closes once, only after its final active or inactive owner retires', () => {
  const close = vi.fn(), bitmap = { close } as unknown as ImageBitmap
  const a = { bitmap }, b = { bitmap }, retirement = new BitmapRetirement()
  retirement.retire([a], [a, b]); expect(a.bitmap).toBe(bitmap); expect(close).not.toHaveBeenCalled()
  retirement.retire([a], [b]); expect(a.bitmap).toBeUndefined(); expect(close).not.toHaveBeenCalled()
  retirement.retire([b], []); expect(close).toHaveBeenCalledOnce()
  retirement.retire([{ bitmap }, b], []); expect(close).toHaveBeenCalledOnce()
})

test('GPU-only retirements do not enumerate survivors and mixed ones enumerate them once', () => {
  const close = vi.fn(), bitmap = { close } as unknown as ImageBitmap
  const retirement = new BitmapRetirement()
  let scans = 0
  function* survivors() { scans++; yield { bitmap } }
  retirement.retire<{ bitmap?: ImageBitmap }>([{ bitmap: undefined }], survivors())
  expect(scans).toBe(0)
  retirement.retire<{ bitmap?: ImageBitmap }>([{ bitmap: undefined }, { bitmap }, { bitmap }], survivors())
  expect(scans).toBe(1)
  expect(close).not.toHaveBeenCalled()
})
