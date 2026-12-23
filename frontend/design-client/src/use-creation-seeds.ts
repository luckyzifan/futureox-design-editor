import { interfacePreference } from './interface-preference'
import { isSketchRoundedRectangleMode, isSketchTriangleMode } from './editor-commands'
import { useRef } from 'react'
import { type DesignNode, defaultTextStyle } from './model'
import { createShapeSeed, type ShapeCreationKind } from './shape-creation'
import type { Editor } from './engine'
import type { InterfacePreferences } from './interface-preference'

const seedNames = {
  en: { section: 'Section', rectangle: 'Rounded Rectangle', triangle: 'Triangle' },
  'zh-CN': { section: '分区', rectangle: '圆角矩形', triangle: '三角形' },
}

export function useCreationSeeds(editor: Editor, uiMode: InterfacePreferences['uiMode'], locale: InterfacePreferences['locale']) {
  const lastPrimitive = useRef<{ session: number; polygon?: Pick<DesignNode, 'id' | 'points' | 'innerRadius'>;
    star?: Pick<DesignNode, 'id' | 'points' | 'innerRadius'> } | null>(null)
  const rememberCreatedPrimitive = (created: DesignNode) => {
    if (interfacePreference.getSnapshot().uiMode !== 'figma' || (created.kind !== 'polygon' && created.kind !== 'star')) return
    const session = editor.sessionGeneration
    if (lastPrimitive.current?.session !== session) lastPrimitive.current = { session }
    const { id, points, innerRadius } = created
    lastPrimitive.current[created.kind] = { id, points, innerRadius }
  }
  const seedForTool = (kind: ShapeCreationKind | 'graphic') => {
    const seed = createShapeSeed(kind)
    if (uiMode === 'figma' && (kind === 'frame' || kind === 'section')) seed.blend = 'pass-through'
    if (kind === 'section' && uiMode === 'sketch') {
      seed.fills = []
      seed.name = seedNames[locale].section
    }
    if (kind === 'rectangle' && interfacePreference.getSnapshot().uiMode === 'sketch' && isSketchRoundedRectangleMode(editor)) {
      seed.radii = [8, 8, 8, 8]
      seed.name = seedNames[locale].rectangle
    }
    // The Sketch Triangle preset rides on the polygon tool; the shape itself
    // still comes from the same drag gesture as every other shape tool.
    if (kind === 'polygon' && interfacePreference.getSnapshot().uiMode === 'sketch' && isSketchTriangleMode(editor)) {
      seed.points = 3
      seed.name = seedNames[locale].triangle
    }
    if (kind === 'text' && interfacePreference.getSnapshot().uiMode === 'figma') {
      seed.fontSize = 12
      seed.fills[0].color = '#000000'
      seed.textStyle = { ...defaultTextStyle(), lineHeightAuto: true }
    }
    const remembered = lastPrimitive.current
    if (interfacePreference.getSnapshot().uiMode === 'figma' && remembered?.session === editor.sessionGeneration &&
        (kind === 'polygon' || kind === 'star')) {
      const previous = remembered[kind]
      if (previous) {
        const node = editor.state.doc.nodes[previous.id]
        const settings = node?.kind === kind ? node : previous
        seed.points = settings.points
        if (kind === 'star') seed.innerRadius = settings.innerRadius
      }
    }
    return seed
  }
  return { lastPrimitive, rememberCreatedPrimitive, seedForTool }
}
