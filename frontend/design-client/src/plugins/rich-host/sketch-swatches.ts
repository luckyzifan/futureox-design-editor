import { variableValue } from '../../design-system'
import type { DesignDocument } from '../../model'
import { sketchLibraryRecords } from '../../sketch-library-registry'
import { hexToFigmaColor } from './colors'
import { figmaDocumentColorSpace } from './document-color-profile'
import { PluginApiError } from './errors'

export type SketchSwatchInfo = { id: string; name: string; color: string }
export type SketchSwatchWrite = { id: string; name?: string; mode?: string; color?: string }

function assertLocalSwatches(document: DesignDocument) {
  const system = document.designSystem
  const containers = system?.sketchContainers
  const foreign = containers?.foreignSwatches
  const installed = containers?.sketchInstalledStyles
  const mapped = containers?.sketchSwatchVariables
  if (Object.keys(system?.libraries ?? {}).length ||
      (foreign !== undefined && (!Array.isArray(foreign) || foreign.length)) ||
      (installed && typeof installed === 'object' && Object.keys(installed).length) ||
      Object.keys(system?.collections ?? {}).some(id => id.includes('/')) ||
      (mapped && typeof mapped === 'object' && Object.keys(mapped).some(id => id.includes('/'))) ||
      sketchLibraryRecords().some(record => record.enabled)) {
    throw new PluginApiError('unsupported_api', 'Sketch swatch traversal with external libraries is not supported')
  }
}

function sketchColorHex(document: DesignDocument, raw: string): string {
  const color = hexToFigmaColor(raw, figmaDocumentColorSpace(document))
  const byte = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')
  return `#${byte(color.r)}${byte(color.g)}${byte(color.b)}${byte(color.a ?? 1)}`
}

/** Read-only bridge for local Sketch document color variables. External library
 * traversal is rejected instead of returning an empty or partial swatch list. */
export function readSketchSwatches(document: DesignDocument): SketchSwatchInfo[] {
  assertLocalSwatches(document)
  const system = document.designSystem
  if (!system) return []
  const infos: SketchSwatchInfo[] = []
  for (const [id, variable] of Object.entries(system.variables)) {
    if (variable.kind !== 'color') continue
    if (!Object.hasOwn(system.collections, variable.collection)) {
      throw new PluginApiError('unsupported_api', 'Sketch swatch variable has no local collection')
    }
    let resolved: string | number | boolean
    try {
      resolved = variableValue(system, id, system.activeModes)
    } catch {
      throw new PluginApiError('unsupported_api', 'Sketch swatch color could not be resolved')
    }
    if (typeof resolved !== 'string') {
      throw new PluginApiError('unsupported_api', 'Sketch swatch requires a color variable value')
    }
    infos.push({ id, name: variable.name, color: sketchColorHex(document, resolved) })
  }
  return infos.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

function sketchSwatchName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new PluginApiError('invalid_value', 'Sketch swatch name must be a non-empty string up to 512 characters')
  }
  return value
}

function sketchSwatchColor(value: unknown): string {
  if (typeof value !== 'string') {
    throw new PluginApiError('invalid_value', 'Sketch swatch color must be a color string')
  }
  const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim())
  if (!match) {
    throw new PluginApiError('invalid_value', 'Sketch swatch color must be a #RGB, #RGBA, #RRGGBB, or #RRGGBBAA hex string')
  }
  let hex = match[1].toLowerCase()
  if (hex.length === 3 || hex.length === 4) hex = hex.split('').map(channel => channel + channel).join('')
  const alpha = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) : 255
  if (alpha === 255) return `#${hex.slice(0, 6)}`
  const unit = (offset: number) => {
    const rounded = Math.round(Number.parseInt(hex.slice(offset, offset + 2), 16) / 255 * 1_000_000) / 1_000_000
    return String(rounded)
  }
  return `color(srgb ${unit(0)} ${unit(2)} ${unit(4)} / ${Math.round(alpha / 255 * 1_000_000) / 1_000_000})`
}

/** Validate a local Sketch swatch update and return the typed queued commands.
 * Multi-mode color writes fail closed because Sketch's swatch color is one
 * mode-independent value; renaming remains valid for every mode. */
export function sketchSwatchWrite(document: DesignDocument, body: Record<string, unknown>): SketchSwatchWrite {
  assertLocalSwatches(document)
  const id = body.id
  if (typeof id !== 'string' || !id || id.length > 128) {
    throw new PluginApiError('invalid_value', 'Sketch swatch id must be a non-empty string')
  }
  const system = document.designSystem
  const variable = system && Object.hasOwn(system.variables, id) ? system.variables[id] : undefined
  if (!system || !variable || variable.kind !== 'color' || !Object.hasOwn(system.collections, variable.collection)) {
    throw new PluginApiError('not_found', 'Sketch swatch does not exist')
  }
  const plan: SketchSwatchWrite = { id }
  if (Object.hasOwn(body, 'name')) plan.name = sketchSwatchName(body.name)
  if (Object.hasOwn(body, 'color')) {
    const modes = system.collections[variable.collection].modes
    if (modes.length !== 1) {
      throw new PluginApiError('unsupported_api', 'Sketch swatch color updates for multi-mode color variables are not supported')
    }
    plan.mode = modes[0]
    plan.color = sketchSwatchColor(body.color)
  }
  if (plan.name === undefined && plan.color === undefined) {
    throw new PluginApiError('invalid_value', 'Sketch swatch update requires name or color')
  }
  return plan
}
