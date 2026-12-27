import { validColor } from '../../color'
import { variableValue } from '../../design-system'
import { createSketchSwatch, SKETCH_COLORS_COLLECTION } from '../../sketch-swatch'
import type { DesignDocument } from '../../model'
import { deleteVariable, variableReferences } from '../../variable-editing'
import { PluginApiError } from './errors'

export const SKETCH_PALETTES_MANIFEST_ID = 'com.andrewfiorillo.sketch.sketch-palettes'
export const SKETCH_PALETTE_EXTENSION = 'sketchpalette'
export const SKETCH_PALETTE_MAX_BYTES = 512 * 1024
export const SKETCH_PALETTE_MAX_COLORS = 1024
export const SKETCH_PALETTE_MAX_NAME_CHARS = 120

export type SketchPaletteColor = {
  name: string | null
  red: number
  green: number
  blue: number
  alpha: number
}

/**
 * Host-owned, bounded local-color compatibility for Sketch Palettes 2.22
 * (#5548). The upstream package is CocoaScript + AppKit and also contains an
 * upstream syntax typo, so its known pinned controller is replaced in-memory
 * with this restricted JavaScript adapter; package files on disk stay intact.
 * Only document-local flat color swatches are supported. Gradients, pattern
 * fills, global presets and arbitrary Cocoa/file APIs fail closed.
 */
