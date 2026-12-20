import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  includesKernelErrorCode,
  isDocumentCapacityError,
  isKernelErrorCode,
  isPreviewCancelledError,
  KERNEL_ERROR_CODES,
} from './error-codes'
import { base64ToBytes, bytesToBase64 } from '../shared/encoding'

describe('KERNEL_ERROR_CODES & base64ToBytes', () => {
  it('stays 1:1 synchronized with design-foundation/src/error_codes.rs', () => {
    const rustSource = readFileSync(
      new URL('../../../../design-studio/crates/design-foundation/src/error_codes.rs', import.meta.url),
      'utf8',
    )
    const rustCodes = Object.fromEntries(
      Array.from(rustSource.matchAll(/pub const ([A-Z0-9_]+):\s*&str\s*=\s*"([A-Z0-9_]+)";/g), ([, key, value]) => [
        key,
        value,
      ]),
    )
    expect(rustCodes).toEqual(KERNEL_ERROR_CODES)
  })

  it('matches exact, colon-prefixed, and object-coded kernel error codes across string and Error forms', () => {
    expect(isKernelErrorCode('DERIVED_STATE_STALE', KERNEL_ERROR_CODES.DERIVED_STATE_STALE)).toBe(true)
    expect(isKernelErrorCode(new Error('DERIVED_STATE_STALE'), KERNEL_ERROR_CODES.DERIVED_STATE_STALE)).toBe(true)
    expect(isKernelErrorCode({ code: 'FRAME_TOO_LARGE' }, KERNEL_ERROR_CODES.FRAME_TOO_LARGE)).toBe(true)
    expect(
      isKernelErrorCode(
        new Error('DOCUMENT_RESOURCE_LIMIT: serialized document exceeds its exact byte allowance'),
        KERNEL_ERROR_CODES.DOCUMENT_RESOURCE_LIMIT,
      ),
    ).toBe(true)
    expect(includesKernelErrorCode('Rust panic: POSE_LEAF_UNAVAILABLE', KERNEL_ERROR_CODES.POSE_LEAF_UNAVAILABLE)).toBe(
      true,
    )
    expect(isPreviewCancelledError(new Error('PREVIEW_CANCELLED'))).toBe(true)
    expect(isPreviewCancelledError('Worker aborted: PREVIEW_CANCELLED')).toBe(true)
    expect(isPreviewCancelledError(new Error('OTHER_FAILURE'))).toBe(false)
    expect(isDocumentCapacityError(new Error('DOCUMENT_TOO_LARGE'))).toBe(true)
    expect(isDocumentCapacityError('DOCUMENT_RESOURCE_LIMIT: limit')).toBe(true)
    expect(isDocumentCapacityError('NATIVE_RENDER_TOO_LARGE: chunked document totalBytes exceeds limit')).toBe(true)
    expect(isKernelErrorCode('GPU_DEVICE_LOST: adapter lost', KERNEL_ERROR_CODES.GPU_DEVICE_LOST)).toBe(true)
    expect(isDocumentCapacityError('OTHER_FAILURE')).toBe(false)
    expect(isKernelErrorCode(new Error('OTHER_FAILURE'), KERNEL_ERROR_CODES.DERIVED_STATE_STALE)).toBe(false)
  })

  it('roundtrips arbitrary binary buffers through bytesToBase64 and base64ToBytes', () => {
    const sample = new Uint8Array(513)
    for (let i = 0; i < sample.length; i++) sample[i] = (i * 73 + 19) & 0xff
    const encoded = bytesToBase64(sample)
    expect(Array.from(base64ToBytes(encoded))).toEqual(Array.from(sample))
  })
})
