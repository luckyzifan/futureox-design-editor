import { stampKeys } from './components'
import { emptySystem, installLibrary, type LibraryPackage } from './design-system'
import type { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, stroke, validateDocument, type DesignDocument, type DesignNode } from './model'
import { isSketchDocumentLibraryDisabled } from './sketch-document-settings'
import { syncSketchSwatchTables } from './sketch-swatch'
import type { SketchLibraryRecord } from './sketch-library-registry'

export type BuiltinSketchLibraryPlatform = 'ios' | 'macos' | 'material'

export type BuiltinSketchLibrary = {
  id: string
  platform: BuiltinSketchLibraryPlatform
  name: string
  version: number
  package: LibraryPackage
}

function add(document: DesignDocument, parent: DesignNode | undefined, item: DesignNode) {
  document.nodes[item.id] = item
  ;(parent ? parent.children : document.pages[0].children).push(item.id)
  return item
}

function text(document: DesignDocument, parent: DesignNode, x: number, y: number, width: number, height: number, value: string, size: number, color: string, name: string, weight = 400) {
  const item = add(document, parent, node('text', x, y, width, height))
  item.name = name
  item.text = value
  item.fontSize = size
  item.textStyle = { ...defaultTextStyle(), weight }
  item.fills = [paint(color)]
  return item
}

function rect(document: DesignDocument, parent: DesignNode, x: number, y: number, width: number, height: number, color: string, name: string, radius = 0, border?: string) {
  const item = add(document, parent, node('rectangle', x, y, width, height))
  item.name = name
  item.fills = [paint(color)]
  item.strokes = border ? [stroke(border, 1)] : []
  item.radii = [radius, radius, radius, radius]
  return item
}

function circle(document: DesignDocument, parent: DesignNode, x: number, y: number, size: number, color: string, name: string) {
  const item = add(document, parent, node('ellipse', x, y, size, size))
  item.name = name
  item.fills = [paint(color)]
  item.strokes = []
  return item
}

function component(document: DesignDocument, name: string, x: number, y: number, width: number, height: number, fill: string, radius = 0, border?: string) {
  const item = add(document, undefined, node('frame', x, y, width, height))
  item.name = name
  item.component = { variants: {}, properties: {} }
  item.fills = fill ? [paint(fill)] : []
  item.strokes = border ? [stroke(border, 1)] : []
  item.radii = [radius, radius, radius, radius]
  item.clip = true
  item.blend = 'pass-through'
  return item
}

function template(document: DesignDocument, name: string, x: number, y: number, width: number, height: number, graphic: boolean, fill: string, radius = 0) {
  const item = add(document, undefined, node('frame', x, y, width, height))
  item.name = name
  item.sketchTemplate = true
  item.graphic = graphic
  item.fills = fill ? [paint(fill)] : []
  item.radii = [radius, radius, radius, radius]
  item.clip = true
  item.blend = 'pass-through'
  return item
}

type Palette = {
  accent: string
  accentDark: string
  surface: string
  surfaceDark: string
  ink: string
  inkDark: string
  muted: string
  mutedDark: string
  field: string
  line: string
}