export const ADAPTED_SKETCH_PALETTES_SCRIPT = `'use strict';
var palette = require('futureox/palette');
var UI = require('sketch/ui');

function finiteUnit(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error('invalid_value: Sketch palette ' + label + ' must be a number from 0 to 1');
  }
  return value;
}

function parseHexColor(raw) {
  var text = String(raw).trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(text)) {
    return {
      red: parseInt(text[0] + text[0], 16) / 255,
      green: parseInt(text[1] + text[1], 16) / 255,
      blue: parseInt(text[2] + text[2], 16) / 255,
      alpha: 1
    };
  }
  if (/^[0-9a-fA-F]{4}$/.test(text)) {
    return {
      red: parseInt(text[0] + text[0], 16) / 255,
      green: parseInt(text[1] + text[1], 16) / 255,
      blue: parseInt(text[2] + text[2], 16) / 255,
      alpha: parseInt(text[3] + text[3], 16) / 255
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(text)) {
    return {
      red: parseInt(text.slice(0, 2), 16) / 255,
      green: parseInt(text.slice(2, 4), 16) / 255,
      blue: parseInt(text.slice(4, 6), 16) / 255,
      alpha: 1
    };
  }
  if (/^[0-9a-fA-F]{8}$/.test(text)) {
    return {
      red: parseInt(text.slice(0, 2), 16) / 255,
      green: parseInt(text.slice(2, 4), 16) / 255,
      blue: parseInt(text.slice(4, 6), 16) / 255,
      alpha: parseInt(text.slice(6, 8), 16) / 255
    };
  }
  throw new Error('invalid_value: Sketch palette hex color is invalid');
}

function normalizeColorName(raw, index) {
  if (raw === null || raw === undefined || raw === '') return 'Color ' + (index + 1);
  if (typeof raw !== 'string') throw new Error('invalid_value: Sketch palette color name must be a string or null');
  for (var ci = 0; ci < raw.length; ci++) {
    var code = raw.charCodeAt(ci);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      throw new Error('invalid_value: Sketch palette color name contains control characters');
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      var next = ci + 1 < raw.length ? raw.charCodeAt(ci + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) throw new Error('invalid_value: Sketch palette color name contains invalid Unicode');
      ci++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error('invalid_value: Sketch palette color name contains invalid Unicode');
    }
  }
  var name = raw.trim();
  if (!name) return 'Color ' + (index + 1);
  if (name.length > ${SKETCH_PALETTE_MAX_NAME_CHARS}) {
    throw new Error('invalid_value: Sketch palette color name is too long');
  }
  return name;
}

function parsePaletteColor(entry, index) {
  if (typeof entry === 'string') {
    var parsed = parseHexColor(entry);
    return { name: 'Color ' + (index + 1), red: parsed.red, green: parsed.green, blue: parsed.blue, alpha: parsed.alpha };
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('invalid_value: Sketch palette color entry is invalid');
  }
  var alpha = entry.alpha === undefined || entry.alpha === null ? 1 : finiteUnit(entry.alpha, 'alpha');
  return {
    name: normalizeColorName(entry.name, index),
    red: finiteUnit(entry.red, 'red'),
    green: finiteUnit(entry.green, 'green'),
    blue: finiteUnit(entry.blue, 'blue'),
    alpha: alpha
  };
}

function normalizePalette(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('invalid_value: Sketch palette root must be an object');
  }
  var compatible = document.compatibleVersion;
  if (compatible !== undefined && compatible !== null && compatible !== '') {
    var version;
    if (typeof compatible === 'number') {
      version = compatible;
    } else if (typeof compatible === 'string') {
      if (!/^\\d+(?:\\.\\d+)?$/.test(compatible)) {
        throw new Error('invalid_value: Sketch palette compatibleVersion is invalid');
      }
      version = Number(compatible);
    } else {
      throw new Error('invalid_value: Sketch palette compatibleVersion is invalid');
    }
    if (!Number.isFinite(version) || version <= 0) {
      throw new Error('invalid_value: Sketch palette compatibleVersion is invalid');
    }
    if (version > 2.22 + 1e-9) {
      throw new Error('unsupported_api: Sketch palette requires a newer Sketch Palettes version than 2.22');
    }
  }
  var gradients = document.gradients === undefined ? [] : document.gradients;
  if (!Array.isArray(gradients)) throw new Error('invalid_value: Sketch palette gradients must be an array');
  if (gradients.length > 0) {
    throw new Error('unsupported_api: Sketch Palettes local adapter supports flat colors only; gradients are not supported');
  }
  var images = document.images === undefined ? [] : document.images;
  if (!Array.isArray(images)) throw new Error('invalid_value: Sketch palette images must be an array');
  if (images.length > 0) {
    throw new Error('unsupported_api: Sketch Palettes local adapter supports flat colors only; pattern fills are not supported');
  }
  var rawColors = document.colors === undefined ? [] : document.colors;
  if (!Array.isArray(rawColors)) throw new Error('invalid_value: Sketch palette colors must be an array');
  if (rawColors.length > ${SKETCH_PALETTE_MAX_COLORS}) {
    throw new Error('plugin_limit: Sketch palette contains too many colors');
  }
  var colors = [];
  for (var i = 0; i < rawColors.length; i++) colors.push(parsePaletteColor(rawColors[i], i));
  return colors;
}

function loadPalette(context) {
  var file = palette.openFile();
  if (!file || file.cancelled) return;
  var contents;
  try { contents = JSON.parse(String(file.text)); }
  catch (error) { throw new Error('invalid_value: Sketch palette file is not valid JSON'); }
  palette.addDocumentColors(normalizePalette(contents));
}

function savePalette(context) {
  var colors = palette.readDocumentColors();
  if (!colors || colors.length === 0) {
    if (context && context.document && typeof context.document.showMessage === 'function') {
      context.document.showMessage('No presets available!');
    }
    return;
  }
  var version = context && context.plugin && typeof context.plugin.version === 'function'
    ? String(context.plugin.version())
    : '2.22';
  var entries = [];
  for (var i = 0; i < colors.length; i++) {
    var item = colors[i];
    entries.push({
      name: item.name === null || item.name === undefined || item.name === '' ? null : String(item.name),
      red: item.red,
      green: item.green,
      blue: item.blue,
      alpha: item.alpha
    });
  }
  palette.saveFile(JSON.stringify({
    compatibleVersion: '2.0',
    pluginVersion: version,
    colors: entries,
    gradients: [],
    images: []
  }));
}

function confirmClear() {
  var failure = null;
  var decision = null;
  UI.getInputFromUser('Clear Palette', {
    type: UI.INPUT_TYPE.selection,
    possibleValues: ['Clear', 'Cancel'],
    initialValue: 'Clear',
    confirmLabel: 'Clear',
    cancelLabel: 'Cancel'
  }, function (error, value) {
    if (error) { failure = error; return; }
    decision = value;
  });
  if (failure) {
    var text = String(failure && failure.message || failure);
    if (text.indexOf('user_cancelled') >= 0) return false;
    throw failure;
  }
  return decision === 'Clear';
}

function clearPalette(context) {
  if (!confirmClear()) return;
  palette.clearDocumentColors();
}

module.exports = {
  loadPalette: loadPalette,
  savePalette: savePalette,
  clearPalette: clearPalette
};
`

