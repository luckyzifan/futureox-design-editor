import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react'
import {
  AlignCenterHorizontal,
  AlignHorizontalDistributeCenter,
  AlignLeft,
  AlignRight,
  AlignVerticalDistributeCenter,
  AlignVerticalJustifyCenter,
  ArrowDownToLine,
  ArrowUpToLine,
  Component,
  FileText,
  ImagePlus,
  Search,
  SlidersHorizontal,
  StickyNote,
} from 'lucide-react'
import { alignSelection, type alignmentAvailability } from './alignment-availability'
import { figmaCommandTools, figmaDrawDocksFreehandOptions, figmaDrawUtilityTools, figmaToolbarTools } from './app-tool-catalog'
import { boardShortcutContext, boardToolNames, type BoardTool } from './board-tools'
import { canvasPhrase, type canvasText } from './canvas-interface-messages'
import { lockedSelectionIds } from './canvas-menu-model'
import { toolGlyph, type GlyphIcon } from './chrome-icons'
import { requestCommandSearch } from './command-search-session'
import type { DesignToolsTab } from './DesignTools'
import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { useEditorReadOnly } from './editor-selectors'
import { DesignToolbar, ToolPopover } from './EditorChrome'
import type { Editor, EditorState, Tool } from './engine'
import { setFigmaDevMode } from './figma-dev-mode'
import { setFigmaDrawMode } from './figma-toolbelt'
import { DrawPencilToolbar, FigmaToolbeltMode } from './FigmaDrawTools'
import { CanvasFreehandToolbar } from './CanvasFreehandToolbar'
import { FigmaVectorEditToolbar } from './FigmaVectorEditToolbar'
import { finishImageCropEdit, requestPlaceImagePicker } from './image-editing'
import type { InterfaceLocale } from './interface-preference'
import type { SourceWorkspace } from './LargeDocumentWorkspace'
import type { DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { shortcutLabel, shortcutLabels, toolAriaShortcut, toolShortcutLabel, type ShortcutContext } from './shortcut-profiles'
import { isSpecification, specificationText } from './specifications'
import { cancelToolActivation } from './tool-activation'
import { localizedToolLabel } from './tool-registry'
import { utilityToolNames } from './utility-tools'
import { VectorEditBar } from './VectorEditOverlay'
import { MultiEditVariantsButton } from './MultiEditVariantsButton'
import './figma-vector-edit.css'

export type ToolbarToolItem = { id: Tool; label: string; key: string; icon: GlyphIcon }
export type ToolbarMenuName = 'move' | 'regions' | 'shapes' | 'drawing' | 'utility' | 'commands'

export type AppDesignToolbarProps = {
  editor: Editor
  state: Omit<EditorState, 'view'>
  locale: InterfaceLocale
  english: boolean
  toolbarText: (typeof canvasText)[InterfaceLocale]
  shortcutContext: ShortcutContext
  ready: boolean
  showHome: boolean
  source: SourceWorkspace | undefined
  largeDocument: unknown
  toolbarDisabled: boolean
  figmaDev: boolean
  figmaDraw: boolean
  figmaDesignTools: boolean
  figmaVectorEdit: boolean
  figmaViewsFloat: boolean
  dockedVector: DesignNode | null
  tools: ToolbarToolItem[]
  shapeTools: ToolbarToolItem[]
  drawingTools: ToolbarToolItem[]
  utilityTools: ToolbarToolItem[]
  moveTool: ToolbarToolItem
  regionTool: ToolbarToolItem
  shapeTool: ToolbarToolItem
  drawingTool: ToolbarToolItem
  utilityTool: ToolbarToolItem
  showMove: boolean
  showRegions: boolean
  showShapes: boolean
  showDrawing: boolean
  showUtility: boolean
  showCommands: boolean
  showAnimation: boolean
  commandSearchOpen: boolean
  commandSearchLabel: string
  alignment: ReturnType<typeof alignmentAvailability>
  resourcesLabel: string
  handToolLabel: string
  codeToolLabel: string
  sidebarUtilities?: boolean
  codeToolKey: string
  placeVideoInput: RefObject<HTMLInputElement | null>
  chooseTool: (tool: Tool) => void
  exitVectorEdit: () => void
  openToolbarMenu: (name: ToolbarMenuName, open: boolean) => void
  setShowMove: Dispatch<SetStateAction<boolean>>
  setShowRegions: Dispatch<SetStateAction<boolean>>
  setShowShapes: Dispatch<SetStateAction<boolean>>
  setShowDrawing: Dispatch<SetStateAction<boolean>>
  setShowUtility: Dispatch<SetStateAction<boolean>>
  setShowCommands: Dispatch<SetStateAction<boolean>>
  setShowFramePresets: Dispatch<SetStateAction<'create' | 'apply' | null>>
  setShowShapeBuilder: Dispatch<SetStateAction<boolean>>
  setShowTools: Dispatch<SetStateAction<false | DesignToolsTab>>
  setShowAnimation: Dispatch<SetStateAction<boolean>>
  insertSpecification: () => void
  insertResource: () => void
  commandDisabled: (command: EditorCommand) => boolean
  action: (label: string, Icon: GlyphIcon, fn: () => void, disabled?: boolean, menuItem?: boolean) => ReactNode
}

export function AppDesignToolbar({
  editor,
  state: s,
  locale,
  english,
  toolbarText,
  shortcutContext,
  ready,
  showHome,
  source,
  largeDocument,
  toolbarDisabled,
  figmaDev,
  figmaDraw,
  figmaDesignTools,
  figmaVectorEdit,
  figmaViewsFloat,
  dockedVector,
  tools,
  shapeTools,
  drawingTools,
  utilityTools,
  moveTool,
  regionTool,
  shapeTool,
  drawingTool,
  utilityTool,
  showMove,
  showRegions,
  showShapes,
  showDrawing,
  showUtility,
  showCommands,
  showAnimation,
  commandSearchOpen,
  commandSearchLabel,
  alignment,
  resourcesLabel,
  handToolLabel,
  codeToolLabel,
  sidebarUtilities,
  codeToolKey,
  placeVideoInput,
  chooseTool,
  exitVectorEdit,
  openToolbarMenu,
  setShowMove,
  setShowRegions,
  setShowShapes,
  setShowDrawing,
  setShowUtility,
  setShowCommands,
  setShowFramePresets,
  setShowShapeBuilder,
  setShowTools,
  setShowAnimation,
  insertSpecification,
  insertResource,
  commandDisabled,
  action,
}: AppDesignToolbarProps) {
  const quickInsertKey = shortcutLabel('open-quick-insert', shortcutContext)
  const MoveIcon = moveTool.icon
  const RegionIcon = regionTool.icon
  const ShapeIcon = shapeTool.icon
  const DrawingIcon = drawingTool.icon
  const editorReadOnly = useEditorReadOnly(editor)
  const parents = editor.parentMap(s.doc)
  const protectedPage = isProtectedPage(s.doc, s.page)
  const protectedScope = createProtectedNodeScope(s.doc, parents)
  const hasProtectedSelection = s.selection.some(id => protectedNodeReason(s.doc, id, protectedScope) !== null)
  const hasLockedSelection = lockedSelectionIds(editor).length > 0
  const mutationBlocked = toolbarDisabled || s.busy || editorReadOnly || figmaDev || protectedPage
  const selectionMutationBlocked = mutationBlocked || hasLockedSelection || hasProtectedSelection

  return (
    <DesignToolbar disabled={toolbarDisabled} className={figmaDraw && !figmaDev ? 'figma-workspace-tools figma-draw-toolbelt' : 'figma-workspace-tools'}>
      {!figmaDev && <>
        {!figmaVectorEdit && ready && !showHome && !source?.nativeCanvas && !source?.openingPreview && !editor.interactionActive && ['rectangle', 'ellipse', 'polygon', 'star', 'frame', 'section', 'slice', 'line', 'arrow', 'pen', 'eraser'].includes(s.tool) && (
          <div className="creation-tool-hint" role="status">
            <b>{localizedToolLabel(s.tool, locale)}</b>
            <span>{s.tool === 'pen' ? canvasPhrase('penToolHint', locale, shortcutContext.uiMode ?? 'figma', shortcutContext.platform) : s.tool === 'eraser' ? toolbarText.eraserToolHint : s.tool === 'line' || s.tool === 'arrow' ? toolbarText.creationHintLine : toolbarText.creationHint}</span>
          </div>
        )}
        <div className="tool-group">
          <ToolPopover label={toolbarText.moveTools} icon={<MoveIcon size={16} />} open={showMove} onOpenChange={open => openToolbarMenu('move', open)}
            primary={{ label: moveTool.label, title: `${moveTool.label}${moveTool.key ? ` (${moveTool.key})` : ''}`, active: s.tool === moveTool.id, onClick: () => chooseTool(moveTool.id) }}>
            {tools.filter(({ id }) => ['select', 'hand', 'scale'].includes(id)).map(({ id, label, key, icon: Icon }) => (
              <button type="button" role="menuitemradio" tabIndex={-1} key={id} aria-label={label} aria-checked={moveTool.id === id} onClick={() => { chooseTool(id); setShowMove(false) }}><Icon size={16} /><span>{label}</span><kbd>{key}</kbd></button>
            ))}
          </ToolPopover>
          <ToolPopover label={toolbarText.regionTools} icon={<RegionIcon size={16} />} open={showRegions} onOpenChange={open => openToolbarMenu('regions', open)}
            primary={{ label: regionTool.label, title: `${regionTool.label}${regionTool.key ? ` (${regionTool.key})` : ''}`, active: s.tool === regionTool.id, onClick: () => chooseTool(regionTool.id) }}>
            {(['frame', 'section', 'slice'] as const).map(id => tools.find(tool => tool.id === id)!).map(({ id, label, key, icon: Icon }) => {
              const displayKey = id === 'frame' ? key.split(' / ')[0] : key
              return <button type="button" role="menuitemradio" tabIndex={-1} key={id} aria-label={label} aria-checked={regionTool.id === id} onClick={() => { chooseTool(id); setShowRegions(false) }}><Icon size={16} /><span>{label}</span><kbd>{displayKey}</kbd></button>
            })}
          </ToolPopover>
          <ToolPopover label={toolbarText.shapeTools} icon={<ShapeIcon size={16} />} open={showShapes} onOpenChange={open => openToolbarMenu('shapes', open)}
            primary={{ label: shapeTool.label, title: `${shapeTool.label}${shapeTool.key ? ` (${shapeTool.key})` : ''}`, active: s.tool === shapeTool.id, onClick: () => chooseTool(shapeTool.id) }}>
            {shapeTools.map(({ id, label, key, icon: Icon }) => (
              <button type="button" role="menuitemradio" tabIndex={-1} key={id} aria-label={label} aria-checked={shapeTool.id === id} onClick={() => { chooseTool(id); setShowShapes(false) }}><Icon size={16} /><span>{label}</span><kbd>{key}</kbd></button>
            ))}
            <button type="button" role="menuitem" tabIndex={-1} disabled={mutationBlocked} onClick={() => {
              if (mutationBlocked || !commitPendingEdits(editor)) return
              setShowShapes(false)
              finishImageCropEdit(editor)
              requestPlaceImagePicker()
            }}>
              <ImagePlus size={16} /><span>{english ? 'Image/video…' : '置入图片 / 视频…'}</span><kbd>{shortcutLabel('place-image', shortcutContext)}</kbd>
            </button>
          </ToolPopover>
          {figmaDraw && tools.filter(({ id }) => id === 'pencil' || id === 'brush').map(({ id, label, key, icon: Icon }) =>
            <button key={id} type="button" aria-label={label} aria-pressed={s.tool === id}
              aria-keyshortcuts={key || undefined} data-tooltip={key ? `${label} (${key})` : label}
              className={s.tool === id ? 'active' : undefined}
              onClick={() => chooseTool(id)}><Icon size={16} aria-hidden="true" /></button>)}
          {figmaDraw && (() => {
            const sbLabel = localizedToolLabel('shape-builder', locale, '形状构建器')
            const sbKey = toolShortcutLabel('shape-builder', shortcutContext)
            const SbIcon = toolGlyph['shape-builder']
            return <button type="button" data-testid="draw-shape-builder-tool" aria-label={sbLabel}
              aria-pressed={s.tool === 'shape-builder'} aria-keyshortcuts={sbKey || undefined}
              data-tooltip={sbKey ? `${sbLabel} (${sbKey})` : sbLabel}
              className={s.tool === 'shape-builder' ? 'active' : undefined}
              onClick={() => chooseTool('shape-builder')}><SbIcon size={16} aria-hidden="true" /></button>
          })()}
          {figmaDraw && (() => {
            const widthLabel = localizedToolLabel('width', locale, '宽度')
            const widthKey = toolShortcutLabel('width', shortcutContext)
            const widthAria = toolAriaShortcut('width', shortcutContext)
            const WidthIcon = toolGlyph.width
            return <button type="button" data-testid="draw-width-tool" aria-label={widthLabel}
              aria-pressed={s.tool === 'width'} aria-keyshortcuts={widthAria || undefined}
              data-tooltip={widthKey ? `${widthLabel} (${widthKey})` : widthLabel}
              className={s.tool === 'width' ? 'active' : undefined} disabled={toolbarDisabled}
              onClick={() => chooseTool('width')}><WidthIcon size={16} aria-hidden="true" /></button>
          })()}
          <ToolPopover label={figmaDesignTools ? toolbarText.creationTools : toolbarText.drawingTools} icon={<DrawingIcon size={16} />} open={showDrawing} onOpenChange={open => openToolbarMenu('drawing', open)}
            primary={figmaDraw ? undefined : { label: drawingTool.label, title: `${drawingTool.label}${drawingTool.key ? ` (${drawingTool.key})` : ''}`, active: s.tool === drawingTool.id, onClick: () => chooseTool(drawingTool.id) }}>
            {drawingTools.map(({ id, label, key, icon: Icon }) => (
              <button type="button" role="menuitemradio" tabIndex={-1} key={id} aria-label={label} aria-checked={drawingTool.id === id} onClick={() => { chooseTool(id); setShowDrawing(false) }}><Icon size={16} /><span>{label}</span><kbd>{key}</kbd></button>
            ))}
            {!figmaDesignTools && <>
              {figmaDrawUtilityTools.map(id => <button type="button" role="menuitem" tabIndex={-1} key={id} aria-label={localizedToolLabel(id, locale, utilityToolNames[id])} onClick={() => { chooseTool(id); setShowDrawing(false) }}>{localizedToolLabel(id, locale, utilityToolNames[id])}</button>)}
              <button type="button" role="menuitem" tabIndex={-1} disabled={selectionMutationBlocked || s.selection.length !== 1 || !editor.topSelection().includes(s.selection[0]) || ['frame', 'section', 'group', 'text'].includes(s.doc.nodes[s.selection[0]]?.kind)} onClick={() => { if (selectionMutationBlocked || !commitPendingEdits(editor)) return; editor.set({ tool: 'vector', editingVertex: null }); setShowDrawing(false) }}>{toolbarText.editVector}</button>
              <button type="button" role="menuitem" tabIndex={-1} disabled={commandDisabled('outline-stroke')} onClick={() => { void dispatchEditorCommand(editor, 'outline-stroke'); setShowDrawing(false) }}>{toolbarText.outlineStroke}</button>
            </>}
          </ToolPopover>
          <button type="button" data-tooltip={`${localizedToolLabel('text', locale, '文字')}${toolShortcutLabel('text', shortcutContext) ? ` (${toolShortcutLabel('text', shortcutContext)})` : ''}`} aria-label={localizedToolLabel('text', locale, '文字')} aria-pressed={s.tool === 'text'} className={s.tool === 'text' ? 'active' : ''} onClick={() => chooseTool('text')}><toolGlyph.text size={16} /></button>
          {!figmaDraw && (() => {
            const label = localizedToolLabel('sticky', locale, '便签')
            const boardContext = { ...shortcutContext, figjam: boardShortcutContext(s.tool, s.selection, s.doc) }
            const key = toolShortcutLabel('sticky', boardContext)
            const aria = toolAriaShortcut('sticky', boardContext)
            return <button type="button" data-testid="figma-sticky-tool" aria-label={label}
              data-tooltip={key ? `${label} (${key})` : label}
              aria-keyshortcuts={aria || undefined} aria-pressed={s.tool === 'sticky'}
              className={s.tool === 'sticky' ? 'active' : undefined} disabled={toolbarDisabled}
              onClick={() => chooseTool('sticky')}><StickyNote size={16} aria-hidden="true" /></button>
          })()}
          <button type="button" data-testid="canvas-specification"
            data-tooltip={s.selection.length === 1 && isSpecification(s.doc.nodes[s.selection[0]]) ? specificationText[locale].edit : specificationText[locale].insert}
            aria-label={s.selection.length === 1 &&
            isSpecification(s.doc.nodes[s.selection[0]]) ? specificationText[locale].edit : specificationText[locale].insert}
            disabled={toolbarDisabled || !!source || !!largeDocument || (!(s.selection.length === 1 && isSpecification(s.doc.nodes[s.selection[0]])) && (editor.readOnly || figmaDev))} onClick={insertSpecification}>
            <FileText size={16} aria-hidden="true" />
          </button>
          <button type="button" data-tooltip={`${localizedToolLabel('comments', locale, '评论')}${toolShortcutLabel('comments', shortcutContext) ? ` (${toolShortcutLabel('comments', shortcutContext)})` : ''}`} aria-label={localizedToolLabel('comments', locale, '评论')} aria-pressed={s.tool === 'comments'} className={s.tool === 'comments' ? 'active' : ''} onClick={() => chooseTool('comments')}><toolGlyph.comments size={16} /></button>
          {figmaDesignTools && !figmaDev && <MultiEditVariantsButton editor={editor} locale={locale} />}
        </div>
        <i />
        <div className="tool-group">
          <button type="button" aria-label={resourcesLabel} data-tooltip={quickInsertKey ? `${resourcesLabel} (${quickInsertKey})` : resourcesLabel}
            aria-haspopup="dialog" onClick={insertResource}><Component size={16} aria-hidden="true" /></button>
          <ToolPopover label={toolbarText.arrangeAndEdit} icon={<SlidersHorizontal size={16} />} open={showCommands} onOpenChange={open => openToolbarMenu('commands', open)}>
            {action('撤销', toolGlyph.undo, () => { void dispatchEditorCommand(editor, 'undo'); setShowCommands(false) }, !editor.canUndo || s.busy || editorReadOnly || figmaDev, true)}
            {action('重做', toolGlyph.redo, () => { void dispatchEditorCommand(editor, 'redo'); setShowCommands(false) }, !editor.canRedo || s.busy || editorReadOnly || figmaDev, true)}
            {figmaCommandTools.map(id => <button type="button" role="menuitem" tabIndex={-1} key={id} aria-label={localizedToolLabel(id, locale, utilityToolNames[id])} onClick={() => { chooseTool(id); setShowCommands(false) }}>{localizedToolLabel(id, locale, utilityToolNames[id])}</button>)}
            <strong>{toolbarText.whiteboardAndResponsive}</strong>{(Object.entries(boardToolNames) as [BoardTool, string][]).map(([id, label]) => { const itemLabel = localizedToolLabel(id, locale, label), itemKey = toolShortcutLabel(id, shortcutContext); return <button type="button" role="menuitem" tabIndex={-1} key={id} aria-label={itemLabel} onClick={() => { chooseTool(id); setShowCommands(false) }}><span>{itemLabel}</span>{itemKey ? <kbd>{itemKey}</kbd> : null}</button> })}
            {/* With the sidebar collapsed, keep utility tools in this menu rather than adding top-level toolbar controls. */}
            {!sidebarUtilities && <><strong>{toolbarText.utilityTools}</strong>{utilityTools.map(({ id, label, key, icon: Icon }) => (
              <button type="button" role="menuitemradio" tabIndex={-1} key={id} aria-label={label} aria-checked={utilityTool.id === id} onClick={() => { chooseTool(id); setShowCommands(false) }}><Icon size={16} aria-hidden="true" /><span>{label}</span>{key ? <kbd>{key}</kbd> : null}</button>
            ))}</>}
            <strong>{toolbarText.alignAndDistribute}</strong><div className="arrangement-grid">
              {action('左对齐', AlignLeft, () => alignSelection(editor, 'x', 'start'), !alignment.align, true)}
              {action('水平居中', AlignCenterHorizontal, () => alignSelection(editor, 'x', 'center'), !alignment.align, true)}
              {action('右对齐', AlignRight, () => alignSelection(editor, 'x', 'end'), !alignment.align, true)}
              {action('顶部对齐', ArrowUpToLine, () => alignSelection(editor, 'y', 'start'), !alignment.align, true)}
              {action('垂直居中', AlignVerticalJustifyCenter, () => alignSelection(editor, 'y', 'center'), !alignment.align, true)}
              {action('底部对齐', ArrowDownToLine, () => alignSelection(editor, 'y', 'end'), !alignment.align, true)}
              {action('水平等距', AlignHorizontalDistributeCenter, () => alignSelection(editor, 'x', 'distribute'), !alignment.distribute, true)}
              {action('垂直等距', AlignVerticalDistributeCenter, () => alignSelection(editor, 'y', 'distribute'), !alignment.distribute, true)}
            </div>
            <strong>{toolbarText.combineShapes}</strong>
            {([['union', toolbarText.union], ['subtract', toolbarText.subtract], ['intersect', toolbarText.intersect], ['exclude', toolbarText.exclude], ['divide', toolbarText.divideLegacy]] as const).map(([operation, label]) =>
              <button type="button" role="menuitem" tabIndex={-1} key={operation} disabled={selectionMutationBlocked || s.selection.length < 2} onClick={() => { void editor.geometry(operation); setShowCommands(false) }}>{label}</button>)}
            <button type="button" role="menuitem" tabIndex={-1} disabled={selectionMutationBlocked || !s.selection.length} onClick={() => { setShowShapeBuilder(true); setShowCommands(false) }}>{toolbarText.shapeBuilder}</button>
            <button type="button" role="menuitem" tabIndex={-1} disabled={selectionMutationBlocked || s.selection.length < 2} onClick={() => { void dispatchEditorCommand(editor, 'mask-selection'); setShowCommands(false) }}>{toolbarText.maskGroup}</button>
            <button type="button" role="menuitem" tabIndex={-1} disabled={commandDisabled('group')} onClick={() => { void dispatchEditorCommand(editor, 'group'); setShowCommands(false) }}>{toolbarText.group} <kbd>{shortcutLabel('group', shortcutContext)}</kbd></button>
            <button type="button" role="menuitem" tabIndex={-1} disabled={commandDisabled('ungroup')} onClick={() => { void dispatchEditorCommand(editor, 'ungroup'); setShowCommands(false) }}>{toolbarText.ungroup} <kbd>{shortcutLabel('ungroup', shortcutContext)}</kbd></button>
            <button type="button" role="menuitem" tabIndex={-1} disabled={mutationBlocked} onClick={() => { if (mutationBlocked || !commitPendingEdits(editor)) return; setShowCommands(false); setShowFramePresets('create') }}>{toolbarText.devicePresets}</button>
            <button type="button" role="menuitem" tabIndex={-1} disabled={mutationBlocked} aria-label={english ? 'Place video' : '置入视频'} onClick={() => {
              if (mutationBlocked || !commitPendingEdits(editor)) return
              setShowCommands(false)
              placeVideoInput.current?.click()
            }}>{english ? 'Place video' : '置入视频'}</button>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setShowTools('variables'); setShowCommands(false) }}>{toolbarText.designSystems}</button>
            <button type="button" role="menuitem" tabIndex={-1} aria-pressed={showAnimation} onClick={() => {
              setShowCommands(false)
              if (commitPendingEdits(editor)) { setFigmaDrawMode(false); setShowAnimation(value => !value) }
            }}>{locale === 'en' ? 'Motion' : '动效'}</button>
            <button type="button" role="menuitem" tabIndex={-1} onClick={() => {
              setShowCommands(false)
              requestCommandSearch(document.querySelector('[data-testid="canvas"]'), 'components')
            }}>{locale === 'en' ? 'Quick insert' : '快速插入组件'}{quickInsertKey && <> <kbd>{quickInsertKey}</kbd></>}</button>
          </ToolPopover>
          <button type="button" className="command-search-trigger" aria-label={commandSearchLabel} aria-haspopup="dialog" aria-expanded={commandSearchOpen}
            data-tooltip={`${commandSearchLabel} (${shortcutLabels('open-command-search', shortcutContext)})`}
            onClick={() => requestCommandSearch()}>
            <Search size={16} />
          </button>
        </div>
      </>}
      {figmaDev && <div className="tool-group" data-testid="figma-dev-tools">
        {(['select', 'hand', 'measure', 'annotate', 'comments'] as const).map(id => {
          const fallback = id === 'select' ? '选择' : id === 'hand' ? '平移' : id === 'measure' ? '测量' : id === 'annotate' ? '标注' : '评论'
          const label = localizedToolLabel(id, locale, fallback)
          const key = toolShortcutLabel(id, shortcutContext)
          const Icon = id === 'annotate' ? StickyNote : toolGlyph[id]
          return <button key={id} type="button"
            data-testid={id === 'annotate' ? 'dev-annotate-tool' : `dev-${id}-tool`}
            aria-label={label}
            aria-pressed={s.tool === id}
            aria-keyshortcuts={key || undefined}
            data-tooltip={key ? `${label} (${key})` : label}
            className={s.tool === id ? 'active' : undefined}
            onClick={() => chooseTool(id)}>
            <Icon size={16} aria-hidden="true" />
          </button>
        })}
      </div>}
      <div className="tool-group figma-mode-cluster">
        <FigmaToolbeltMode disabled={toolbarDisabled}
          mode={figmaDev ? 'dev' : showAnimation ? 'motion' : figmaDraw ? 'draw' : 'design'}
          onChange={next => {
            if (toolbarDisabled || !commitPendingEdits(editor) || editor.interactionActive) return false
            openToolbarMenu('drawing', false)
            if (next !== 'draw' && !figmaToolbarTools.has(editor.state.tool) && editor.state.tool !== 'vector') {
              cancelToolActivation(editor)
              editor.set({ tool: 'select' })
            }
            setFigmaDevMode(next === 'dev')
            setFigmaDrawMode(next === 'draw')
            setShowAnimation(next === 'motion')
            return true
          }} />
      </div>
      {false && figmaViewsFloat && <div className="figma-view-tools" data-testid="figma-view-tools" role="group"
        aria-label={handToolLabel} />}
      {!figmaDev && figmaVectorEdit && (
        <div className="figma-vector-secondary-toolbar" data-testid="figma-vector-secondary-toolbar">
          {dockedVector ? (
            <VectorEditBar embedded mode="figma" editor={editor} node={dockedVector} tool={s.tool}
              locale={locale} disabled={toolbarDisabled} onTool={chooseTool} onDone={exitVectorEdit} />
          ) : (
            <FigmaVectorEditToolbar tool={s.tool} locale={locale} disabled={toolbarDisabled} onTool={chooseTool} onDone={exitVectorEdit} />
          )}
        </div>
      )}
      {!figmaDev && figmaDraw && !toolbarDisabled && (s.tool === 'pencil'
        ? <DrawPencilToolbar editor={editor} />
        : figmaDrawDocksFreehandOptions('figma', figmaDraw, s.tool) &&
          <CanvasFreehandToolbar editor={editor} state={s} uiMode="figma" chromeCopy={toolbarText} variant="dock" />)}
    </DesignToolbar>
  )
}
