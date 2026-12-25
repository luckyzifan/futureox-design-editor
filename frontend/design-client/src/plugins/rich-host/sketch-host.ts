import { nudgePreference } from '../../nudge-preference'
import { localSketchSmallPng, localSketchSmallTiff } from './sketch-small-tiff'
import type { Editor } from '../../engine'
import { uid, type DesignDocument, type RulerGuide } from '../../model'
import { rasterizePdfFirstPagePng } from '../../pdf-first-page-png'
import { validatePluginImageDataUrl } from '../../import-design-bytes'
import { prepareSketchDataSupplier } from '../../sketch-data'
import { bytesToBase64 } from '../../shared/encoding'
import { PluginApiError } from './errors'
import { imageContentId, imageMime, imageSize, dataUrlForImage } from './images'
import { PLUGIN_LIMITS, type ResolvedPluginHostLimits } from './limits'
import type { PluginLaunchMode } from './manifest'
import {
  parseSketchResourceReference, sketchResourcePath,
} from './sketch-resources'
import {
  resolveSketchBundleFilePath, SKETCH_BUNDLE_FILE_READ_MAX_BYTES,
} from './sketch-bundle-files'
import type { SketchProcessRequest, SketchProcessRunner } from './sketch-process'
import { handleSketch2026HostOp } from './sketch-2026-host'

