import { boardToolNames, type BoardTool } from './board-tools'
import { toolGlyph, type GlyphIcon } from './chrome-icons'
import type { Tool } from './engine'

export const toolItems: { id: Tool; label: string; icon: GlyphIcon }[] = [
  { id: 'select', label: '选择', icon: toolGlyph.select },
  { id: 'hand', label: '平移', icon: toolGlyph.hand },
  { id: 'zoom', label: '区域缩放', icon: toolGlyph.zoom },
  { id: 'scale', label: '缩放', icon: toolGlyph.scale },
  { id: 'slice', label: '切片', icon: toolGlyph.slice },
  { id: 'frame', label: '画板', icon: toolGlyph.frame },
  { id: 'section', label: '分区', icon: toolGlyph.section },
  { id: 'rectangle', label: '矩形', icon: toolGlyph.rectangle },
  { id: 'ellipse', label: '椭圆', icon: toolGlyph.ellipse },
  { id: 'polygon', label: '多边形', icon: toolGlyph.polygon },
  { id: 'star', label: '星形', icon: toolGlyph.star },
  { id: 'line', label: '直线', icon: toolGlyph.line },
  { id: 'arrow', label: '箭头', icon: toolGlyph.arrow },
  { id: 'pen', label: '钢笔', icon: toolGlyph.pen },
  { id: 'pencil', label: '铅笔', icon: toolGlyph.pencil },
  { id: 'marker', label: '马克笔', icon: toolGlyph.marker },
  { id: 'washi-tape', label: '和纸胶带', icon: toolGlyph['washi-tape'] },
  { id: 'brush', label: '画笔', icon: toolGlyph.brush },
  { id: 'text', label: '文字', icon: toolGlyph.text },
]

export const utilityToolItems: { id: Tool; label: string; icon: GlyphIcon }[] = [
  { id: 'eraser', label: '橡皮', icon: toolGlyph.eraser },
  { id: 'eyedropper', label: '吸管', icon: toolGlyph.eyedropper },
  { id: 'paint-bucket', label: '油漆桶', icon: toolGlyph['paint-bucket'] },
  { id: 'measure', label: '测量', icon: toolGlyph.measure },
  { id: 'slice', label: '切片', icon: toolGlyph.slice },
  { id: 'crop', label: '裁切', icon: toolGlyph.crop },
]

export const figmaDrawPaintTools = new Set<Tool>(['brush', 'marker', 'washi-tape'])
export const freehandToolIds = new Set<Tool>(['pencil', 'brush', 'marker', 'washi-tape'])
/** Figma Draw keeps one stable options panel docked above the bottom toolbelt
 * for every freehand tool. The canvas-top overlay is only for Sketch. */
export function figmaDrawDocksFreehandOptions(
  uiMode: 'figma' | 'sketch',
  figmaDraw: boolean,
  tool: Tool,
): boolean {
  return uiMode === 'figma' && figmaDraw && freehandToolIds.has(tool)
}
export const figmaDrawUtilityTools = ['shape-builder', 'bend', 'cut', 'vector-lasso', 'eraser', 'paint-bucket', 'offset-path', 'text-path', 'multiselect'] as const
export const figmaCommandTools = ['eyedropper', 'measure', 'comments', 'annotate'] as const
/** Tools that belong exclusively to Sketch, Figma Draw, Figma Dev Mode, or
 * active vector/crop sub-sessions and must return to Select when entering
 * standard Figma Design (#6614). */
const figmaDesignExcludedTools = new Set<Tool>(['eraser', 'paint-bucket', 'crop', 'measure', 'annotate'])
export const figmaToolbarTools = new Set<Tool>([
  ...toolItems.filter(({ id }) => !figmaDrawPaintTools.has(id)).map(({ id }) => id),
  ...utilityToolItems.filter(({ id }) => !figmaDesignExcludedTools.has(id)).map(({ id }) => id),
  ...figmaCommandTools.filter(id => !figmaDesignExcludedTools.has(id)),
  ...(Object.keys(boardToolNames) as BoardTool[]),
])
export const figmaDrawExtraTools = new Set<Tool>([...figmaDrawPaintTools, ...figmaDrawUtilityTools, 'vector', 'width'])

// Secondary panels load on the user's first open instead of at startup; the
// loaders stay module-level so App re-renders never restart an in-flight
// import (see ./deferred-panel). Only load timing changes — panel behavior,
// props and rendered output are identical to the previous static imports.
export const loadExportPanel = () => import('./ExportPanel').then(module => ({ default: module.ExportPanel }))
export const loadCheckDesigns = () => import('./CheckDesignsPanel').then(module => ({ default: module.CheckDesignsPanel }))
export const loadVariablesWorkspace = () => import('./VariablesWorkspace').then(module => ({ default: module.VariablesWorkspace }))
export const loadAgentDock = () => import('./design-ai/DesignAgentDock').then(module => ({ default: module.DesignAgentDock }))