/** Detect the exact upstream 2.22 controller shape before adapting it. */
export function isOriginalSketchPalettesScript(source: string): boolean {
  if (typeof source !== 'string' || source.length < 1000 || source.length > 64 * 1024) return false
  return source.includes('@import "util.js";') &&
    source.includes('function savePalette(context)') &&
    source.includes('function loadPalette(context)') &&
    source.includes('function clearPalette(context)') &&
    source.includes('MSPersistentAssetCollection.sharedGlobalAssets()') &&
    source.includes('NSString.stringWithContentsOfFile(filePath)') &&
    source.includes('file.writeToFile_atomically_encoding_error(')
}

export function isOriginalSketchPalettesUtil(source: string): boolean {
  if (typeof source !== 'string' || source.length < 200 || source.length > 16 * 1024) return false
  return source.includes('function createLabel(frame, size, bold, text)') &&
    source.includes('function createSelect(frame, items)') &&
    source.includes('function createCheckbox(frame, name, value, onstate, enabled)')
}

const ORIGINAL_SKETCH_PALETTES_COMMANDS = new Set(['loadPalette', 'savePalette', 'clearPalette'])

export function isOriginalSketchPalettesManifest(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>
  if (obj.identifier !== SKETCH_PALETTES_MANIFEST_ID) return false
  if (!Array.isArray(obj.commands) || obj.commands.length !== ORIGINAL_SKETCH_PALETTES_COMMANDS.size) return false
  const ids = new Set<string>()
  for (const item of obj.commands) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const entry = item as Record<string, unknown>
    if (typeof entry.identifier !== 'string' || !ORIGINAL_SKETCH_PALETTES_COMMANDS.has(entry.identifier)) return false
    if (ids.has(entry.identifier)) return false
    ids.add(entry.identifier)
  }
  return ids.size === ORIGINAL_SKETCH_PALETTES_COMMANDS.size
}

/** Replace only the exact pinned upstream scripts; all other packages stay unchanged. */
export function adaptOriginalSketchPalettesFiles(
  manifestRaw: unknown,
  scriptFiles: ReadonlyMap<string, string>,
): Map<string, string> | null {
  if (!isOriginalSketchPalettesManifest(manifestRaw)) return null
  const main = scriptFiles.get('sketchPalettes.js')
  if (!main || !isOriginalSketchPalettesScript(main)) return null
  const next = new Map(scriptFiles)
  next.set('sketchPalettes.js', ADAPTED_SKETCH_PALETTES_SCRIPT)
  const util = scriptFiles.get('util.js')
  if (util && isOriginalSketchPalettesUtil(util)) next.set('util.js', "'use strict';\n")
  return next
}

function finiteUnit(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new PluginApiError('invalid_value', `Sketch palette ${label} must be a number from 0 to 1`)
  }
  return value
}

const UNSAFE_PALETTE_NAME_RE = /[\u0000-\u001f\u007f-\u009f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

export function normalizeSketchPaletteColors(raw: unknown): SketchPaletteColor[] {
  if (!Array.isArray(raw)) throw new PluginApiError('invalid_value', 'Sketch palette colors must be an array')
  if (raw.length > SKETCH_PALETTE_MAX_COLORS) throw new PluginApiError('plugin_limit', 'Sketch palette contains too many colors')
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new PluginApiError('invalid_value', `Sketch palette color ${index + 1} is invalid`)
    }
    const entry = item as Record<string, unknown>
    for (const key of Object.keys(entry)) {
      if (!['name', 'red', 'green', 'blue', 'alpha'].includes(key)) {
        throw new PluginApiError('invalid_value', `Sketch palette color ${index + 1} has an unsupported field`)
      }
    }
    let name: string | null = null
    if (entry.name !== null && entry.name !== undefined && entry.name !== '') {
      if (typeof entry.name !== 'string') throw new PluginApiError('invalid_value', 'Sketch palette color name must be a string or null')
      if (UNSAFE_PALETTE_NAME_RE.test(entry.name)) {
        throw new PluginApiError('invalid_value', 'Sketch palette color name contains control characters or invalid Unicode')
      }
      const trimmed = entry.name.trim()
      if (!trimmed) name = null
      else if (trimmed.length > SKETCH_PALETTE_MAX_NAME_CHARS) throw new PluginApiError('invalid_value', 'Sketch palette color name is too long')
      else name = trimmed
    }
    return {
      name,
      red: finiteUnit(entry.red, 'red'),
      green: finiteUnit(entry.green, 'green'),
      blue: finiteUnit(entry.blue, 'blue'),
      alpha: entry.alpha === undefined || entry.alpha === null ? 1 : finiteUnit(entry.alpha, 'alpha'),
    }
  })
}

