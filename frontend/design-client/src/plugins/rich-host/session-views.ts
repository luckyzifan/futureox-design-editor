import { textAutoResizeOf, axisSizing } from './session-compiler'
import { rotationOf } from './figma-geometry'
import { validColor } from '../../color'
import { variableValue as resolveVariableValue } from '../../design-system'
import { materializePaintStyleStrokes } from '../../shared-style-apply'
import { apply, bounds, worldMatrix } from '../../geometry'
import { readSketchNodeBinding, sketchOrdinaryGroupBinding } from '../../sketch-node-bindings'
import { defaultTextStyle, uid, type DesignDocument, type DesignNode, type Effect, type LayoutGrid, type Matrix, type Paint, type Stroke, type TextStyle } from '../../model'
import { applyLineHeightStyle, figmaLineHeight, letterSpacingOf, parseFigmaTextCase, toFigmaGridTracks, toFigmaStrokeCap, toFigmaTextCase } from './figma-session-values'
import { figmaColorToDocumentColor, hexToFigmaColor } from './colors'
import { figmaDocumentColorSpace } from './document-color-profile'
import { boolean, finite, record, shortText } from './value-guards'
import { BLEND_TO_FIGMA, blankStroke, mapEffects, mapFills, toFigmaEffects, toFigmaFills, isImplicitGradient, preserveImplicitGradientOrigins, preserveExplicitGradientNoops } from './figma-paints'
import { PluginApiError } from './errors'
import { formatFontStyle } from './system-font-style'
import { figmaType, supportsBackgrounds } from './node-type'
import { mixedTextProperties } from './text-segments'
import { readPluginData, gridStyleGet, nodeGridStyleGet, styleDescriptionGet, styleDescriptionSet, textStyleMetaGet, textStyleMetaSet, counterAxisSpacingLinked } from './plugin-data'
import { documentLayoutGridsToFigma, figmaLayoutGridsToDocument, validateLayoutGrids } from './layout-grids'
import { textNodeFontName } from './figma-text-fonts'
import { toFigmaExportSettings } from './figma-export-settings'
import { pluginStyleName } from './plugin-style-name'
import { gridStyleView, legacyGridView } from './grid-style-host'
import { figmaMaskType } from './figma-masks'
import { attachEffectBindings, attachFillBindings, attachStrokeBindings, fillBindingWrites, colorVariableAlphas, resolveConsumerVariableCollection } from './figma-variable-bind'
import { readNodeCornerStyle, sketchBorderOptionsView, sketchTextStyleView, strokeAlignToSketchPosition } from './sketch-style-bridge'
import { COMPONENT_PROPERTY_BINDING_PREFIX, componentPropertyBindingVariable } from '../../component-property-variables'
import { owningComponentSet } from './session-component-ops'
import type { Editor } from '../../engine'
import type { PluginSessionOptions } from './session'
import type { Working, Command } from './session-compiler'
import type { StrokeStylePrefs } from './figma-session-values'
import type { TextSegmentHelpers } from './text-segments'
import type { PluginDataStore } from './plugin-data'
import type { PluginImage } from './figma-paints'
import type { createSnapshotParentFinder } from './document-tree'
import type { createPluginLayoutTracker } from './plugin-draft-layout'

type SessionViewContext = {
  editor: Editor
  options: PluginSessionOptions
  commands: Command[]
  images: Map<string, PluginImage>
  imageUrls: Map<string, string>
  workingPreview: Map<string, Working>
  committedStrokePrefs: Map<string, StrokeStylePrefs>
  committedHandleMirroring: Map<string, 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH'>
  pendingExpanded: Map<string, boolean>
  readonly draft: { document: DesignDocument } | null
  readonly laidOutDraft: DesignDocument | null
  readonly pluginStore: PluginDataStore
  pluginStoreDirty: boolean
  draftLayout: ReturnType<typeof createPluginLayoutTracker>
  findParentInDoc: ReturnType<typeof createSnapshotParentFinder>
  currentDoc(): DesignDocument
  stagedView(resolveLayout?: boolean): { document: DesignDocument; pageId: string; selection: string[] }
  markCommandsDirty(): void
  ensureRoom(cost?: number): void
  failIfReplaced(): void
  syncQueued(): void
  resolveDraftLayout(force?: boolean): void
  familyOf(id: string): string
  textSegmentHelpers(node: DesignNode): TextSegmentHelpers
  loadPluginStore(): void
  requireFont(family: string, style: string): { fontId: string; weight: number; italic: boolean }
}

const ALIGN_TO_FIGMA: Record<string, string> = {
  start: 'MIN', center: 'CENTER', end: 'MAX', stretch: 'STRETCH', scale: 'SCALE',
  'space-between': 'SPACE_BETWEEN', 'space-around': 'SPACE_AROUND', 'space-evenly': 'SPACE_EVENLY',
  'unsafe-center': 'CENTER', 'unsafe-end': 'MAX',
}

