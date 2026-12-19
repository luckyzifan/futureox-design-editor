import type { Editor } from '../../engine'
import { rasterizePdfFirstPagePng, validatePluginImageDataUrl } from '../../import-design-bytes'
import { prepareSketchDataSupplier } from '../../sketch-data'
import { bytesToBase64 } from '../../shared/encoding'
import { PluginApiError } from './errors'
import { imageContentId, imageMime, imageSize, dataUrlForImage } from './images'
import { PLUGIN_LIMITS, type ResolvedPluginHostLimits } from './limits'
import type { PluginLaunchMode } from './manifest'
import {
  parseSketchResourceReference, sketchResourcePath,
} from './sketch-resources'
import { runSketchProcess, type SketchProcessRequest, type SketchProcessRunner } from './sketch-process'

type HostSupportOptions = {
  editor: Editor
  mode: PluginLaunchMode
  command?: string
  sketchCompatibility: boolean
  sketchResources?: ReadonlyMap<string, Uint8Array>
  hostLimits: ResolvedPluginHostLimits
  commandCount: () => number
  apply: (fn: () => void) => void
  hasImage: (hash: string) => boolean
  putImage: (hash: string, mime: string, bytes: Uint8Array, base64: string) => void
  runSketchCommand?: SketchProcessRunner
}

export function parameterValues(value: Readonly<Record<string, string | boolean>> | null | undefined) {
  if (value == null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_value', 'Plugin parameters must be an object')
  const result: Record<string, string | boolean> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string' && typeof entry !== 'boolean')
      throw new PluginApiError('invalid_value', 'Plugin parameter values must be strings or booleans')
    result[key] = entry
  }
  return result
}

export function unpackHostBinaryMessage(value: unknown, depth = 0): unknown {
  if (depth > 32 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => unpackHostBinaryMessage(item, depth + 1))
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.length === 1 && keys[0] === '__futureox_u8__' && typeof rec.__futureox_u8__ === 'string') {
    const binary = atob(rec.__futureox_u8__)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  }
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    out[key] = unpackHostBinaryMessage(rec[key], depth + 1)
  }
  return out
}

function finiteText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value || value.length > max || /[\u0000-\u001f]/.test(value))
    throw new PluginApiError('invalid_value', `${label} is invalid`)
  return value
}

function processRequest(body: Record<string, unknown>): SketchProcessRequest {
  const file = finiteText(body.file, 'process file', 512)
  const args = Array.isArray(body.args) ? body.args.map(value => {
    if (typeof value !== 'string' || value.length > 4096) throw new PluginApiError('invalid_value', 'process argument is invalid')
    return value
  }) : []
  if (args.length > 128 || args.reduce((sum, arg) => sum + arg.length, 0) > 16_384)
    throw new PluginApiError('plugin_limit', 'Plugin process arguments exceed the host limit')
  const timeout = typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
    ? Math.max(100, Math.min(PLUGIN_LIMITS.runtimeMs, Math.floor(body.timeoutMs))) : undefined
  return {
    file, args,
    ...(typeof body.cwd === 'string' && body.cwd.length <= 512 ? { cwd: body.cwd } : {}),
    ...(timeout === undefined ? {} : { timeoutMs: timeout }),
    ...(typeof body.input === 'string' && body.input.length <= PLUGIN_LIMITS.payloadBytes ? { input: body.input } : {}),
    ...(typeof body.encoding === 'string' && body.encoding.length <= 40 ? { encoding: body.encoding } : {}),
  }
}

/** Host operations that bridge QuickJS Sketch shims to editor-owned resources,
 * package-bounded process execution, and isolated data-supplier transactions. */
