import { act } from 'react'
import { expect, vi } from 'vitest'
import * as imageImport from '../image-import'

export const PNG_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
export const PNG_BYTES = Uint8Array.from(atob(PNG_DATA.split(',')[1]), char => char.charCodeAt(0))

type ReadRequest = { file: File; complete: () => void; completed: boolean }
type DecodeRequest = { source: string; complete: () => void; completed: boolean }

/** Delay file transport and delivery, keeping PNG admission in the real WASM decoder. */
export function controlImageAdmission() {
  const files = new WeakMap<File, string>()
  const reads: ReadRequest[] = []
  const decodes: DecodeRequest[] = []

  vi.stubGlobal('FileReader', class ControlledFileReader {
    result: string | ArrayBuffer | null = null
    error: DOMException | null = null
    onload: ((event: Event) => void) | null = null
    onerror: ((event: Event) => void) | null = null
    onabort: ((event: Event) => void) | null = null
    readAsDataURL(file: File) {
      // Unknown files are rejected, not turned into a canned successful image.
      const data = files.get(file)
      if (data === undefined) {
        this.error = new DOMException('Unregistered fixture file', 'NotReadableError')
        this.onerror?.(new Event('error'))
        return
      }
      const request: ReadRequest = {
        file, completed: false,
        complete: () => {
          expect(request.completed).toBe(false)
          request.completed = true
          this.result = data
          this.onload?.(new Event('load'))
        },
      }
      reads.push(request)
    }
  })
  // Keep the actual production admission result, but release it only when
  // the test explicitly advances the ownership race. No fake decoder.
  const realImageData = imageImport.imageData
  vi.spyOn(imageImport, 'imageData').mockImplementation(async (...args) => {
    const result = await realImageData(...args)
    expect(result).toMatchObject({ data: PNG_DATA, width: 1, height: 1 })
    await new Promise<void>(resolve => {
      const request: DecodeRequest = {
        source: result.data, completed: false,
        complete: () => {
          expect(request.completed).toBe(false)
          request.completed = true
          resolve()
        },
      }
      decodes.push(request)
    })
    return result
  })

  async function completeRead(index: number) {
    await act(async () => {
      reads[index].complete()
      await vi.waitFor(() => expect(decodes).toHaveLength(index + 1), { timeout: 2000 })
    })
    expect(decodes[index].source).toBe(PNG_DATA)
    expect(decodes[index].completed).toBe(false)
  }
  async function completeDecode(index: number) {
    await act(async () => { decodes[index].complete() })
  }
  return { files, reads, decodes, completeRead, completeDecode }
}
