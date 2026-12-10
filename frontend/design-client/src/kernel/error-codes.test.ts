import { describe, expect, it } from 'vitest'
import { isKernelErrorCode, KERNEL_ERROR_CODES } from './error-codes'
import { base64ToBytes, bytesToBase64 } from '../shared/encoding'

describe('KERNEL_ERROR_CODES & base64ToBytes', () => {
  it('matches exact and colon-prefixed kernel error codes across string and Error forms', () => {
    expect(isKernelErrorCode('DERIVED_STATE_STALE', KERNEL_ERROR_CODES.DERIVED_STATE_STALE)).toBe(true)
    expect(isKernelErrorCode(new Error('DERIVED_STATE_STALE'), KERNEL_ERROR_CODES.DERIVED_STATE_STALE)).toBe(true)
    expect(
      isKernelErrorCode(
        new Error('DOCUMENT_RESOURCE_LIMIT: serialized document exceeds its exact byte allowance'),
        KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT,
      ),
    ).toBe(true)
    expect(isKernelErrorCode(new Error('OTHER_FAILURE'), KERNEL_ERROR_CODES.DERIVED_STATE_STALE)).toBe(false)
  })

  it('roundtrips arbitrary binary buffers through bytesToBase64 and base64ToBytes', () => {
    const sample = new Uint8Array(513)
    for (let i = 0; i < sample.length; i++) sample[i] = (i * 73 + 19) & 0xff
    const encoded = bytesToBase64(sample)
    expect(Array.from(base64ToBytes(encoded))).toEqual(Array.from(sample))
  })
})
