import type { DesignDocument } from '../../model'
import { utf8ByteLength } from '../../shared/encoding'
import { PluginApiError, PluginPromptSuspend } from './errors'
import {
  SKETCH_PALETTE_MAX_BYTES,
  clearSketchPaletteColors,
  loadSketchPaletteColors,
  normalizeSketchPaletteColors,
  readSketchPaletteColors,
} from './sketch-palettes'
import type { PluginPaletteFileOutcome, PluginPaletteFileRequest } from './session-jobs'

type Context = {
  sketchCompatibility: boolean
  resolvedPaletteFiles: readonly PluginPaletteFileOutcome[]
  flushes: () => number
  irreversibleSideEffect: () => boolean
  requireDesignWrite: () => void
  flushQueued: () => void
  changePaletteDocument: <T>(label: string, change: (draft: DesignDocument) => T, returnValue?: boolean) => T | boolean
  stagedDocument: () => DesignDocument
}

/** Host-side Sketch local palette bridge: document swatch edits plus
 * host-granted file read/save requests. No filesystem path ever reaches JS. */
export function createSketchPaletteHostSupport(context: Context) {
  let replayCursor = 0
  let suspendedFile: PluginPaletteFileRequest | null = null

  function fileOp(op: 'sketchPaletteFileOpen' | 'sketchPaletteFileSave', body: Record<string, unknown>) {
    if (!context.sketchCompatibility)
      throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    let request: PluginPaletteFileRequest
    if (op === 'sketchPaletteFileOpen') {
      request = {
        kind: 'open', extension: 'sketchpalette', maxBytes: SKETCH_PALETTE_MAX_BYTES,
        acceptedExtensions: ['sketchpalette'] as const,
      }
    } else {
      if (typeof body.contents !== 'string')
        throw new PluginApiError('invalid_value', 'Sketch palette save contents must be text')
      const text = body.contents
      if (utf8ByteLength(text) > SKETCH_PALETTE_MAX_BYTES)
        throw new PluginApiError('plugin_limit', 'Sketch palette file exceeds the host limit')
      request = {
        kind: 'save', extension: 'sketchpalette', suggestedName: 'untitled.sketchpalette',
        text, maxBytes: SKETCH_PALETTE_MAX_BYTES, acceptedExtensions: ['sketchpalette'] as const,
      }
    }
    if (replayCursor < context.resolvedPaletteFiles.length) {
      const outcome = context.resolvedPaletteFiles[replayCursor]
      replayCursor += 1
      if (!outcome.ok) throw new PluginApiError(outcome.code, outcome.message)
      if (outcome.cancelled) return { cancelled: true }
      if (request.kind === 'open') {
        if (typeof outcome.name !== 'string' || !outcome.name || outcome.name.length > 260 ||
            typeof outcome.text !== 'string' || utf8ByteLength(outcome.text) > request.maxBytes)
          throw new PluginApiError('invalid_value', 'Sketch palette file grant result is invalid')
        return { cancelled: false, name: outcome.name, text: outcome.text }
      }
      return { cancelled: false, name: outcome.name || 'untitled.sketchpalette' }
    }
    if (context.flushes() === 0 && !context.irreversibleSideEffect() && context.resolvedPaletteFiles.length < 4) {
      suspendedFile = request
      throw new PluginPromptSuspend()
    }
    throw new PluginApiError('unsupported_api', 'Sketch palette file access requires a host-owned file grant before mutations commit')
  }

  function documentOp(op: 'sketchPaletteRead' | 'sketchPaletteLoad' | 'sketchPaletteClear', body: Record<string, unknown>) {
    if (!context.sketchCompatibility)
      throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    if (op === 'sketchPaletteRead') return readSketchPaletteColors(context.stagedDocument())
    context.requireDesignWrite()
    context.flushQueued()
    if (op === 'sketchPaletteLoad') {
      const colors = normalizeSketchPaletteColors(body.colors)
      if (!colors.length) return { loaded: 0 }
      const loaded = context.changePaletteDocument('Load Sketch Palette', draft => loadSketchPaletteColors(draft, colors))
      return { loaded }
    }
    let removed = 0
    const changed = context.changePaletteDocument('Clear Sketch Palette', draft => { removed = clearSketchPaletteColors(draft) }, true)
    return { removed, changed }
  }

  return {
    handle(op: string, body: Record<string, unknown>): { handled: boolean; value?: unknown } {
      if (op === 'sketchPaletteFileOpen' || op === 'sketchPaletteFileSave') {
        return { handled: true, value: fileOp(op, body) }
      }
      if (op === 'sketchPaletteRead' || op === 'sketchPaletteLoad' || op === 'sketchPaletteClear') {
        return { handled: true, value: documentOp(op, body) }
      }
      return { handled: false }
    },
    hasSuspended: () => suspendedFile !== null,
    takeSuspended: () => {
      const request = suspendedFile
      suspendedFile = null
      return request
    },
    release() {
      replayCursor = 0
      suspendedFile = null
    },
  }
}