function formatPaletteColor(color: SketchPaletteColor): string {
  if (color.alpha === 1) {
    const channels = [color.red, color.green, color.blue].map(value => {
      const byte = Math.round(value * 255)
      return Math.abs(byte / 255 - value) <= 1e-9 ? byte : null
    })
    if (channels.every((value): value is number => value !== null)) {
      return '#' + channels.map(value => value.toString(16).padStart(2, '0')).join('')
    }
  }
  const alpha = color.alpha === 1 ? '' : ' / ' + String(color.alpha)
  return `color(srgb ${String(color.red)} ${String(color.green)} ${String(color.blue)}${alpha})`
}

function parsePaletteColorString(value: string): Omit<SketchPaletteColor, 'name'> | null {
  const text = value.trim()
  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text)
  if (hex3) {
    return {
      red: parseInt(hex3[1] + hex3[1], 16) / 255,
      green: parseInt(hex3[2] + hex3[2], 16) / 255,
      blue: parseInt(hex3[3] + hex3[3], 16) / 255,
      alpha: 1,
    }
  }
  const hex4 = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text)
  if (hex4) {
    return {
      red: parseInt(hex4[1] + hex4[1], 16) / 255,
      green: parseInt(hex4[2] + hex4[2], 16) / 255,
      blue: parseInt(hex4[3] + hex4[3], 16) / 255,
      alpha: parseInt(hex4[4] + hex4[4], 16) / 255,
    }
  }
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text)
  if (hex6) {
    return {
      red: parseInt(hex6[1], 16) / 255,
      green: parseInt(hex6[2], 16) / 255,
      blue: parseInt(hex6[3], 16) / 255,
      alpha: 1,
    }
  }
  const hex8 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text)
  if (hex8) {
    return {
      red: parseInt(hex8[1], 16) / 255,
      green: parseInt(hex8[2], 16) / 255,
      blue: parseInt(hex8[3], 16) / 255,
      alpha: parseInt(hex8[4], 16) / 255,
    }
  }
  const match = /^color\(\s*srgb\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:\s*\/\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?))?\s*\)$/i.exec(text)
  if (!match) return null
  const red = Number(match[1])
  const green = Number(match[2])
  const blue = Number(match[3])
  const alpha = match[4] === undefined ? 1 : Number(match[4])
  if (![red, green, blue, alpha].every(Number.isFinite)) return null
  if (red < 0 || red > 1 || green < 0 || green > 1 || blue < 0 || blue > 1 || alpha < 0 || alpha > 1) return null
  return { red, green, blue, alpha }
}

/** Read only local document flat color swatches in stable document order. */
export function readSketchPaletteColors(document: DesignDocument): SketchPaletteColor[] {
  const system = document.designSystem
  const collection = system?.collections?.[SKETCH_COLORS_COLLECTION]
  if (!system || !collection || !collection.modes.length) return []
  const active = system.activeModes?.[SKETCH_COLORS_COLLECTION]
  const mode = active && collection.modes.includes(active) ? active : collection.defaultMode
  const colors: SketchPaletteColor[] = []
  for (const [id, variable] of Object.entries(system.variables)) {
    if (variable.kind !== 'color' || variable.collection !== SKETCH_COLORS_COLLECTION) continue
    let raw: unknown
    try {
      raw = variableValue(system, id, { ...system.activeModes, [SKETCH_COLORS_COLLECTION]: mode })
    } catch {
      throw new PluginApiError('unsupported_api', 'Sketch palette save could not resolve a local color swatch')
    }
    if (typeof raw !== 'string') {
      throw new PluginApiError('unsupported_api', 'Sketch palette save supports local sRGB flat colors only')
    }
    const parsed = parsePaletteColorString(raw)
    if (!parsed) {
      throw new PluginApiError('unsupported_api', 'Sketch palette save supports local sRGB flat colors only; wide-gamut swatches are not supported')
    }
    colors.push({
      name: variable.name || null,
      ...parsed,
    })
  }
  return colors
}

