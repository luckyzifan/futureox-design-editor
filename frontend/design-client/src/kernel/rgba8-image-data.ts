/** Build an ImageData for one complete RGBA8 tile. An ordinary ArrayBuffer
 * view is borrowed at its original byteOffset and length, so no pixels are
 * copied and the source buffer (including a WASM memory view) is not
 * detached. A SharedArrayBuffer keeps a private snapshot because another
 * thread could mutate it while the bitmap decodes. */
export function rgba8ImageData(bytes: Uint8Array, width: number, height: number): ImageData {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      bytes.byteLength !== width * height * 4)
    throw Error('Invalid RGBA8 image data')
  const data = bytes.buffer instanceof ArrayBuffer
    ? new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8ClampedArray(bytes)
  return new ImageData(data, width, height)
}