/** Keep stable accessors while resolving the current draft and plugin store on each read. */
export function createSessionViews(context: SessionViewContext) {
  const {
    editor, options, commands, images, imageUrls, workingPreview, committedStrokePrefs, committedHandleMirroring,
    pendingExpanded, draftLayout, findParentInDoc, currentDoc, stagedView, markCommandsDirty, ensureRoom,
    failIfReplaced, syncQueued, resolveDraftLayout, familyOf, textSegmentHelpers, loadPluginStore, requireFont,
  } = context
  function toTransform(matrix: Matrix) {
    return [[matrix[0], matrix[2], matrix[4]], [matrix[1], matrix[3], matrix[5]]]
  }
  function absoluteBox(id: string, node: DesignNode, doc: DesignDocument, matrix = worldMatrix(doc, id)) {
    return bounds([
      apply(matrix, { x: 0, y: 0 }),
      apply(matrix, { x: node.width, y: 0 }),
      apply(matrix, { x: node.width, y: node.height }),
      apply(matrix, { x: 0, y: node.height }),
    ])
  }
  function fixedChildCount(node: DesignNode, doc: DesignDocument) {
    if (!node.prototypeOverflow || node.prototypeOverflow === 'none') return 0
    const source = doc.designSystem?.sketchContainers?.nodeMetadata as
      Record<string, { bindings?: Record<string, string> }> | undefined
    if (!source) return 0
    // Children are in back-to-front painter order, including reversed auto-layout stacks.
    let count = 0
    for (let index = node.children.length - 1; index >= 0; index--) {
      const child = source[node.children[index]]
      if (child?.bindings?.figScrollBehavior !== 'FIXED_WHEN_CHILD_OF_SCROLLING_FRAME') break
      count++
    }
    return count
  }
  function safeResolveVariableValue(
    system: NonNullable<DesignDocument['designSystem']>,
    id: string,
    modes: Record<string, string>,
    collectionId?: string,
  ): string | number | boolean | undefined {
    try {
      return resolveVariableValue(system, id, modes, new Set(), collectionId)
    } catch {
      return undefined
    }
  }
  /** Project the current binding values onto the guest snapshot, not the authored
   * fallback. The renderer uses the same color alpha plus independent opacity. */
  function boundPaintView(
    doc: DesignDocument,
    node: DesignNode,
    paint: Paint,
    field: string,
    modes: () => Record<string, string>,
    parents: ReadonlyMap<string, string>,
  ): Paint {
    const system = doc.designSystem
    const colorId = node.bindings?.[field + '.color']
    if (!system || paint.kind !== 'solid' || !colorId) return paint
    const collectionId = resolveConsumerVariableCollection(doc, colorId, node.id, parents)
    const color = safeResolveVariableValue(system, colorId, modes(), collectionId)
    if (typeof color !== 'string') return paint
    return { ...paint, color }
  }
  function nodeView(id: string) {
    failIfReplaced()
    syncQueued()
    const { draft } = context
    let doc = draft ? draft.document : editor.authoredDocument
    const initial = doc.nodes[id]
    if (!initial) return null
    // Layout resolution replaces the session draft object. Read the fresh
    // snapshot, not the captured pre-resolution draft, on the first getter.
    if (draft && (initial.instance || initial.instanceOrigin) && context.laidOutDraft !== draft.document) {
      resolveDraftLayout(true)
      doc = context.draft?.document ?? editor.authoredDocument
    } else if (draft && draftLayout.needsLayout && draftLayout.affectsNode(doc, id, findParentInDoc(doc, id).parents)) {
      resolveDraftLayout(); doc = context.draft?.document ?? editor.authoredDocument
    }
    const node = doc.nodes[id]
    if (!node) return null
    const { parentId, pageId, parents } = findParentInDoc(doc, id)
    const absolute = worldMatrix(doc, id, parents)
    const type = figmaType(node)
    // The existing parent index covers both the node and its actual main component.
    // Only component-set members have authored variant axes.
    const variantMain = type === 'INSTANCE' && node.instance ? doc.nodes[node.instance.componentId] : type === 'COMPONENT' ? node : undefined
    const variantProperties = variantMain?.component && owningComponentSet(doc, variantMain.id, parents)
      ? { ...variantMain.component.variants }
      : null
    const same = node.radii.every(radius => radius === node.radii[0])
    const layout = node.layout
    const sizing = node.sizing
    const textFont = node.kind === 'text' ? textNodeFontName(node, { familyOf }) : null
    const sketchFontFamily = node.kind === 'text' ? readSketchNodeBinding(doc, node, 'sketchFontFamily') : undefined
    if (sketchFontFamily && textFont?.fontName) {
      textFont.fontName = { ...textFont.fontName, family: sketchFontFamily }
    }
    const align = (value: string | undefined, fallback: string) => ALIGN_TO_FIGMA[value || ''] || fallback
    const prefs = workingPreview.get(id)?.strokePrefs ?? committedStrokePrefs.get(id)
    // Paint-only style writes can be pending in the plugin draft when read back.
    // Reuse the established style materializer for ordinary local consumers so
    // an empty stroke collection or stale palette is never presented as current.
    const style = node.styleRefs?.strokes ? doc.designSystem?.styles[node.styleRefs.strokes] : undefined
    let visibleStrokes = node.strokes
    const styleBindings = Object.entries(style?.bindings ?? {})
    const colorOnly = styleBindings.every(([path]) => /^fills\.\d+\.color$/.test(path))
    if (style?.kind === 'paint' && !style.strokes?.length && colorOnly &&
        !node.instance && !node.instanceOrigin && !Object.keys(node.bindings ?? {}).some(key => key.startsWith('strokes.'))) {
      const projected = { ...node }
      if (materializePaintStyleStrokes(projected, style)) {
        // Palette color aliases use the consumer's inherited modes, not the
        // style authoring default. The kernel remaps fills.i.color to
        // strokes.i.paint.color; keep the same mapping in the guest snapshot.
        if (styleBindings.length && doc.designSystem) {
          const modes = consumerModes(doc, id, parents)
          for (const [path, variable] of styleBindings) {
            const target = projected.strokes[Number(path.split('.')[1])]?.paint
            if (!target) continue
            const value = safeResolveVariableValue(doc.designSystem, variable, modes)
            if (typeof value === 'string') target.color = value
          }
        }
        visibleStrokes = projected.strokes
      }
    }
    const firstStroke = visibleStrokes[0]
    const parentNode = parentId && parentId !== pageId ? doc.nodes[parentId] : undefined
    const parentVertical = parentNode?.layout?.mode === 'vertical'
    const storedPluginData = context.pluginStoreDirty ? context.pluginStore : readPluginData(doc)
    const counterAxisIsLinked = workingPreview.get(id)?.counterAxisLinked ?? counterAxisSpacingLinked(storedPluginData, id)
    const boundVariables: Record<string, unknown> = {}
    const fillAliases = new Map<number, { id: string; priority: number }>()
    const strokeAliases = new Map<number, { id: string; priority: number }>()
    for (const [path, varId] of Object.entries(node.bindings ?? {})) {
      if (path.startsWith(COMPONENT_PROPERTY_BINDING_PREFIX)) continue
      const mapped =
        path === 'text' ? 'characters'
          : path === 'layout.gap' ? 'itemSpacing'
            : path === 'layout.lineGap' ? 'counterAxisSpacing'
              : path === 'layout.padding.0' ? 'paddingTop'
                : path === 'layout.padding.1' ? 'paddingRight'
                  : path === 'layout.padding.2' ? 'paddingBottom'
                    : path === 'layout.padding.3' ? 'paddingLeft'
                      : path === 'radii.0' ? 'topLeftRadius'
                        : path === 'radii.1' ? 'topRightRadius'
                          : path === 'radii.2' ? 'bottomRightRadius'
                            : path === 'radii.3' ? 'bottomLeftRadius'
                              : path
      const fillMatch = /^fills\.(\d+)\.(color|opacity)$/.exec(path)
      if (fillMatch) {
        const index = Number(fillMatch[1])
        const priority = fillMatch[2] === 'color' ? 2 : 1
        const prev = fillAliases.get(index)
        if (!prev || priority > prev.priority) fillAliases.set(index, { id: varId, priority })
      }
      const strokeMatch = /^strokes\.(\d+)\.(paint\.color|paint\.opacity|width)$/.exec(path)
      if (strokeMatch) {
        const index = Number(strokeMatch[1])
        const priority = strokeMatch[2] === 'paint.color' ? 3 : strokeMatch[2] === 'paint.opacity' ? 2 : 1
        const prev = strokeAliases.get(index)
        if (!prev || priority > prev.priority) strokeAliases.set(index, { id: varId, priority })
      }
      boundVariables[mapped] = { type: 'VARIABLE_ALIAS', id: varId }
    }
    if (fillAliases.size) {
      boundVariables.fills = [...fillAliases.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, item]) => ({ type: 'VARIABLE_ALIAS', id: item.id }))
    }
    if (strokeAliases.size) {
      boundVariables.strokes = [...strokeAliases.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, item]) => ({ type: 'VARIABLE_ALIAS', id: item.id }))
    }
    if (type === 'INSTANCE' && node.instance) {
      const component = doc.nodes[node.instance.componentId]
      const set = component ? owningComponentSet(doc, component.id, parents) : undefined
      const props = { ...(set?.componentSetProperties ?? {}), ...(component?.component?.properties ?? {}) }
      const componentProperties: Record<string, { type: 'VARIABLE_ALIAS'; id: string }> = {}
      for (const [propertyId, prop] of Object.entries(props)) {
        const variableId = componentPropertyBindingVariable(doc, id, propertyId)
        if (variableId) componentProperties[`${prop.name}#${propertyId}`] = { type: 'VARIABLE_ALIAS', id: variableId }
      }
      if (Object.keys(componentProperties).length) boundVariables.componentProperties = componentProperties
    }
    const boundGridStyleId = node.styleRefs?.layoutGrids ?? nodeGridStyleGet(storedPluginData, node.id)
    const sharedGridStyle = boundGridStyleId ? doc.designSystem?.styles?.[boundGridStyleId] : undefined
    const legacyGridStyle = boundGridStyleId && sharedGridStyle?.kind !== 'grid' ? gridStyleGet(storedPluginData, boundGridStyleId) : null
    const rawLayoutGrids = node.layoutGrid ? [node.layoutGrid] : (node.layoutGrids ?? [])
    const baseLayoutGrids = sharedGridStyle?.kind === 'grid' && Array.isArray(sharedGridStyle.value)
      ? documentLayoutGridsToFigma(sharedGridStyle.value as LayoutGrid[], figmaDocumentColorSpace(doc))
      : legacyGridStyle
        ? legacyGridStyle.layoutGrids
        : documentLayoutGridsToFigma(rawLayoutGrids, figmaDocumentColorSpace(doc))
    const legacyGridBindings = storedPluginData.layoutGridBindings?.[id] ?? {}
    const layoutGrids = baseLayoutGrids.map((grid, index) => {
      const fields: Record<string, unknown> = {}
      for (const field of ['color', 'count', 'sectionSize', 'gutterSize', 'offset']) {
        const path = `layoutGrids.${index}.${field}`
        const varId = node.bindings?.[path] ?? legacyGridBindings[path]
        if (varId) {
          fields[field] = { type: 'VARIABLE_ALIAS', id: varId }
          if (!boundVariables[path]) boundVariables[path] = { type: 'VARIABLE_ALIAS', id: varId }
        }
      }
      return Object.keys(fields).length ? { ...grid, boundVariables: fields } : grid
    })
    const expandedUiMode = options.sketchCompatibility ? 'sketch' : 'figma'
    const isContainer = type === 'FRAME' || type === 'GROUP' || type === 'SECTION' || type === 'COMPONENT' || type === 'COMPONENT_SET' || type === 'INSTANCE' || type === 'BOOLEAN_OPERATION'
    const expanded = isContainer
      ? (pendingExpanded.has(id) ? pendingExpanded.get(id)! : editor.isLayerExpanded(id, expandedUiMode))
      : undefined
    let paintModes: Record<string, string> | undefined
    const modes = () => paintModes ??= consumerModes(doc, id, parents)
    const projectedFills = fillAliases.size ? node.fills.map((paint, index) => boundPaintView(doc, node, paint, `fills.${index}`, modes, parents)) : node.fills
    const fills = attachFillBindings(toFigmaFills(projectedFills, images, imageUrls, id, figmaDocumentColorSpace(doc)), node.bindings)
    return {
      id: node.id, type, name: node.name, x: node.transform[4], y: node.transform[5],
      ...(type === 'COMPONENT' || type === 'INSTANCE' ? { variantProperties } : {}),
      ...(expanded !== undefined ? { expanded } : {}),
      ...(options.sketchCompatibility ? {
        ...(type === 'FRAME' && readSketchNodeBinding(doc, node, sketchOrdinaryGroupBinding) === 'true' ? { sketchOrdinaryGroup: true } : {}),
        ...(type === 'RECTANGLE' && readSketchNodeBinding(doc, node, 'sketchSourceBitmap') === 'true' ? { sketchSourceBitmap: true } : {}),
        sketchBorderPositions: visibleStrokes.map(item => strokeAlignToSketchPosition(item.align)),
        sketchBorderOptions: sketchBorderOptionsView(firstStroke, prefs),
        ...(node.kind === 'text' ? { sketchTextStyle: sketchTextStyleView(node) } : {}),
      } : {}),
      ...(type === 'FRAME' || type === 'COMPONENT' || type === 'INSTANCE'
        ? { numberOfFixedChildren: fixedChildCount(node, doc), layoutGrids } : {}),
      width: node.width,
      height: node.kind === 'line' && node.height <= 0.01 ? 0 : node.height,
      rotation: rotationOf(node.transform),
      relativeTransform: toTransform(node.transform),
      absoluteTransform: toTransform(absolute),
      absoluteBoundingBox: absoluteBox(id, node, doc, absolute),
      visible: node.visible, locked: node.locked, opacity: node.opacity, blendMode: BLEND_TO_FIGMA[node.blend] || 'NORMAL', isMask: node.mask, maskType: figmaMaskType(node),
      fills, ...(supportsBackgrounds(type) ? { backgrounds: fills } : {}),
      strokes: attachStrokeBindings(
        visibleStrokes.map((item, index) => ({
          ...toFigmaFills([boundPaintView(doc, node, item.paint, `strokes.${index}.paint`, modes, parents)], images, imageUrls, id, figmaDocumentColorSpace(doc))[0],
          strokeWeight: item.width,
        })),
        node.bindings,
      ),
      strokeWeight: firstStroke?.width ?? prefs?.weight ?? 1,
      strokeAlign: (firstStroke?.align ?? prefs?.align ?? 'center').toUpperCase(),
      strokeCap: toFigmaStrokeCap(firstStroke, prefs),
      strokeJoin: (firstStroke?.join ?? prefs?.join ?? 'miter').toUpperCase(),
      dashPattern: (firstStroke?.dash ?? prefs?.dash ?? '')
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number)
        .filter(value => Number.isFinite(value) && value >= 0),
      cornerRadius: same ? node.radii[0] : null,
      cornerSmoothing: node.smoothing ?? 0,
      cornerStyle: readNodeCornerStyle(node),
      topLeftRadius: node.radii[0], topRightRadius: node.radii[1], bottomRightRadius: node.radii[2], bottomLeftRadius: node.radii[3],
      strokeTopWeight: node.strokeWeights?.[0] ?? firstStroke?.width ?? prefs?.weight ?? 0,
      strokeRightWeight: node.strokeWeights?.[1] ?? firstStroke?.width ?? prefs?.weight ?? 0,
      strokeBottomWeight: node.strokeWeights?.[2] ?? firstStroke?.width ?? prefs?.weight ?? 0,
      strokeLeftWeight: node.strokeWeights?.[3] ?? firstStroke?.width ?? prefs?.weight ?? 0,
      clipsContent: node.clip,
      effects: attachEffectBindings(toFigmaEffects(node.effects, figmaDocumentColorSpace(doc)), node.bindings),
      exportSettings: toFigmaExportSettings(doc, node),
      constraints: {
        horizontal: align(node.constraints?.horizontal, 'MIN'),
        vertical: align(node.constraints?.vertical, 'MIN'),
      },
      layoutMode: !layout || layout.mode === 'none' ? 'NONE' : layout.mode === 'horizontal' ? 'HORIZONTAL' : layout.mode === 'vertical' ? 'VERTICAL' : 'GRID',
      gridColumnCount: layout?.mode === 'grid' ? (layout.gridColumns?.length ?? layout.columns ?? 0) : 0,
      gridRowCount: layout?.mode === 'grid' ? (layout.gridRows?.length ?? 0) : 0,
      gridColumns: layout?.mode === 'grid' ? toFigmaGridTracks(layout.gridColumns) : [],
      gridRows: layout?.mode === 'grid' ? toFigmaGridTracks(layout.gridRows) : [],
      itemSpacing: layout && layout.mode !== 'none' ? layout.gap : 0,
      paddingTop: layout?.padding[0] ?? 0, paddingRight: layout?.padding[1] ?? 0, paddingBottom: layout?.padding[2] ?? 0, paddingLeft: layout?.padding[3] ?? 0,
      horizontalPadding: layout?.padding[3] ?? 0, verticalPadding: layout?.padding[0] ?? 0,
      primaryAxisAlignItems: align(layout?.justify, 'MIN'),
      counterAxisAlignItems: layout?.align === 'baseline' ? 'BASELINE' : align(layout?.align, 'MIN'),
      layoutSizingHorizontal: (sizing?.width || 'fixed').toUpperCase(),
      layoutSizingVertical: (sizing?.height || 'fixed').toUpperCase(),
      layoutAlign: sizing?.alignSelf ? (ALIGN_TO_FIGMA[sizing.alignSelf] || 'INHERIT') : 'INHERIT',
      layoutGrow: parentVertical ? (sizing?.height === 'fill' ? 1 : 0) : (sizing?.width === 'fill' ? 1 : 0),
      layoutPositioning: sizing?.absolute ? 'ABSOLUTE' : 'AUTO',
      primaryAxisSizingMode: !layout || layout.mode === 'none' || layout.mode === 'grid'
        ? (workingPreview.get(id)?.pendingPrimaryAxisSizing === 'hug' ? 'AUTO' : 'FIXED')
        : axisSizing(layout, sizing, 'primary'),
      counterAxisSizingMode: !layout || layout.mode === 'none' || layout.mode === 'grid'
        ? (workingPreview.get(id)?.pendingCounterAxisSizing === 'hug' ? 'AUTO' : 'FIXED')
        : axisSizing(layout, sizing, 'counter'),
      ...(node.kind === 'vector' ? { handleMirroring: workingPreview.get(id)?.handleMirroring ?? committedHandleMirroring.get(id) ?? 'NONE' } : {}),
      layoutWrap: layout?.wrap ? 'WRAP' : 'NO_WRAP',
      counterAxisSpacing: counterAxisIsLinked ? null : layout?.lineGap ?? 0,
      counterAxisAlignContent: layout?.alignContent === 'space-between' ? 'SPACE_BETWEEN' : 'AUTO',
      minWidth: sizing && sizing.minWidth !== undefined && sizing.minWidth > 0.01 ? sizing.minWidth : null,
      maxWidth: sizing && sizing.maxWidth !== undefined && sizing.maxWidth < 1e7 ? sizing.maxWidth : null,
      minHeight: sizing && sizing.minHeight !== undefined && sizing.minHeight > 0.01 ? sizing.minHeight : null,
      maxHeight: sizing && sizing.maxHeight !== undefined && sizing.maxHeight < 1e7 ? sizing.maxHeight : null,
      fillStyleId: node.styleRefs?.fills ?? '',
      strokeStyleId: node.styleRefs?.strokes ?? '',
      gridStyleId: node.styleRefs?.layoutGrids ?? nodeGridStyleGet(storedPluginData, node.id) ?? '',
      textStyleId: node.kind === 'text' ? (node.styleRefs?.textStyle ?? '') : '',
      effectStyleId: node.styleRefs?.effects ?? '',
      boundVariables,
      characters: node.kind === 'text' ? node.text : '',
      fontSize: node.fontSize,
      fontName: textFont?.fontName ?? null,
      textAlignHorizontal: node.kind === 'text' ? ({ start: 'LEFT', center: 'CENTER', end: 'RIGHT', justify: 'JUSTIFIED' } as Record<string, string>)[node.textStyle?.align || 'start'] || 'LEFT' : null,
      textAlignVertical: node.kind === 'text' ? ({ top: 'TOP', center: 'CENTER', bottom: 'BOTTOM' } as Record<string, string>)[node.textStyle?.verticalAlign || 'top'] || 'TOP' : null,
      lineHeight: node.kind === 'text' ? figmaLineHeight(node.textStyle) : null,
      letterSpacing: node.kind === 'text' ? { unit: 'PIXELS', value: node.textStyle?.letterSpacing ?? 0 } : null,
      textCase: node.kind === 'text' ? toFigmaTextCase(node.textStyle?.textCase) : null,
      textDecoration: node.kind === 'text' ? (node.textRuns?.some(run => run.strikethrough) ? 'STRIKETHROUGH' : node.textRuns?.some(run => run.underline) ? 'UNDERLINE' : 'NONE') : null,
      textAutoResize: node.kind === 'text' ? textAutoResizeOf(node.textStyle, sizing) : null,
      paragraphSpacing: node.kind === 'text' ? node.textStyle?.paragraphSpacing ?? 0 : null,
      paragraphIndent: node.kind === 'text' ? node.textStyle?.paragraphIndent ?? 0 : null,
      absoluteRenderBounds: absoluteBox(id, node, doc, absolute),
      explicitVariableModes: node.instance && !node.instanceOrigin && Object.hasOwn(node.instance.overrides.$root || {}, 'variableModes')
        ? { ...(node.instance.overrides.$root.variableModes as Record<string, string>) }
        : { ...(node.variableModes ?? {}) },
      pointCount: node.points, innerRadius: node.innerRadius,
      ...(node.kind === 'ellipse' ? { arcData: node.arc
        ? { startingAngle: node.arc.startAngle, endingAngle: node.arc.startAngle + node.arc.sweepAngle, innerRadius: node.arc.innerRadius }
        : { startingAngle: 0, endingAngle: 2 * Math.PI, innerRadius: 0 } } : {}),
      parentId: parentId ?? null, parentIsPage: parentId === pageId,
      childIds: node.children, mainComponentId: node.instance?.componentId ?? null,
      ...(node.kind === 'text' ? { mixedTextProperties: mixedTextProperties(node, textSegmentHelpers(node)) } : {}),
    }
  }
  function pendingStyle(id: string) {
    for (let index = commands.length - 1; index >= 0; index--) {
      const command = commands[index]
      if ((command.type === 'styleCreate' || command.type === 'styleUpdate') && command.id === id) return command
    }
    return undefined
  }
  function styleRecord(id: string) {
    const styles = stagedView().document.designSystem?.styles
    if (!styles || !Object.hasOwn(styles, id)) return null
    const found = styles[id]
    return { id, name: found.name, kind: found.kind as 'paint' | 'text' | 'effect' | 'grid', value: found.value, strokes: found.strokes, bindings: found.bindings, hiddenFromPublishing: found.hiddenFromPublishing === true }
  }
  function resolveTextStyleFontSize(styleId: string): number {
    const stored = context.pluginStoreDirty ? context.pluginStore : readPluginData(currentDoc())
    const metaSize = textStyleMetaGet(stored, styleId)?.fontSize
    if (typeof metaSize === 'number' && Number.isFinite(metaSize) && metaSize >= 1 && metaSize <= 4096) return metaSize
    const fidelity = (currentDoc().designSystem?.sketchContainers?.sharedStyleFidelity as Record<string, { fontSize?: number }> | undefined)?.[styleId]
    if (typeof fidelity?.fontSize === 'number' && Number.isFinite(fidelity.fontSize) && fidelity.fontSize >= 1 && fidelity.fontSize <= 4096) return fidelity.fontSize
    for (const node of Object.values(currentDoc().nodes)) {
      if (node.kind === 'text' && node.styleRefs?.textStyle === styleId && Number.isFinite(node.fontSize) && node.fontSize >= 1) {
        return node.fontSize
      }
    }
    return 16
  }
  function styleView(id: string) {
    const style = styleRecord(id)
    const stored = context.pluginStoreDirty ? context.pluginStore : readPluginData(stagedView().document)
    if (!style) {
      const grid = gridStyleGet(stored, id)
      return grid ? legacyGridView(grid, styleDescriptionGet(stored, id) || grid.description) : null
    }
    const description = styleDescriptionGet(stored, style.id)
    if (style.kind === 'grid') return gridStyleView(style.id, { ...style, name: pluginStyleName(style.name) }, description, figmaDocumentColorSpace(stagedView().document))
    const text = style.kind === 'text' ? { ...defaultTextStyle(), ...(style.value as TextStyle) } : null
    const family = text ? familyOf(text.fontId) : ''
    const doc = stagedView().document
    const colorSpace = figmaDocumentColorSpace(doc)
    const palette = style.kind === 'paint' && Array.isArray(style.value) ? style.value as Paint[] : []
    const plain = style.kind === 'paint' && !style.strokes?.length && palette.every(p => p.kind === 'solid')
      && Object.keys(style.bindings ?? {}).every(path => /^fills\.\d+\.(?:color|opacity)$/.test(path))
    const designSystem = doc.designSystem
    const projected = plain && designSystem ? palette.map((p, index) => {
      const variable = style.bindings?.[`fills.${index}.color`]
      const resolved = variable ? safeResolveVariableValue(designSystem, variable, {}) : undefined
      return typeof resolved === 'string' ? { ...p, color: resolved } : p
    }) : palette
    const paintList = style.kind !== 'paint' ? [] : projected.length
      ? projected.flatMap(paint => toFigmaFills([paint], images, imageUrls, !style.strokes?.length && isImplicitGradient(paint) ? style.id : undefined, colorSpace))
      : style.strokes?.length ? toFigmaFills(style.strokes.map(s => s.paint), images, imageUrls, undefined, colorSpace) : []
    const stylePaints = style.kind === 'paint' && !style.strokes?.length
      ? attachFillBindings(paintList, style.bindings)
      : paintList
    const colorIds = plain ? palette.flatMap((_p, i) => {
      const id = style.bindings?.[`fills.${i}.color`]
      return id ? [{ type: 'VARIABLE_ALIAS', id }] : []
    }) : []
    const textMeta = style.kind === 'text' ? textStyleMetaGet(stored, style.id) : undefined
    return {
      id: style.id,
      type: style.kind === 'paint' ? 'PAINT' : style.kind === 'text' ? 'TEXT' : 'EFFECT',
      name: pluginStyleName(style.name),
      hiddenFromPublishing: style.hiddenFromPublishing === true,
      description,
      paints: stylePaints,
      ...(plain ? { boundVariables: colorIds.length ? { color: colorIds } : {} } : {}),
      effects: style.kind === 'effect' && Array.isArray(style.value) ? toFigmaEffects(style.value as Effect[], figmaDocumentColorSpace(stagedView().document)) : [],
      fontName: text ? { family, style: formatFontStyle(text.weight, Boolean(text.italic)) } : null,
      fontSize: text ? resolveTextStyleFontSize(style.id) : 16,
      letterSpacing: text ? { unit: 'PIXELS', value: text.letterSpacing } : null,
      lineHeight: text ? figmaLineHeight(text) : null,
      textCase: text ? toFigmaTextCase(text.textCase) : null,
      textDecoration: textMeta?.textDecoration ?? 'NONE',
      textAlignHorizontal: text ? ({ start: 'LEFT', center: 'CENTER', end: 'RIGHT', justify: 'JUSTIFIED' } as Record<string, string>)[text.align] || 'LEFT' : null,
      textAlignVertical: text ? ({ top: 'TOP', center: 'CENTER', bottom: 'BOTTOM' } as Record<string, string>)[text.verticalAlign || 'top'] || 'TOP' : null,
      textAutoResize: text ? (text.wrap ? 'HEIGHT' : 'WIDTH_AND_HEIGHT') : null,
      paragraphSpacing: text?.paragraphSpacing ?? 0,
      paragraphIndent: text?.paragraphIndent ?? 0,
    }
  }
  function writeStyle(id: string, patch: { name?: string; value?: unknown; strokes?: Stroke[]; bindings?: Record<string, string>; hiddenFromPublishing?: boolean }) {
    const pending = pendingStyle(id)
    if (pending) {
      if (patch.name !== undefined) pending.name = patch.name
      if (patch.value !== undefined) pending.value = patch.value
      if (patch.strokes !== undefined) pending.strokes = patch.strokes
      if (patch.bindings !== undefined) pending.bindings = patch.bindings
      if (patch.hiddenFromPublishing !== undefined) pending.hiddenFromPublishing = patch.hiddenFromPublishing
      markCommandsDirty()
      return
    }
    ensureRoom()
    commands.push({ type: 'styleUpdate', id, ...patch })
    markCommandsDirty()
  }
  function patchStyle(id: string, body: Record<string, unknown>) {
    const current = styleRecord(id)
    if (!current) throw new PluginApiError('not_found', 'Style does not exist')
    if (body.name !== undefined) writeStyle(id, { name: shortText(body.name, 'name', 200) })
    if (body.hiddenFromPublishing !== undefined) {
      if (typeof body.hiddenFromPublishing !== 'boolean') throw new PluginApiError('invalid_value', 'hiddenFromPublishing must be a boolean')
      writeStyle(id, { hiddenFromPublishing: body.hiddenFromPublishing })
    }
    if (body.description !== undefined) {
      loadPluginStore()
      styleDescriptionSet(context.pluginStore, id, shortText(body.description, 'description', 1000))
      context.pluginStoreDirty = true
      markCommandsDirty()
    }
    if (current.kind === 'grid') {
      if (body.layoutGrids !== undefined) {
        writeStyle(id, { value: figmaLayoutGridsToDocument(validateLayoutGrids(body.layoutGrids), figmaDocumentColorSpace(stagedView().document)) })
      }
      return null
    }
    if (current.kind === 'paint' && body.paints !== undefined) {
      const doc = stagedView().document
      const colorSpace = figmaDocumentColorSpace(doc)
      const previous = Array.isArray(current.value) ? current.value as Paint[] : []
      const existing = Array.isArray(current.strokes) && current.strokes.length > 0 ? current.strokes : null
      const plain = !existing && previous.every(p => p.kind === 'solid')
        && Object.keys(current.bindings ?? {}).every(path => /^fills\.\d+\.(?:color|opacity)$/.test(path))
        && Array.isArray(body.paints) && body.paints.every(p => p && typeof p === 'object' && (p as { type?: unknown }).type === 'SOLID')
      const bindingWrites = !existing && Array.isArray(body.paints)
        ? fillBindingWrites(body.paints as unknown[], current.bindings)
        : []
      const literal = mapFills(body.paints, images, colorSpace, !existing ? variable => colorVariableAlphas(doc, commands, variable, undefined, colorSpace) : undefined)
      const mapped = !plain && !existing && Array.isArray(current.value)
        ? preserveExplicitGradientNoops(
            body.paints,
            preserveImplicitGradientOrigins(body.paints, literal, previous, id, colorSpace),
            previous,
            colorSpace,
            current.bindings,
          )
        : literal
      let bindings: Record<string, string> | undefined
      if (!existing && (plain || bindingWrites.length > 0)) {
        bindings = { ...current.bindings }
        for (const { path, variableId } of bindingWrites) {
          if (variableId === null) delete bindings[path]
          else bindings[path] = variableId
        }
      }
      if (plain) {
        // PaintStyle getters use the default variable mode. An unchanged guest
        // view must preserve the authored fallback paint and local opacity.
        const view = styleView(id)
        const original = view && 'paints' in view ? view.paints as Array<Record<string, unknown>> : []
        for (let index = 0; index < mapped.length; index++) {
          const value = (body.paints as Array<Record<string, unknown>>)[index], old = original?.[index]
          if (!old || !previous[index]) continue
          if (JSON.stringify(value.boundVariables ?? {}) !== JSON.stringify(old.boundVariables ?? {})) continue
          if (JSON.stringify(value.color) === JSON.stringify(old.color) && (value.opacity ?? 1) === old.opacity &&
              (value.visible ?? true) === old.visible && (value.blendMode ?? 'NORMAL') === old.blendMode) mapped[index] = previous[index]
        }
      }
      let strokes: Stroke[] | undefined
      if (existing) {
        // Full Sketch/Sketch-style stroke styles own their geometry; recoloring
        // a palette updates paints per stroke without collapsing widths/align/dash.
        strokes = mapped.length
          ? existing.map((st, index) => ({ ...structuredClone(st), paint: structuredClone(mapped[Math.min(index, mapped.length - 1)]) }))
          : []
        const base = existing[existing.length - 1]
        for (let index = existing.length; index < mapped.length; index++) {
          strokes.push({ ...(base ? structuredClone(base) : blankStroke(1)), id: uid(), paint: structuredClone(mapped[index]) })
        }
      }
      writeStyle(id, { value: mapped, ...(strokes ? { strokes } : {}), ...(bindings !== undefined ? { bindings } : {}) })
    }
    if (current.kind === 'effect' && body.effects !== undefined) writeStyle(id, { value: mapEffects(body.effects, figmaDocumentColorSpace(stagedView().document)) })
    if (current.kind === 'text') {
      const text = { ...defaultTextStyle(), ...(typeof current.value === 'object' && current.value ? current.value as TextStyle : {}) }
      let changed = false
      let currentFontSize = resolveTextStyleFontSize(id)
      if (body.fontSize !== undefined) {
        currentFontSize = finite(body.fontSize, 'fontSize', 1, 4096)
        loadPluginStore()
        textStyleMetaSet(context.pluginStore, id, { fontSize: currentFontSize })
        context.pluginStoreDirty = true
        markCommandsDirty()
      }
      if (body.textDecoration !== undefined) {
        if (body.textDecoration !== 'NONE' && body.textDecoration !== 'UNDERLINE' && body.textDecoration !== 'STRIKETHROUGH')
          throw new PluginApiError('unsupported_api', `textDecoration ${String(body.textDecoration)} is not available`)
        loadPluginStore()
        textStyleMetaSet(context.pluginStore, id, { textDecoration: body.textDecoration })
        context.pluginStoreDirty = true
        markCommandsDirty()
      }
      if (body.fontName !== undefined) {
        const font = record(body.fontName, 'fontName')
        const resolved = requireFont(shortText(font.family, 'fontName.family', 200), shortText(String(font.style ?? 'Regular'), 'fontName.style', 80))
        text.fontId = resolved.fontId
        text.weight = resolved.weight
        if (resolved.italic) text.italic = true
        else delete text.italic
        changed = true
      }
      if (body.letterSpacing !== undefined) { text.letterSpacing = letterSpacingOf(body.letterSpacing, currentFontSize); changed = true }
      if (body.lineHeight !== undefined) { applyLineHeightStyle(text, body.lineHeight, currentFontSize); changed = true }
      if (body.paragraphSpacing !== undefined) { text.paragraphSpacing = finite(body.paragraphSpacing, 'paragraphSpacing', 0, 10000); changed = true }
      if (body.paragraphIndent !== undefined) { text.paragraphIndent = finite(body.paragraphIndent, 'paragraphIndent', -10000, 10000); changed = true }
      if (body.textCase !== undefined) {
        text.textCase = parseFigmaTextCase(body.textCase)
        changed = true
      }
      if (body.textAlignHorizontal !== undefined) {
        const modes: Record<string, TextStyle['align']> = { LEFT: 'start', CENTER: 'center', RIGHT: 'end', JUSTIFIED: 'justify' }
        const raw = typeof body.textAlignHorizontal === 'string' ? body.textAlignHorizontal : ''
        const align = Object.hasOwn(modes, raw) ? modes[raw] : undefined
        if (!align) throw new PluginApiError('unsupported_api', `textAlignHorizontal ${String(body.textAlignHorizontal)} is not available`)
        text.align = align
        changed = true
      }
      if (body.textAlignVertical !== undefined) {
        const modes: Record<string, NonNullable<TextStyle['verticalAlign']>> = { TOP: 'top', CENTER: 'center', BOTTOM: 'bottom' }
        const raw = typeof body.textAlignVertical === 'string' ? body.textAlignVertical : ''
        const verticalAlign = Object.hasOwn(modes, raw) ? modes[raw] : undefined
        if (!verticalAlign) throw new PluginApiError('unsupported_api', `textAlignVertical ${String(body.textAlignVertical)} is not available`)
        text.verticalAlign = verticalAlign
        changed = true
      }
      if (body.textAutoResize !== undefined) {
        const raw = typeof body.textAutoResize === 'string' ? body.textAutoResize : ''
        if (raw === 'WIDTH_AND_HEIGHT' || raw === 'TRUNCATE') text.wrap = false
        else if (raw === 'HEIGHT' || raw === 'NONE') text.wrap = true
        else throw new PluginApiError('unsupported_api', `textAutoResize ${String(body.textAutoResize)} is not available`)
        changed = true
      }
      if (changed) writeStyle(id, { value: text })
    }
    return null
  }
  function variableKind(value: unknown) {
    const modes: Record<string, 'color' | 'number' | 'boolean' | 'string'> = {
      COLOR: 'color', FLOAT: 'number', NUMBER: 'number', BOOLEAN: 'boolean', STRING: 'string',
    }
    const raw = String(value)
    const kind = Object.hasOwn(modes, raw) ? modes[raw] : undefined
    if (!kind) throw new PluginApiError('unsupported_api', `Variable type ${raw} is not available`)
    return kind
  }
  function variableDefault(kind: 'color' | 'number' | 'boolean' | 'string') {
    if (kind === 'color') return '#000000'
    if (kind === 'number') return 0
    if (kind === 'boolean') return false
    return ''
  }
  function variableValue(value: unknown, kind: 'color' | 'number' | 'boolean' | 'string') {
    if (value && typeof value === 'object' && 'type' in value && value.type === 'VARIABLE_ALIAS') {
      return { alias: shortText('id' in value ? value.id : null, 'alias id', 128) }
    }
    if (kind === 'color') {
      const doc = currentDoc()
      if (typeof value === 'string') {
        const color = shortText(value, 'color', 256)
        if (!validColor(color, !!doc.colorManagement)) {
          throw new PluginApiError('invalid_value', 'color must be a valid #RRGGBB or document-supported color() value')
        }
        return color
      }
      return figmaColorToDocumentColor(value, figmaDocumentColorSpace(doc))
    }
    if (kind === 'number') return finite(value, 'value', -1e7, 1e7)
    if (kind === 'boolean') return boolean(value, 'value')
    return shortText(value, 'value', 100_000)
  }
  function collectionModes(id: string) {
    const collections = stagedView().document.designSystem?.collections
    const found = collections && Object.hasOwn(collections, id) ? collections[id] : undefined
    if (!found) throw new PluginApiError('not_found', 'Variable collection does not exist')
    return found.modes
  }
  function variableInfoOf(id: string): { kind: 'color' | 'number' | 'boolean' | 'string'; collectionId: string } {
    const variables = stagedView().document.designSystem?.variables
    const found = variables && Object.hasOwn(variables, id) ? variables[id] : undefined
    if (!found || !exposedVariableKind(found.kind)) throw new PluginApiError('not_found', 'Variable does not exist')
    return { kind: found.kind, collectionId: found.collection }
  }
  const pluginVariableType = { color: 'COLOR', number: 'FLOAT', boolean: 'BOOLEAN', string: 'STRING' } as const
  function exposedVariableKind(kind: string): kind is keyof typeof pluginVariableType {
    return Object.hasOwn(pluginVariableType, kind)
  }
  // FD canonicalizes map keys on reload, so enumeration cannot follow the
  // transient insertion order. Names give meaningful, locale-independent order.
  function compareNamedEntry([leftId, left]: [string, { name: string }], [rightId, right]: [string, { name: string }]) {
    if (left.name !== right.name) return left.name < right.name ? -1 : 1
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
  }
  function collectionView(id: string) {
    const ds = stagedView().document.designSystem
    const found = ds?.collections && Object.hasOwn(ds.collections, id) ? ds.collections[id] : undefined
    if (!found) return null
    const variableIds = Object.entries(ds?.variables ?? {})
      .filter(([, item]) => item.collection === id && exposedVariableKind(item.kind))
      .sort(compareNamedEntry)
      .map(([vid]) => vid)
    return {
      id,
      name: found.name,
      hiddenFromPublishing: found.hiddenFromPublishing === true,
      defaultModeId: found.defaultMode,
      modes: found.modes.map(name => ({ modeId: name, name })),
      variableIds,
    }
  }
  function variableView(id: string, includeValues: boolean) {
    const variables = stagedView().document.designSystem?.variables
    if (!variables || !Object.hasOwn(variables, id)) return null
    const found = variables[id]
    if (!exposedVariableKind(found.kind)) return null
    const resolvedType = pluginVariableType[found.kind]
    const info = {
      id,
      name: found.name,
      hiddenFromPublishing: found.hiddenFromPublishing === true,
      description: found.description ?? '',
      scopes: found.scopes ? [...found.scopes] : ['ALL_SCOPES'],
      codeSyntax: found.codeSyntax ? { ...found.codeSyntax } : {},
      collectionId: found.collection,
      resolvedType,
    }
    if (!includeValues) return info
    const valuesByMode = Object.fromEntries(Object.entries(found.values).map(([modeName, value]) => {
      if (typeof value === 'object') return [modeName, { type: 'VARIABLE_ALIAS', id: value.alias }]
      if (found.kind === 'color' && typeof value === 'string') return [modeName, hexToFigmaColor(value, figmaDocumentColorSpace(stagedView().document))]
      return [modeName, value]
    }))
    return { ...info, valuesByMode }
  }
  function consumerModes(doc: DesignDocument, nodeId: string, parents: Map<string, string>) {
    // Use one witnessed hierarchy for both page ownership and ancestor
    // modes. A truncated path could silently substitute the default mode.
    const chain: string[] = []
    const seen = new Set<string>()
    let current: string | undefined = nodeId
    while (current && Object.hasOwn(doc.nodes, current)) {
      if (seen.has(current)) throw new PluginApiError('invalid_value', 'Invalid consumer hierarchy')
      seen.add(current)
      chain.push(current)
      current = parents.get(current)
    }
    const page = doc.pages.find(item => item.id === current)
    if (!page) throw new PluginApiError('not_found', 'Consumer page does not exist')
    const modes: Record<string, string> = { ...doc.designSystem?.activeModes, ...page.variableModes }
    chain.reverse()
    for (const currentId of chain) {
      const item = doc.nodes[currentId]
      const root = item.instance?.overrides.$root
      if (root && Object.hasOwn(root, 'variableModes')) {
        Object.assign(modes, root.variableModes as Record<string, string>)
        continue
      }
      if (item.instance) {
        const template = doc.nodes[item.instance.componentId]
        if (template?.variableModes) Object.assign(modes, template.variableModes)
      }
      if (item.variableModes) Object.assign(modes, item.variableModes)
    }
    return modes
  }
  function variableForConsumer(id: string, nodeId: string) {
    const { document: doc } = stagedView()
    const system = doc.designSystem
    if (!system || !Object.hasOwn(system.variables, id))
      throw new PluginApiError('not_found', 'Variable does not exist')
    if (!Object.hasOwn(doc.nodes, nodeId)) throw new PluginApiError('not_found', 'Consumer node does not exist')
    const variable = system.variables[id]
    if (!exposedVariableKind(variable.kind)) throw new PluginApiError('not_found', 'Variable does not exist')
    const parents = findParentInDoc(doc, nodeId).parents
    const modes = consumerModes(doc, nodeId, parents)
    const collectionId = resolveConsumerVariableCollection(doc, id, nodeId, parents)
    let resolved: string | number | boolean
    try {
      resolved = resolveVariableValue(system, id, modes, new Set(), collectionId)
    } catch {
      throw new PluginApiError('invalid_value', 'Variable value could not be resolved')
    }
    return {
      resolvedType: pluginVariableType[variable.kind],
      value: variable.kind === 'color' && typeof resolved === 'string' ? hexToFigmaColor(resolved, figmaDocumentColorSpace(doc)) : resolved,
    }
  }
  return { absoluteBox, nodeView, styleRecord, styleView, writeStyle, patchStyle, variableKind, variableDefault, variableValue, collectionModes, variableInfoOf, exposedVariableKind, compareNamedEntry, collectionView, variableView, variableForConsumer }
}
