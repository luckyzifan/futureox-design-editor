/** Shared local-only Make Kit data model (no cloud schema, no network IDs). */

export const MAKE_KIT_VERSION = 1 as const

export const MAKE_KIT_LIMITS = Object.freeze({
  maxKits: 24,
  maxKitFileBytes: 4 * 1024 * 1024,
  maxName: 120,
  maxDescription: 500,
  maxSpecs: 12,
  maxSpecChars: 120_000,
  maxSpecsTotalChars: 240_000,
  maxColors: 60,
  maxVariables: 120,
  maxStyles: 80,
  maxTypography: 40,
  maxLibraryComponents: 160,
  maxCodeComponents: 120,
  maxCodeFiles: 128,
  maxCodeFileBytes: 512 * 1024,
  maxCodeTotalBytes: 4 * 1024 * 1024,
  maxDependencies: 100,
  maxCodeConnectLinks: 200,
  maxContextChars: 24_000,
  maxAttachedKits: 4,
})

export type MakeKitColor = { name: string; value: string; count?: number }

export type MakeKitVariable = {
  name: string
  collection: string
  kind: string
  value: string
}

export type MakeKitStyleSummary = { name: string; kind: string }

export type MakeKitTypography = { fonts: string[]; sizes: number[] }

export type MakeKitLibraryComponent = {
  id: string
  name: string
  kind: string
  role: 'component' | 'component-set' | 'instance'
}

export type MakeKitLibrarySnapshot = {
  sourceDocumentName: string
  extractedAt: number
  colors: MakeKitColor[]
  variables: MakeKitVariable[]
  styles: MakeKitStyleSummary[]
  typography: MakeKitTypography
  components: MakeKitLibraryComponent[]
}

export type MakeKitSpec = {
  id: string
  title: string
  content: string
  tags: string[]
}

export type MakeKitCodeComponent = {
  name: string
  path: string
  kind: string
  exports: string[]
  props: string[]
  source?: string
}

export type MakeKitCodeConnectLink = {
  componentName: string
  path: string
  nodeId: string
  label: string
  source: string
  snippet?: string
}

export type MakeKitCodebaseSnapshot = {
  rootName: string
  packageName: string
  packageVersion: string
  dependencies: Array<{ name: string; version: string }>
  devDependencies: Array<{ name: string; version: string }>
  scripts: Array<{ name: string; command: string }>
  components: MakeKitCodeComponent[]
  tokens: Array<{ name: string; value: string; kind: 'color' | 'length' | 'font' | 'other'; files: string[] }>
  codeConnect: MakeKitCodeConnectLink[]
  filesScanned: number
  bytesScanned: number
  skipped: number
  truncated: boolean
}

export type MakeKit = {
  version: typeof MAKE_KIT_VERSION
  id: string
  name: string
  description: string
  enabled: boolean
  createdAt: number
  updatedAt: number
  library: MakeKitLibrarySnapshot
  specs: MakeKitSpec[]
  codebase: MakeKitCodebaseSnapshot | null
}

export type MakeKitSummary = {
  id: string
  name: string
  description: string
  enabled: boolean
  updatedAt: number
  library: { colors: number; variables: number; styles: number; components: number }
  specs: number
  codebase: { rootName: string; packageName: string; components: number; filesScanned: number; codeConnect: number } | null
}

export function emptyMakeKitLibrary(sourceDocumentName = ''): MakeKitLibrarySnapshot {
  return {
    sourceDocumentName,
    extractedAt: 0,
    colors: [],
    variables: [],
    styles: [],
    typography: { fonts: [], sizes: [] },
    components: [],
  }
}

export function summarizeMakeKit(kit: MakeKit): MakeKitSummary {
  return {
    id: kit.id,
    name: kit.name,
    description: kit.description,
    enabled: kit.enabled,
    updatedAt: kit.updatedAt,
    library: {
      colors: kit.library.colors.length,
      variables: kit.library.variables.length,
      styles: kit.library.styles.length,
      components: kit.library.components.length,
    },
    specs: kit.specs.length,
    codebase: kit.codebase ? {
      rootName: kit.codebase.rootName,
      packageName: kit.codebase.packageName,
      components: kit.codebase.components.length,
      filesScanned: kit.codebase.filesScanned,
      codeConnect: kit.codebase.codeConnect.length,
    } : null,
  }
}
