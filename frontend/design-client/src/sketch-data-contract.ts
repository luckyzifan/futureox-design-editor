import type { SketchDataset } from './sketch-data'
import { immutableDocument } from './immutable-document'
import { utf8ByteLength } from './shared/encoding'

export const SKETCH_DATA_CATALOG_BYTES = 64 * 1024 * 1024

const checkedCatalogs = new WeakSet<object>()
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const key = (value: unknown): value is string => typeof value === 'string' && value.length > 0 &&
  value.length <= 256 && !['__proto__', 'prototype', 'constructor'].includes(value)
const invalid = (): never => { throw new Error('Sketch Data 数据集或绑定无效') }
const builtinIds = new Set(['builtin-names', 'builtin-roles', 'builtin-cities', 'builtin-avatars', 'builtin-tile-patterns', 'builtin-team-json'])

export function validateSketchDataCatalog(input: unknown, schema: number): void {
  if (input === undefined) return
  if (!record(input) || Object.keys(input).length > 128) return invalid()
  if (schema < 38 && Object.keys(input).length) return invalid()
  if (checkedCatalogs.has(input)) return
  let bytes = 0
  const count = (value: unknown): value is string => {
    if (typeof value !== 'string' || value.length > SKETCH_DATA_CATALOG_BYTES - bytes) return false
    bytes += 16 + utf8ByteLength(value)
    return bytes <= SKETCH_DATA_CATALOG_BYTES
  }
  for (const [id, ds] of Object.entries(input)) {
    if (schema < 38 || !key(id) || id.startsWith('builtin-') || !record(ds) || ds.id !== id ||
      !Object.keys(ds).every(k => ['id','name','kind','items','fields','records'].includes(k)) ||
      typeof ds.name !== 'string' || !ds.name || utf8ByteLength(ds.name) > 1024 ||
      !['text', 'json', 'images'].includes(String(ds.kind)) || !Array.isArray(ds.items) ||
      !ds.items.length || ds.items.length > 5000 || !ds.items.every(count)) return invalid()
    if (ds.kind === 'images' && (ds.items.length > 128 || ds.items.some(s =>
      s.length > 32 + Math.ceil(8 * 1024 * 1024 / 3) * 4 || !/^data:image\/(png|jpeg|webp|gif|tiff);base64,[A-Za-z0-9+/]+={0,2}$/.test(s)))) return invalid()
    const fields = ds.fields === undefined ? [] : ds.fields
    const rows = ds.records === undefined ? [] : ds.records
    if (!Array.isArray(fields) || fields.length > 5000 || !fields.every(k => key(k) && count(k)) || !Array.isArray(rows) ||
      (!!rows.length !== !!fields.length) || (rows.length && (ds.kind !== 'json' || rows.length !== ds.items.length))) return invalid()
    const names = new Set(fields)
    if (names.size !== fields.length) return invalid()
    for (const row of rows) {
      if (!record(row) || !Object.keys(row).length ||
        !Object.entries(row).every(([k, v]) => names.has(k) && count(k) && count(v))) return invalid()
    }
  }
  if (immutableDocument(input)) checkedCatalogs.add(input)
}

export function validateSketchDataBinding(binding: unknown, catalog: Record<string, SketchDataset> | undefined, schema: number) {
  if (binding === undefined) return
  if (schema < 38 || !record(binding) || !Object.keys(binding).every(k => ['datasetId','cursor','order','field'].includes(k)) ||
    !key(binding.datasetId) || !(builtinIds.has(binding.datasetId) || Object.hasOwn(catalog ?? {}, binding.datasetId)) ||
    (binding.order !== 'sequential' && binding.order !== 'random') || !Number.isInteger(binding.cursor) ||
    Number(binding.cursor) < 0 || Number(binding.cursor) > 5000 || (binding.field !== undefined && !key(binding.field))) invalid()
}
