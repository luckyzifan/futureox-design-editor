import { verifyKernelImage } from '../../kernel/image-codecs'
import { bytesToBase64 } from '../../shared/encoding'
import { PluginApiError } from './errors'
import type { PluginImage } from './figma-paints'
import { dataUrlForImage, imageContentId, imageMime, imageSize } from './images'

type Resources = ReadonlyMap<string, Uint8Array> | undefined

export function supplierImage(resources: Resources, limit: number) {
  const cached = new Map<string, string>()
  let admittedPixels = 0
  return (token: string) => {
    const prefix = 'sketch-bundle-resource:'
    const name = token.startsWith(prefix) ? token.slice(prefix.length) : token
    const existing = cached.get(name)
    if (existing) return existing
    const bytes = resources?.get(name)
    if (!bytes) throw new PluginApiError('not_found', 'Sketch package resource is missing')
    if (bytes.byteLength > limit) throw new PluginApiError('plugin_limit', 'Sketch package image exceeds the plugin image limit')
    const mime = imageMime(bytes)
    if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp')
      throw new PluginApiError('unsupported_api', 'Source must be a bundled PNG, JPEG or WebP')
    const { width, height } = imageSize(bytes, mime)
    const pixels = width * height
    if (!pixels || pixels > 1_048_576 || admittedPixels + pixels > 8_388_608)
      throw new PluginApiError('plugin_limit', 'Sketch supplier image exceeds its pixel budget')
    const url = dataUrlForImage(mime, bytesToBase64(bytes))
    try {
      verifyKernelImage(url)
    } catch {
      throw new PluginApiError('invalid_value', 'Sketch package image could not be decoded')
    }
    admittedPixels += pixels
    cached.set(name, url)
    return url
  }
}

export function bundledResource(
  op: 'sketchResourceUrl' | 'sketchResourceImage', name: string, resources: Resources, limit: number,
  images: Map<string, PluginImage>, imageUrls: Map<string, string>,
) {
  const bytes = resources?.get(name)
  if (op === 'sketchResourceUrl') return bytes ? 'sketch-bundle-resource:' + name : null
  if (!bytes) throw new PluginApiError('not_found', 'Sketch package resource is missing')
  if (bytes.byteLength > limit) throw new PluginApiError('plugin_limit', 'Sketch package image exceeds the plugin image limit')
  const mime = imageMime(bytes)
  if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp')
    throw new PluginApiError('unsupported_api', 'Sketch bundle can place PNG, JPEG and WebP resources; PDF resource placement is unavailable')
  const hash = imageContentId(bytes)
  if (!images.has(hash)) {
    const base64 = bytesToBase64(bytes)
    images.set(hash, { mime, bytes, base64 })
    imageUrls.set(dataUrlForImage(mime, base64), hash)
  }
  return { hash }
}