export function createSketchHostSupport(options: HostSupportOptions) {
  let textSupplyStarted = false
  let textSupply: ReturnType<typeof prepareSketchDataSupplier> | undefined
  const pdfCache = new Map<string, Uint8Array>()

  function resourceBytes(raw: unknown): { name: string; bytes: Uint8Array } {
    const name = parseSketchResourceReference(raw)
    if (!name) throw new PluginApiError('invalid_value', 'Sketch resource name is invalid')
    const bytes = options.sketchResources?.get(name)
    if (!bytes) throw new PluginApiError('not_found', 'Sketch package resource is missing')
    return { name, bytes }
  }

  function imageResource(raw: unknown): { hash: string; mime: string; bytes: Uint8Array; base64: string } {
    const { name, bytes } = resourceBytes(raw)
    let imageBytes = bytes
    let mime = imageMime(bytes)
    if (mime === 'application/pdf' || /\.pdf$/i.test(name) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
      const cached = pdfCache.get(name)
      if (cached) imageBytes = cached
      else {
        try { imageBytes = rasterizePdfFirstPagePng(bytes, 512) }
        catch { throw new PluginApiError('unsupported_api', 'Sketch package PDF resource is invalid or unsupported') }
        if (pdfCache.size >= 8) pdfCache.clear()
        pdfCache.set(name, imageBytes)
      }
      mime = 'image/png'
    }
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp')
      throw new PluginApiError('unsupported_api', 'Sketch package resource is not a PNG, JPEG, WebP or PDF image')
    if (imageBytes.byteLength > options.hostLimits.imageBytes)
      throw new PluginApiError('plugin_limit', 'Sketch package image exceeds the plugin image limit')
    const base64 = bytesToBase64(imageBytes)
    validatePluginImageDataUrl(dataUrlForImage(mime, base64))
    const hash = imageContentId(imageBytes)
    if (!options.hasImage(hash)) options.putImage(hash, mime, imageBytes, base64)
    return { hash, mime, bytes: imageBytes, base64 }
  }

  function supplier(op: string, body: Record<string, unknown>) {
    if (!options.sketchCompatibility || options.mode !== 'default' || !options.command)
      throw new PluginApiError('unsupported_api', 'Start a local Sketch supplier command first')
    if (op === 'sketchTextSupplyPrepare') {
      if (textSupplyStarted) throw new PluginApiError('invalid_value', 'Only one Sketch supplier request is allowed per run')
      textSupplyStarted = true
      if (body.kind !== 'text' && body.kind !== 'image')
        throw new PluginApiError('invalid_value', 'Only text and package raster suppliers are supported')
      const cached = new Map<string, string>()
      let admittedPixels = 0
      textSupply = prepareSketchDataSupplier(options.editor, body.kind, raw => {
        const name = parseSketchResourceReference(raw)
        if (!name) throw new PluginApiError('invalid_value', 'Sketch supplier image reference is invalid')
        const existing = cached.get(name)
        if (existing) return existing
        const bytes = options.sketchResources?.get(name)
        if (!bytes) throw new PluginApiError('not_found', 'Sketch package resource is missing')
        const mime = imageMime(bytes)
        if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp')
          throw new PluginApiError('unsupported_api', 'Source must be a bundled PNG, JPEG or WebP')
        const { width, height } = imageSize(bytes, mime)
        const pixels = width * height
        if (!pixels || pixels > 1_048_576 || admittedPixels + pixels > 8_388_608)
          throw new PluginApiError('plugin_limit', 'Sketch supplier image exceeds its pixel budget')
        const url = dataUrlForImage(mime, bytesToBase64(bytes))
        validatePluginImageDataUrl(url)
        admittedPixels += pixels
        cached.set(name, url)
        return url
      })
      return textSupply.count
    }
    if (!textSupply || options.commandCount() > 0)
      throw new PluginApiError('invalid_value', 'No isolated Sketch supplier request is pending')
    const request = textSupply
    textSupply = undefined
    options.apply(() => request.apply(body.values))
    return null
  }

  return {
    handle(op: string, body: Record<string, unknown>): { handled: boolean; value?: unknown } {
      if (op === 'sketchTextSupplyPrepare' || op === 'sketchTextSupplyApply')
        return { handled: true, value: supplier(op, body) }
      if (op === 'sketchResourceUrl' || op === 'sketchResourceImage' || op === 'sketchResourceRead') {
        if (!options.sketchCompatibility)
          throw new PluginApiError('unsupported_api', 'Bundled resources are available to local Sketch plugins only')
        if (op === 'sketchResourceUrl') {
          const name = parseSketchResourceReference(body.name)
          return { handled: true, value: name && options.sketchResources?.has(name) ? sketchResourcePath(name) : null }
        }
        if (op === 'sketchResourceRead') {
          const { bytes } = resourceBytes(body.name)
          if (bytes.byteLength > options.hostLimits.imageBytes)
            throw new PluginApiError('plugin_limit', 'Sketch resource exceeds the plugin read limit')
          return { handled: true, value: { base64: bytesToBase64(bytes) } }
        }
        return { handled: true, value: { hash: imageResource(body.name).hash } }
      }
      if (op === 'sketchProcessExec') {
        if (!options.sketchCompatibility)
          throw new PluginApiError('unsupported_api', 'Process execution is available to local Sketch plugins only')
        const request = processRequest(body)
        const result = options.runSketchCommand
          ? options.runSketchCommand(request)
          : runSketchProcess(request, options.sketchResources)
        return { handled: true, value: result }
      }
      return { handled: false }
    },
  }
}
