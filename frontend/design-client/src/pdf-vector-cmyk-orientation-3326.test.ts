import { expect, test } from 'vitest'
import { exportPdfVector } from './export'
import { blank, node, paint } from './model'

// 4×2 Pillow CMYK JPEG with no embedded ICC, Adobe APP14 transform=0, and
// EXIF Orientation=1. Only the orientation value changes between exports.
const CMYK_ORIENTATION_1 =
  '/9j/7gAOQWRvYmUAZAAAAAAA/+EAIkV4aWYAAE1NACoAAAAIAAEBEgADAAAAAQABAAAAAAAA/9sAQwACAQEBAQECAQEBAgICAgIEAwICAgIFBAQDBAYFBgYGBQYGBgcJCAYHCQcGBggLCAkKCgoKCgYICwwLCgwJCgoK/8AAFAgAAgAEBEMRAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwD866K/fyv38r//2Q=='

function decodeBase64(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0))
}

function encodeBase64(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function withExifOrientation(bytes: Uint8Array, orientation: number) {
  const copy = bytes.slice()
  const tag = [0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01]
  for (let at = 0; at + 10 <= copy.length; at += 1) {
    if (tag.every((byte, index) => copy[at + index] === byte)) {
      copy[at + 8] = 0
      copy[at + 9] = orientation
      return copy
    }
  }
  throw new Error('EXIF Orientation tag not found')
}

async function exportCmykJpeg(bytes: Uint8Array) {
  const uri = `data:image/jpeg;base64,${encodeBase64(bytes)}`
  const doc = blank('CMYK orientation')
  const page = doc.pages[0]
  const image = node('rectangle', 0, 0, 4, 2)
  image.fills = [{ ...paint('#000000'), kind: 'image', image: uri, fit: 'stretch' }]
  doc.nodes = { [image.id]: image }
  page.children = [image.id]
  const asset = await exportPdfVector(doc, page.id, { kind: 'selection', nodeIds: [image.id] })
  expect(asset.vector).toBe(true)
  expect(asset.fallback).toBeUndefined()
  const pdf = new Uint8Array(await asset.blob.arrayBuffer())
  return { pdf, text: new TextDecoder('latin1').decode(pdf) }
}

test('#3326: untagged Adobe CMYK JPEG keeps the same ICCBased color strategy across EXIF orientations', async () => {
  const base = decodeBase64(CMYK_ORIENTATION_1)
  const orientation1 = await exportCmykJpeg(withExifOrientation(base, 1))
  const orientation2 = await exportCmykJpeg(withExifOrientation(base, 2))
  for (const { text } of [orientation1, orientation2]) {
    expect(text).toContain('/ICCBased')
    expect(text).toContain('/Filter /FlateDecode')
    expect(text).not.toContain('/ColorSpace /DeviceCMYK')
    expect(text).not.toContain('/Filter /DCTDecode')
    expect(text).not.toContain('/Decode [1 0 1 0 1 0 1 0]')
  }
  // Uniform pixels only move by the EXIF direction: both PDFs must be byte-identical.
  expect(orientation1.pdf).toEqual(orientation2.pdf)
})
