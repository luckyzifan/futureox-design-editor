import type { DesignDocument } from './model'
import { isSketchDocumentLibraryDisabled } from './sketch-document-settings'
import { isSketchLibraryEnabled } from './sketch-library-registry'

export type ExternalLibraryRef = { id: string; name: string; source?: string }
export type SketchAssetCategory = 'symbols' | 'text' | 'layer' | 'color' | 'frames' | 'graphics'
export type SketchAssetOwner = { id: string; name: string }

function lower(value: unknown): string {
  return typeof value === 'string' ? value.toLowerCase() : ''
}

/** External libraries embedded by a `.sketch` document have no installed
 * `designSystem.libraries` record. Collect their identities from the preserved
 * foreign tables and node metadata so they remain filterable, listed and
 * disableable without inventing local assets or library records. */
export function embeddedSketchLibraries(doc: DesignDocument): ExternalLibraryRef[] {
  const found = new Map<string, string>()
  const add = (libraryID: unknown, name?: unknown) => {
    const id = lower(libraryID)
    if (!id) return
    const label = typeof name === 'string' && name.trim() ? name : found.get(id) ?? id
    if (!found.has(id) || label !== id) found.set(id, label)
  }
  const containers = doc.designSystem?.sketchContainers
  if (containers) {
    for (const table of ['foreignSymbols', 'foreignVariantSets'] as const) {
      const rows = containers[table]
      if (!Array.isArray(rows)) continue
      for (const row of rows as Array<Record<string, unknown>>) {
        if (!row || typeof row !== 'object') continue
        add(row.libraryID, row.sourceLibraryName)
      }
    }
    for (const table of ['foreignLayerStyles', 'foreignTextStyles', 'foreignSwatches'] as const) {
      const rows = containers[table]
      if (!Array.isArray(rows)) continue
      for (const row of rows as Array<Record<string, unknown>>) {
        if (!row || typeof row !== 'object') continue
        add(row.libraryID, row.sourceLibraryName)
      }
    }
    const unresolved = containers.foreignSymbolsUnresolved
    if (Array.isArray(unresolved)) for (const row of unresolved as Array<Record<string, unknown>>) {
      if (row && typeof row === 'object') add(row.libraryID, row.sourceLibraryName)
    }
  }
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  for (const node of Object.values(doc.nodes)) {
    const bindings = { ...(metadata?.[node.id]?.bindings ?? {}), ...(node.bindings ?? {}) }
    if (!Object.keys(bindings).length) continue
    const owner = bindings.sketchForeignLibraryID
    let name: unknown
    for (const key of ['sketchForeignSymbolRaw', 'sketchForeignVariantSetRaw']) {
      const raw = bindings[key]
      if (typeof raw !== 'string') continue
      try {
        const parsed = JSON.parse(raw) as { libraryID?: unknown; sourceLibraryName?: unknown }
        if (!owner || lower(parsed.libraryID) === lower(owner)) name = parsed.sourceLibraryName
      } catch (error) { void error }
    }
    add(owner, name)
  }
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

/** Name for an installed or embedded library, matched case-insensitively. */
export function sketchLibraryName(doc: DesignDocument, id: string): string {
  const wanted = lower(id)
  for (const [key, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
    if (key.toLowerCase() === wanted) return library.name || key
  }
  const embedded = embeddedSketchLibraries(doc)
  return embedded.find(library => library.id === wanted)?.name ?? id
}

export function allSketchLibraries(doc: DesignDocument): ExternalLibraryRef[] {
  const map = new Map<string, ExternalLibraryRef>()
  for (const [id, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
    const key = id.toLowerCase()
    map.set(key, { id: key, name: library.name || id, source: 'installed' })
  }
  for (const library of embeddedSketchLibraries(doc)) {
    if (!map.has(library.id)) map.set(library.id, { ...library, source: 'embedded' })
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

/** Disabled registry libraries do not contribute assets to insertion,
 * replacement, templates or the Assets view. Embedded-only libraries keep
 * their existing behavior. */
export function sketchLibraryDisabled(id: string): boolean {
  return !isSketchLibraryEnabled(id)
}

/** Registry-disabled and per-document-disabled libraries both hide their
 * assets from pickers and the Assets view. */
export function sketchLibraryDisabledForDocument(doc: DesignDocument, id: string): boolean {
  return sketchLibraryDisabled(id) || isSketchDocumentLibraryDisabled(doc, id)
}

/** Owning library for a Sketch symbol, including embedded foreign symbols
 * and retained/imported metadata. Returns the installed key verbatim. */
export function sketchSymbolLibraryOwner(doc: DesignDocument, id: string): string | undefined {
  for (const [libraryId, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
    if (library.componentIds.includes(id) || Object.values(library.nodeMap).includes(id)) return libraryId
  }
  const node = doc.nodes[id]
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  const raw = node?.bindings?.sketchForeignLibraryID ?? metadata?.[id]?.bindings?.sketchForeignLibraryID
  return typeof raw === 'string' && raw ? raw : undefined
}

export function sketchSymbolDisabled(doc: DesignDocument, id: string): boolean {
  const owner = sketchSymbolLibraryOwner(doc, id)
  return !!owner && sketchLibraryDisabledForDocument(doc, owner)
}

/** Owning library for any Sketch asset category, matched by installed
 * membership or source identity without relying on names. */
export function sketchAssetLibraryOwner(
  doc: DesignDocument,
  category: SketchAssetCategory,
  id: string,
): string | undefined {
  if (category === 'symbols' || category === 'frames' || category === 'graphics') {
    const symbols = sketchSymbolLibraryOwner(doc, id)
    if (symbols) return symbols
    const snapshot = doc.designSystem?.sketchContainers
    const tables = category === 'symbols'
      ? [snapshot?.foreignSymbols, snapshot?.foreignVariantSets, snapshot?.foreignSymbolsUnresolved]
      : []
    for (const rows of tables) {
      if (!Array.isArray(rows)) continue
      for (const row of rows as Array<Record<string, unknown>>) {
        if (!row || typeof row !== 'object') continue
        const symbolId = row.symbolID ?? row.do_objectID ??
          (row.originalMaster as { symbolID?: unknown } | undefined)?.symbolID
        if (symbolId === id && typeof row.libraryID === 'string' && row.libraryID) return row.libraryID
      }
    }
    return undefined
  }
  const slash = id.indexOf('/')
  if (slash > 0) return id.slice(0, slash)
  const system = doc.designSystem
  if (!system) return undefined
  if (category === 'text' || category === 'layer') {
    const installed = system.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
    if (installed?.[id]) return installed[id]
    const table = category === 'text' ? 'foreignTextStyles' : 'foreignLayerStyles'
    const rows = system.sketchContainers?.[table]
    if (Array.isArray(rows)) {
      const row = (rows as Array<Record<string, unknown>>).find(entry =>
        (entry?.localSharedStyle as { do_objectID?: string } | undefined)?.do_objectID === id)
      if (typeof row?.libraryID === 'string' && row.libraryID) return row.libraryID
    }
    return undefined
  }
  if (category === 'color') {
    const wires = system.sketchContainers?.sketchSwatchVariables as Record<string, string> | undefined
    const wire = (wires?.[id] ?? id).toUpperCase()
    const rows = system.sketchContainers?.foreignSwatches
    if (Array.isArray(rows)) {
      const row = (rows as Array<Record<string, unknown>>).find(entry => {
        const local = String((entry?.localSwatch as { do_objectID?: string } | undefined)?.do_objectID ?? '').toUpperCase()
        return local && (local === id.toUpperCase() || local === wire)
      })
      if (typeof row?.libraryID === 'string' && row.libraryID) return row.libraryID
    }
  }
  return undefined
}

export function sketchAssetDisabled(
  doc: DesignDocument,
  category: SketchAssetCategory,
  id: string,
): boolean {
  const owner = sketchAssetLibraryOwner(doc, category, id)
  return !!owner && sketchLibraryDisabledForDocument(doc, owner)
}

/** Stable owner for local, installed and embedded Sketch resources. Styles
 * and swatches may retain their original Sketch UUID instead of a namespaced
 * slash key, so the foreign tables and node bindings are authoritative. */
export function sketchAssetOwner(doc: DesignDocument, category: SketchAssetCategory, id: string): SketchAssetOwner | undefined {
  const system = doc.designSystem
  const own = (libId: string) => {
    const name = sketchLibraryName(doc, libId) || libId
    const installed = Object.entries(system?.libraries ?? {}).find(([key]) => key.toLowerCase() === libId.toLowerCase())
    return { id: installed ? installed[0] : libId.toLowerCase(), name }
  }
  const wanted = id.toLowerCase()
  const installedStyles = system?.sketchContainers?.sketchInstalledStyles as Record<string, string> | undefined
  for (const [libId, library] of Object.entries(system?.libraries ?? {})) {
    if (category === 'symbols' || category === 'frames' || category === 'graphics') {
      if (library.componentIds.includes(id) || Object.values(library.nodeMap).includes(id)) return own(libId)
    } else if (category === 'text' || category === 'layer') {
      if (wanted.startsWith(libId.toLowerCase() + '/') || installedStyles?.[id] === libId) return own(libId)
    } else if (category === 'color') {
      if (wanted.startsWith(libId.toLowerCase() + '/')) return own(libId)
    }
  }
  const containers = system?.sketchContainers
  let libraryID: unknown
  if (category === 'text' || category === 'layer') {
    const rows = containers?.[category === 'text' ? 'foreignTextStyles' : 'foreignLayerStyles']
    if (Array.isArray(rows)) {
      const row = (rows as Array<{ libraryID?: unknown; localSharedStyle?: { do_objectID?: string } }>).find(
        entry => entry?.localSharedStyle?.do_objectID === id,
      )
      libraryID = row?.libraryID
    }
  } else if (category === 'color') {
    const rows = containers?.foreignSwatches
    if (Array.isArray(rows)) {
      const wireMap = containers?.sketchSwatchVariables as Record<string, string> | undefined
      const wires = new Set<string>([id.toUpperCase()])
      const wire = wireMap?.[id]
      if (typeof wire === 'string') wires.add(wire.toUpperCase())
      const row = (rows as Array<{ libraryID?: unknown; localSwatch?: { do_objectID?: string } }>).find(entry => {
        const local = entry?.localSwatch?.do_objectID?.toUpperCase()
        return !!local && wires.has(local)
      })
      libraryID = row?.libraryID
    }
  }
  if (typeof libraryID !== 'string' || !libraryID) {
    const node = doc.nodes[id]
    const metadata = containers?.nodeMetadata as Record<string, { bindings?: Record<string, unknown> }> | undefined
    const marker = node?.bindings?.sketchForeignLibraryID ?? metadata?.[id]?.bindings?.sketchForeignLibraryID
    if (typeof marker === 'string' && marker) libraryID = marker
  }
  if (typeof libraryID === 'string' && libraryID) return own(libraryID)
  const slash = id.indexOf('/')
  if (slash > 0) {
    const prefix = id.slice(0, slash)
    if (/^[0-9a-f-]{36}$/i.test(prefix)) return own(prefix)
  }
  return undefined
}