/** Append local Sketch color swatches atomically. Empty input is a no-op. */
export function loadSketchPaletteColors(document: DesignDocument, rawColors: unknown): number {
  const colors = normalizeSketchPaletteColors(rawColors)
  if (!colors.length) return 0
  const existingCount = Object.values(document.designSystem?.variables ?? {})
    .filter(variable => variable.kind === 'color' && variable.collection === SKETCH_COLORS_COLLECTION)
    .length
  if (existingCount + colors.length > SKETCH_PALETTE_MAX_COLORS) {
    throw new PluginApiError('plugin_limit', 'Sketch palette exceeds maximum local color swatch limit')
  }
  const prepared = colors.map((color, index) => {
    const name = color.name ?? `Color ${index + 1}`
    const value = formatPaletteColor(color)
    if (!validColor(value, !!document.colorManagement)) {
      throw new PluginApiError('invalid_value', 'Sketch palette color is not valid for this document')
    }
    return { name, value }
  })
  const prevSystem = document.designSystem === undefined
    ? undefined
    : JSON.parse(JSON.stringify(document.designSystem)) as DesignDocument['designSystem']
  const prevSchemaVersion = document.schemaVersion
  try {
    for (const item of prepared) {
      createSketchSwatch(document, item.name, item.value)
    }
  } catch {
    if (prevSystem === undefined) delete document.designSystem
    else document.designSystem = prevSystem
    document.schemaVersion = prevSchemaVersion
    throw new PluginApiError('invalid_value', 'Sketch palette color could not be stored as a local swatch')
  }
  return prepared.length
}

function containsExactSwatchId(
  value: unknown,
  upperIds: ReadonlySet<string>,
  seen: Set<object>,
  depth = 0,
): boolean {
  if (depth > 32 || value === null || value === undefined) return false
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return false
    if (upperIds.has(trimmed.toUpperCase())) return true
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        return containsExactSwatchId(parsed, upperIds, seen, depth + 1)
      } catch {
        return false
      }
    }
    return false
  }
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    return value.some(item => containsExactSwatchId(item, upperIds, seen, depth + 1))
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (upperIds.has(key.toUpperCase())) return true
    if (containsExactSwatchId(entry, upperIds, seen, depth + 1)) return true
  }
  return false
}

/** Remove all local Sketch color swatches atomically. Referenced swatches fail closed before any mutation. */
export function clearSketchPaletteColors(document: DesignDocument): number {
  const system = document.designSystem
  if (!system) return 0
  const ids = Object.entries(system.variables)
    .filter(([, variable]) => variable.kind === 'color' && variable.collection === SKETCH_COLORS_COLLECTION)
    .map(([id]) => id)
  if (!ids.length) return 0
  const tables = system.sketchContainers
  if (tables) {
    const upperIds = new Set(ids.map(id => id.toUpperCase()))
    for (const key of ['nodeMetadata', 'sharedStyleFidelity', 'foreignLayerStyles', 'foreignTextStyles', 'foreignSymbols']) {
      if (!tables[key]) continue
      if (containsExactSwatchId(tables[key], upperIds, new Set())) {
        throw new PluginApiError('unsupported_api', 'Clear Palette cannot remove local color swatches referenced by preserved Sketch metadata')
      }
    }
  }
  for (const id of ids) {
    if (variableReferences(document, id).length > 0) {
      throw new PluginApiError('unsupported_api', 'Clear Palette cannot remove local color swatches that are referenced by layers, styles, or prototypes')
    }
  }
  const prevSystem = JSON.parse(JSON.stringify(system)) as DesignDocument['designSystem']
  const prevSchemaVersion = document.schemaVersion
  try {
    for (const id of ids) {
      deleteVariable(document, id)
    }
  } catch {
    document.designSystem = prevSystem
    document.schemaVersion = prevSchemaVersion
    throw new PluginApiError('unsupported_api', 'Clear Palette cannot remove local color swatches that are referenced by layers, styles, or prototypes')
  }
  return ids.length
}
