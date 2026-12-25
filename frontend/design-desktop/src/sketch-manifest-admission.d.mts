export const SKETCH_MANIFEST_SCAN_BYTES: number
export const SKETCH_MANIFEST_INDEX_ENTRIES: number
export const SKETCH_MANIFEST_INDEX_BYTES: number
export const SKETCH_MANIFEST_ADMITTED_COMMANDS: number

export type SketchCommandSpec = {
  identifier: string
  name: string
  script: string
  handler: string
  setUp?: string
  tearDown?: string
  defaultRunHandler?: boolean
  actions?: Record<string, string>
  supplierActions?: Record<string, string>
}

export type SketchCommandIndex = {
  total: number
  commands: readonly SketchCommandSpec[]
  originalManifestBytes: number
  truncated: boolean
}

export type SketchManifestSubsetInfo = {
  total: number
  admitted: number
  omitted: number
  page: number | null
  pageSize: number
  pageCount: number | null
  admittedIdentifiers?: readonly string[]
  originalManifestBytes: number
  manifestBytes: number
  indexBytes?: number
}

export type SketchManifestParseResult =
  | { ok: true; parsed: {
      name: string
      id: string
      version: string
      commands: SketchCommandSpec[]
      selectionFinished?: SketchCommandSpec
      selectionActionOnly?: true
    } }
  | { ok: false; code: string; message: string; desktopMessage: string }

export type SketchManifestAdmissionResult =
  | {
      ok: true
      manifest: Record<string, unknown>
      manifestText: string
      manifestBytes: number
      index: SketchCommandIndex
      subset: SketchManifestSubsetInfo
    }
  | { ok: false; code: string; message: string; desktopMessage?: string }

export function isSketchManifestObject(raw: unknown, manifestPath?: string): boolean
export function parseSketchManifestValue(raw: unknown, options?: {
  maxRawCommands?: number
  desktopMessages?: boolean
}): SketchManifestParseResult
export function buildSketchManifestAdmission(raw: unknown, options?: {
  manifestPath?: string
  manifestBytes?: number
  scanBytes?: number
  maxCommands?: number
  maxIndexEntries?: number
  maxIndexBytes?: number
  originalManifestBytes?: number
  page?: number
  selection?: readonly string[]
  desktopMessages?: boolean
  resolveScript?: (script: string) => string | undefined | null
}): SketchManifestAdmissionResult
export function validateSketchCommandIndex(value: unknown):
  | { ok: true; value: SketchCommandIndex }
  | { ok: false; code: string; message: string }
export function validateSketchManifestSubset(value: unknown): {
  total: number
  admitted: number
  omitted: number
  page: number | null
  pageSize: number
  pageCount: number | null
  originalManifestBytes: number
  manifestBytes: number
} | null