type HostSupportOptions = {
  editor: Editor
  stagedDocument: () => DesignDocument
  mode: PluginLaunchMode
  command?: string
  sketchCompatibility: boolean
  sketchResources?: ReadonlyMap<string, Uint8Array>
  sketchBundleFiles?: ReadonlyMap<string, Uint8Array>
  hostLimits: ResolvedPluginHostLimits
  commandCount: () => number
  apply: (fn: () => void) => void
  hasImage: (hash: string) => boolean
  putImage: (hash: string, mime: string, bytes: Uint8Array, base64: string) => void
  runSketchCommand?: SketchProcessRunner
  // Bounded kernel-op bridge for the legacy Sketch ruler host op (#5773).
  sessionBridge: {
    document: () => DesignDocument
    requireDesignWrite: () => void
    flushQueued: () => void
    execute: (method: string, params: Record<string, unknown>, mutate: boolean) => unknown
  }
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

  // Bounded legacy Sketch ruler bridge (#5773): read or mutate the guide list
  // of one page, frame or section owner. Guides ride the same
  // page.update/node.update kernel operations as the figma page.guides setter,
  // so they stay undoable, atomic, schema-validated and persist in the FD
  // cold-open bytes. Sketch's verticalRulerData stores horizontal guide lines
  // (FD axis 'y'); horizontalRulerData stores vertical guide lines (FD axis 'x').
  function guidesChange(body: Record<string, unknown>): unknown {
    const { document, requireDesignWrite, flushQueued, execute } = options.sessionBridge
    if (typeof body.ownerId !== 'string' || !body.ownerId || body.ownerId.length > 80 || /[\u0000-\u001f]/.test(body.ownerId))
      throw new PluginApiError('invalid_value', 'sketchGuidesChange ownerId is invalid')
    const ownerId = body.ownerId
    const axis = body.axis === 'x' || body.axis === 'y' ? body.axis : null
    if (!axis) throw new PluginApiError('invalid_value', 'sketchGuidesChange axis must be x or y')
    const action = body.action
    const readOwnerGuides = (): RulerGuide[] => {
      const doc = document()
      const page = doc.pages.find(p => p.id === ownerId)
      if (page) return page.guides ?? []
      const node = doc.nodes[ownerId]
      if (!node) throw new PluginApiError('not_found', 'Sketch ruler owner does not exist')
      return node.guides ?? []
    }
    if (action === 'count' || action === 'list') {
      const positions = readOwnerGuides().filter(g => g.axis === axis).map(g => g.position)
      return action === 'count' ? { count: positions.length } : { positions }
    }
    requireDesignWrite()
    if (action !== 'add' && action !== 'removeAt')
      throw new PluginApiError('invalid_value', 'sketchGuidesChange action must be add, removeAt, count or list')
    const node = document().nodes[ownerId]
    if (node && node.kind !== 'frame' && node.kind !== 'section')
      throw new PluginApiError('unsupported_api', 'Sketch ruler guides require a page, frame or section owner')
    const existing = readOwnerGuides()
    let guides: RulerGuide[]
    if (action === 'add') {
      if (existing.length >= 1000) throw new PluginApiError('plugin_limit', 'Sketch ruler owner already holds 1000 guides')
      const position = typeof body.position === 'number' && Number.isFinite(body.position) && Math.abs(body.position) <= 1e7
        ? body.position : NaN
      if (Number.isNaN(position)) throw new PluginApiError('invalid_value', 'sketchGuidesChange position must be a finite number within ±1e7')
      guides = [...existing, { id: uid(), axis, position }]
    } else {
      const index = typeof body.index === 'number' && Number.isInteger(body.index) && body.index >= 0 ? body.index : -1
      const scoped = existing.filter(g => g.axis === axis)
      if (index < 0 || index >= scoped.length)
        throw new PluginApiError('invalid_value', 'sketchGuidesChange index is out of range for this ruler')
      const dropId = scoped[index].id
      guides = existing.filter(g => g.id !== dropId)
    }
    flushQueued()
    const ownerIsPage = document().pages.some(p => p.id === ownerId)
    if (ownerIsPage) execute('page.update', { id: ownerId, patch: { guides } }, true)
    else execute('node.update', { ids: [ownerId], patch: { guides } }, true)
    return { count: guides.filter(g => g.axis === axis).length }
  }

  return {
    handle(op: string, body: Record<string, unknown>): { handled: boolean; value?: unknown } {
      if (op === 'sketchGuidesChange') {
        if (!options.sketchCompatibility)
          throw new PluginApiError('unsupported_api', 'Sketch ruler guides are available to local Sketch plugins only')
        return { handled: true, value: guidesChange(body) }
      }
      if (op === 'sketchNudgeDefaults') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
        const nudge = nudgePreference.getSnapshot()
        return { handled: true, value: { nudgeDistanceSmall: nudge.small, nudgeDistanceBig: nudge.big, tryToFitToPixelBounds: options.editor.state.snapPixels } }
      }
      if (op === 'sketchSmallTiff' || op === 'sketchSmallPng') {
        if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch adapter')
        const id = finiteText(body.id, 'layer id', 80)
        const isPng = op === 'sketchSmallPng'
        const bytes = isPng ? localSketchSmallPng(options.stagedDocument(), id, body.scale) : localSketchSmallTiff(options.stagedDocument(), id, body.scale)
        // Keep the synchronous PNG under the panel message budget after base64 expansion.
        const byteLimit = isPng ? Math.min(options.hostLimits.imageBytes, 2_500_000) : options.hostLimits.imageBytes
        if (bytes.byteLength > byteLimit) throw new PluginApiError('plugin_limit', isPng ? 'Local PNG exceeds plugin byte limit' : 'Local TIFF exceeds plugin byte limit')
        return { handled: true, value: bytesToBase64(bytes) }
      }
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
      if (op === 'sketchBundleFileRead') {
        if (!options.sketchCompatibility)
          throw new PluginApiError('unsupported_api', 'Bundled Sketch files are available to local Sketch plugins only')
        const virtualPath = resolveSketchBundleFilePath(body.path)
        if (!virtualPath)
          throw new PluginApiError('invalid_value', 'Sketch bundle file path must stay within Contents/Sketch or Contents/Resources')
        const bytes = virtualPath.startsWith('Contents/Sketch/')
          ? options.sketchBundleFiles?.get(virtualPath)
          : options.sketchResources?.get(virtualPath.slice('Contents/Resources/'.length))
        if (!bytes) throw new PluginApiError('not_found', 'Sketch bundle file does not exist')
        const maxBytes = Math.min(SKETCH_BUNDLE_FILE_READ_MAX_BYTES, options.hostLimits.imageBytes)
        if (bytes.byteLength > maxBytes)
          throw new PluginApiError('plugin_limit', 'Sketch bundle file exceeds the host read limit')
        return { handled: true, value: body.probe === true ? { exists: true } : { base64: bytesToBase64(bytes) } }
      }
      if (op === 'sketchProcessExec') {
        if (!options.sketchCompatibility)
          throw new PluginApiError('unsupported_api', 'Process execution is available to local Sketch plugins only')
        const request = processRequest(body)
        const name = parseSketchResourceReference(request.file)
        if (!name || !options.sketchResources?.has(name))
          throw new PluginApiError('process_denied', 'Only files bundled in Contents/Resources may be executed')
        if (!options.runSketchCommand)
          throw new PluginApiError('process_denied', 'Sketch process execution requires a host grant')
        const result = options.runSketchCommand(request)
        return { handled: true, value: result }
      }
      const compat2026 = handleSketch2026HostOp(op, body, {
        sketchCompatibility: options.sketchCompatibility,
        document: options.stagedDocument,
        pageId: () => options.editor.state.page,
        requireDesignWrite: options.sessionBridge.requireDesignWrite,
        flushQueued: options.sessionBridge.flushQueued,
        execute: options.sessionBridge.execute,
      })
      if (compat2026.handled) return { handled: true, value: compat2026.value }
      return { handled: false }
    },
  }
}