function baseLibraryDocument(id: string, name: string, palette: Palette) {
  const document = blank(name)
  document.id = id
  document.schemaVersion = 38
  document.pages[0].name = 'Components'
  const system = (document.designSystem = emptySystem())
  system.collections.SketchColors = { name: 'Colors', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.SketchColors = 'Light'
  const colors: Array<[{ Light: string; Dark: string }, string]> = [
    [{ Light: palette.accent, Dark: palette.accentDark }, 'Brand/Accent'],
    [{ Light: palette.surface, Dark: palette.surfaceDark }, 'Surface/Card'],
    [{ Light: palette.ink, Dark: palette.inkDark }, 'Text/Primary'],
    [{ Light: palette.muted, Dark: palette.mutedDark }, 'Text/Secondary'],
  ]
  colors.forEach(([values, variableName], index) => {
    const variableId = `00000000-0000-4000-8000-${String(index + 101).padStart(12, '0')}`
    system.variables[variableId] = {
      name: variableName,
      collection: 'SketchColors',
      kind: 'color',
      values: { Light: values.Light, Dark: values.Dark },
    }
  })
  system.styles.title = { name: 'Type/Title', kind: 'text', value: { ...defaultTextStyle(), fontSize: 20, weight: 700 } }
  system.styles.body = { name: 'Type/Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 14 } }
  system.styles.surface = { name: 'Surface/Card', kind: 'paint', value: [paint(palette.surface)] }
  syncSketchSwatchTables(document)
  return { document, system }
}

function finalize(document: DesignDocument): DesignDocument {
  document.pages = [{ ...document.pages[0], children: [...document.pages[0].children] }]
  return validateDocument(document)
}

function packageOf(entry: BuiltinSketchLibrary): LibraryPackage {
  return { format: 'forma-library', id: entry.id, name: entry.name, version: entry.version, digest: entry.package.digest, document: entry.package.document }
}

function buildIosLibrary(): BuiltinSketchLibrary {
  const id = 'a10c0000-0000-4000-8000-000000000001'
  const name = 'iOS UI Kit'
  const palette: Palette = {
    accent: '#0a84ff', accentDark: '#409cff', surface: '#ffffff', surfaceDark: '#1c1c1e',
    ink: '#111827', inkDark: '#f5f5f7', muted: '#6b7280', mutedDark: '#a1a1aa', field: '#f2f2f7', line: '#d1d1d6',
  }
  const { document } = baseLibraryDocument(id, name, palette)
  const primary = component(document, 'Button/Primary', 0, 0, 160, 48, palette.accent, 12)
  text(document, primary, 0, 14, 160, 20, 'Continue', 15, '#ffffff', 'Label', 600)
  const secondary = component(document, 'Button/Secondary', 200, 0, 160, 48, palette.field, 12, palette.line)
  text(document, secondary, 0, 14, 160, 20, 'Cancel', 15, palette.ink, 'Label', 600)
  const listRow = component(document, 'List Row', 0, 100, 342, 64, palette.surface, 12)
  circle(document, listRow, 14, 14, 36, palette.accent, 'Leading icon')
  text(document, listRow, 62, 12, 220, 20, 'List item title', 15, palette.ink, 'Title', 600)
  text(document, listRow, 62, 34, 220, 18, 'Supporting detail', 12, palette.muted, 'Subtitle')
  rect(document, listRow, 302, 26, 22, 12, palette.muted, 'Disclosure')
  const nav = component(document, 'Navigation Bar', 380, 100, 390, 88, palette.surface)
  text(document, nav, 20, 44, 240, 28, 'Large Title', 24, palette.ink, 'Title', 700)
  text(document, nav, 318, 48, 52, 20, 'Edit', 15, palette.accent, 'Action', 500)
  const screen = template(document, 'Screen/Home', 0, 220, 390, 844, false, palette.field)
  rect(document, screen, 20, 24, 350, 88, palette.surface, 'Header card', 20)
  text(document, screen, 44, 44, 220, 26, 'Good morning', 22, palette.ink, 'Greeting', 700)
  text(document, screen, 44, 76, 220, 18, 'Everything is up to date', 13, palette.muted, 'Status')
  rect(document, screen, 20, 132, 350, 156, palette.accent, 'Feature card', 24)
  text(document, screen, 44, 162, 240, 26, 'Your daily overview', 19, '#ffffff', 'Feature title', 600)
  rect(document, screen, 44, 222, 132, 40, '#ffffff', 'Primary action', 12)
  for (let index = 0; index < 3; index++) {
    rect(document, screen, 20, 316 + index * 88, 350, 72, palette.surface, `List row ${index + 1}`, 16)
    circle(document, screen, 38, 334 + index * 88, 36, index === 0 ? palette.accent : palette.field, `Row icon ${index + 1}`)
    text(document, screen, 88, 330 + index * 88, 220, 20, `Item ${index + 1}`, 15, palette.ink, 'Title', 600)
    text(document, screen, 88, 352 + index * 88, 220, 18, 'Secondary line', 12, palette.muted, 'Detail')
  }
  const icon = template(document, 'Icon/App', 430, 220, 64, 64, true, palette.accent, 16)
  circle(document, icon, 16, 16, 32, '#ffffff', 'Glyph')
  rect(document, icon, 26, 26, 12, 12, palette.accent, 'Glyph cutout', 3)
  const doc = finalize(document)
  return {
    id, platform: 'ios', name, version: 1,
    package: { format: 'forma-library', id, name, version: 1, digest: 'builtin-ios-ui-kit-v1', document: doc },
  }
}

function buildMacosLibrary(): BuiltinSketchLibrary {
  const id = 'a10c0000-0000-4000-8000-000000000002'
  const name = 'macOS UI Kit'
  const palette: Palette = {
    accent: '#007aff', accentDark: '#4da3ff', surface: '#ffffff', surfaceDark: '#2c2c2e',
    ink: '#1d1d1f', inkDark: '#f5f5f7', muted: '#6e6e73', mutedDark: '#a1a1a6', field: '#f5f5f7', line: '#d2d2d7',
  }
  const { document } = baseLibraryDocument(id, name, palette)
  const push = component(document, 'Push Button', 0, 0, 120, 32, palette.accent, 7)
  text(document, push, 0, 7, 120, 18, 'Save', 13, '#ffffff', 'Label', 600)
  const toolbar = component(document, 'Toolbar Item', 160, 0, 44, 32, palette.field, 7, palette.line)
  circle(document, toolbar, 14, 8, 16, palette.accent, 'Toolbar glyph')
  const sidebar = component(document, 'Sidebar Row', 260, 0, 220, 36, palette.field, 8)
  circle(document, sidebar, 10, 10, 16, palette.accent, 'Sidebar icon')
  text(document, sidebar, 36, 8, 160, 20, 'Library', 13, palette.ink, 'Title', 500)
  const inspector = component(document, 'Inspector Section', 0, 90, 280, 160, palette.surface, 10, palette.line)
  text(document, inspector, 16, 14, 200, 20, 'Layout', 14, palette.ink, 'Section title', 700)
  rect(document, inspector, 16, 48, 248, 36, palette.field, 'Field', 6, palette.line)
  rect(document, inspector, 16, 96, 248, 36, palette.field, 'Field', 6, palette.line)
  const window = template(document, 'Window/Standard', 0, 300, 1440, 900, false, palette.surface)
  rect(document, window, 0, 0, 1440, 52, palette.field, 'Title bar', 0, palette.line)
  circle(document, window, 18, 18, 14, '#ff5f57', 'Close')
  circle(document, window, 40, 18, 14, '#febc2e', 'Minimize')
  circle(document, window, 62, 18, 14, '#28c840', 'Zoom')
  rect(document, window, 0, 52, 240, 848, palette.field, 'Sidebar surface', 0, palette.line)
  for (let index = 0; index < 6; index++) {
    rect(document, window, 16, 84 + index * 48, 208, 32, index === 0 ? '#e5f0ff' : palette.surface, `Sidebar link ${index + 1}`, 7)
    text(document, window, 32, 92 + index * 48, 180, 18, `Section ${index + 1}`, 13, palette.ink, 'Link title')
  }
  rect(document, window, 272, 84, 560, 240, palette.surface, 'Content card', 12, palette.line)
  text(document, window, 296, 108, 380, 28, 'Project overview', 20, palette.ink, 'Content heading', 700)
  rect(document, window, 272, 348, 560, 420, palette.field, 'Content panel', 12, palette.line)
  rect(document, window, 864, 84, 544, 684, palette.surface, 'Inspector panel', 12, palette.line)
  const icon = template(document, 'Icon/Folder', 1480, 300, 64, 64, true, palette.accent, 14)
  rect(document, icon, 14, 22, 36, 26, '#ffffff', 'Folder body', 5)
  rect(document, icon, 16, 16, 18, 12, '#ffffff', 'Folder tab', 4)
  const doc = finalize(document)
  return {
    id, platform: 'macos', name, version: 1,
    package: { format: 'forma-library', id, name, version: 1, digest: 'builtin-macos-ui-kit-v1', document: doc },
  }
}

function buildMaterialLibrary(): BuiltinSketchLibrary {
  const id = 'a10c0000-0000-4000-8000-000000000003'
  const name = 'Material UI Kit'
  const palette: Palette = {
    accent: '#6750a4', accentDark: '#d0bcff', surface: '#fef7ff', surfaceDark: '#1d1b20',
    ink: '#1d1b20', inkDark: '#e6e0e9', muted: '#625b71', mutedDark: '#cac4d0', field: '#e8def8', line: '#79747e',
  }
  const { document } = baseLibraryDocument(id, name, palette)
  const filled = component(document, 'Button/Filled', 0, 0, 140, 40, palette.accent, 20)
  text(document, filled, 0, 10, 140, 20, 'Action', 14, '#ffffff', 'Label', 600)
  const outlined = component(document, 'Button/Outlined', 180, 0, 140, 40, palette.surface, 20, palette.line)
  text(document, outlined, 0, 10, 140, 20, 'Secondary', 14, palette.accent, 'Label', 600)
  const field = component(document, 'Text Field', 0, 90, 280, 56, palette.surface, 8, palette.line)
  text(document, field, 16, 8, 200, 16, 'Label', 11, palette.muted, 'Field label')
  text(document, field, 16, 26, 220, 20, 'Input text', 15, palette.ink, 'Field value')
  const card = component(document, 'Card/Elevated', 340, 90, 320, 140, palette.surface, 16, palette.line)
  text(document, card, 20, 20, 230, 24, 'Card title', 18, palette.ink, 'Card title', 600)
  text(document, card, 20, 54, 270, 42, 'Supporting copy for the card container.', 13, palette.muted, 'Card body')
  const fab = component(document, 'FAB', 720, 90, 56, 56, palette.field, 28)
  rect(document, fab, 22, 26, 12, 4, palette.accent, 'Plus horizontal', 2)
  rect(document, fab, 26, 22, 4, 12, palette.accent, 'Plus vertical', 2)
  const nav = component(document, 'Navigation Bar', 0, 270, 412, 80, palette.surface)
  ;['Home', 'Search', 'Saved', 'Profile'].forEach((item, index) => {
    circle(document, nav, 36 + index * 96, 18, 24, index === 0 ? palette.field : palette.surface, `${item} icon`)
    text(document, nav, 20 + index * 96, 50, 64, 16, item, 11, index === 0 ? palette.accent : palette.muted, `${item} label`, index === 0 ? 600 : 400)
  })
  const screen = template(document, 'Screen/Home', 0, 400, 412, 915, false, palette.surface)
  rect(document, screen, 0, 0, 412, 72, palette.surface, 'Top app bar')
  text(document, screen, 24, 24, 240, 26, 'Material Home', 20, palette.ink, 'App bar title', 600)
  circle(document, screen, 356, 20, 32, palette.field, 'Profile avatar')
  rect(document, screen, 20, 96, 372, 168, palette.field, 'Hero card', 20)
  text(document, screen, 44, 124, 260, 26, 'Featured collection', 20, palette.ink, 'Hero title', 600)
  rect(document, screen, 44, 204, 128, 36, palette.accent, 'Hero action', 18)
  for (let index = 0; index < 2; index++) {
    rect(document, screen, 20, 288 + index * 168, 372, 148, palette.surface, `Content card ${index + 1}`, 16, palette.line)
    rect(document, screen, 36, 306 + index * 168, 92, 92, palette.field, `Card media ${index + 1}`, 12)
    text(document, screen, 148, 316 + index * 168, 210, 24, `Card heading ${index + 1}`, 17, palette.ink, 'Card heading', 600)
    text(document, screen, 148, 350 + index * 168, 210, 42, 'Short supporting description.', 13, palette.muted, 'Card description')
  }
  rect(document, screen, 0, 835, 412, 80, palette.surface, 'Navigation surface', 0, palette.line)
  rect(document, screen, 318, 744, 56, 56, palette.field, 'FAB', 28)
  const badge = template(document, 'Icon/Badge', 460, 400, 64, 64, true, palette.accent, 18)
  circle(document, badge, 18, 18, 28, '#ffffff', 'Badge ring')
  circle(document, badge, 26, 26, 12, palette.accent, 'Badge center')
  const doc = finalize(document)
  return {
    id, platform: 'material', name, version: 1,
    package: { format: 'forma-library', id, name, version: 1, digest: 'builtin-material-ui-kit-v1', document: doc },
  }
}

const builtinEntries: readonly BuiltinSketchLibrary[] = Object.freeze([
  buildIosLibrary(),
  buildMacosLibrary(),
  buildMaterialLibrary(),
])

export const BUILTIN_SKETCH_LIBRARIES = builtinEntries
export const builtinSketchLibraries = builtinEntries

const builtinRecords: readonly SketchLibraryRecord[] = Object.freeze(builtinEntries.map(entry => Object.freeze({
  id: entry.id,
  name: entry.name,
  version: entry.version,
  digest: entry.package.digest,
  enabled: true,
  sourceName: `${entry.name}.sketch`,
  updatedAt: 0,
})))

export function builtinSketchLibraryRecords(): readonly SketchLibraryRecord[] {
  return builtinRecords
}

export function builtinSketchLibrary(id: string | undefined): BuiltinSketchLibrary | undefined {
  if (!id) return undefined
  const key = id.toLowerCase()
  return builtinEntries.find(entry => entry.id.toLowerCase() === key)
}

export function builtinSketchLibraryPackage(id: string | undefined, digest?: string): LibraryPackage | undefined {
  const entry = builtinSketchLibrary(id)
  if (!entry || (digest !== undefined && digest !== entry.package.digest)) return undefined
  return packageOf(entry)
}

export function builtinSketchLibraryRecord(id: string | undefined): SketchLibraryRecord | undefined {
  const entry = builtinSketchLibrary(id)
  return entry ? builtinRecords.find(record => record.id === entry.id) : undefined
}

export function builtinSketchLibraryName(id: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const entry = builtinSketchLibrary(id)
  if (!entry) return id
  const names: Record<'zh-CN' | 'en', Record<BuiltinSketchLibraryPlatform, string>> = {
    'zh-CN': { ios: 'iOS 界面组件库', macos: 'macOS 界面组件库', material: 'Material 界面组件库' },
    en: { ios: 'iOS UI Kit', macos: 'macOS UI Kit', material: 'Material UI Kit' },
  }
  return names[locale][entry.platform]
}

/** Install bundled libraries into a newly-created document before it enters
 * Editor history, so opening a fresh Sketch document does not dirty undo. */
const BUILTIN_LIBRARY_SCHEMA = 38

export function installBuiltinSketchLibrariesIntoDocument(document: DesignDocument): DesignDocument {
  for (const entry of builtinEntries) {
    if (isSketchDocumentLibraryDisabled(document, entry.id)) continue
    if (document.designSystem?.libraries[entry.id]?.digest === entry.package.digest) continue
    if (document.schemaVersion < BUILTIN_LIBRARY_SCHEMA) document.schemaVersion = BUILTIN_LIBRARY_SCHEMA
    installLibrary(document, entry.package)
  }
  return document
}

/** Install the bundled offline platform libraries into a local document.
 * Per-document document settings can still opt a bundled library out. */
export function applyBuiltinSketchLibraries(editor: Editor): number {
  let installed = 0
  for (const entry of builtinEntries) {
    if (isSketchDocumentLibraryDisabled(editor.authoredDocument, entry.id)) continue
    const current = editor.authoredDocument.designSystem?.libraries[entry.id]
    if (current?.digest === entry.package.digest) continue
    try {
      const result = editor.change('安装内置组件库', draft => {
        if (draft.schemaVersion < BUILTIN_LIBRARY_SCHEMA) draft.schemaVersion = BUILTIN_LIBRARY_SCHEMA
        installLibrary(draft, entry.package)
      })
      if (result.status === 'committed') installed += 1
    } catch (error) {
      void error
    }
  }
  return installed
}
