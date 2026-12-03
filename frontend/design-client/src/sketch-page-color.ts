import { validColor } from './color'
import { emptySystem } from './design-system'
import type { DesignDocument, Page } from './model'

type CanvasColor = { enabled: boolean; color: string }
type PageMetadata = Record<string, { canvasColor?: CanvasColor }>

export function sketchPageColor(doc: DesignDocument, page: Page): CanvasColor {
  const saved = (doc.designSystem?.sketchContainers?.sketchPageMetadata as PageMetadata | undefined)?.[page.id]?.canvasColor
  const standard = ['#fff', '#ffffff', '#f5f5f5', '#eeeff3'].includes(page.background.toLowerCase())
  if (!standard || saved?.enabled) return { enabled: true, color: page.background }
  const color = saved?.color
  return { enabled: false, color: typeof color === 'string' && validColor(color, true) ? color : '#ffffff' }
}

/** The active color is shared document data. A disabled swatch is retained for
 * Sketch without presenting that color to the canvas or exporting it as active. */
export function setSketchPageColor(doc: DesignDocument, pageId: string, setting: CanvasColor) {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return
  const system = doc.designSystem ??= emptySystem()
  const containers = system.sketchContainers ??= {}
  const pages = containers.sketchPageMetadata as PageMetadata | undefined
  containers.sketchPageMetadata = { ...pages, [pageId]: { ...pages?.[pageId], canvasColor: setting } }
  page.background = setting.enabled ? setting.color : '#f5f5f5'
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
}
