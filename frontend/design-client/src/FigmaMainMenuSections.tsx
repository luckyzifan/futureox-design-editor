import { useSyncExternalStore } from 'react'
import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { canvasMenuItems, lockedSelectionIds } from './canvas-menu-model'
import { selectionCommandAdmission } from './commands/selection-command'
import { useInterfacePreferences } from './interface-preference'
import { canReverseSelectionPath } from './sketch-path-commands'
import type { Editor } from './engine'
import type { InterfaceLocale } from './interface-preference'
import { requestLayerFind } from './layer-find-session'
import { useFigmaDevMode } from './figma-dev-mode'
import { fileMenuText } from './file-menu-messages'
import { commitPendingEdits } from './pending-edits'
import { formatShortcutCombo, shortcutLabels, type ShortcutContext } from './shortcut-profiles'
import { multiEditVariantsStatus } from './multi-edit-variants'
import { componentSourceId } from './component-navigation'
import {
  canConvertSlotToFrame,
  canConvertToSlot,
  canResetSlot,
  canWrapInNewSlot,
} from './component-slot-commands'
import {
  canDeleteContents,
  canPushChangesToMainComponent,
  canRemoveAllAutoLayout,
  canRestoreMainComponent,
  canSuggestAutoLayout,
} from './figma-object-commands'

type MenuActionCommand = EditorCommand | 'find-and-replace'

type SectionDef = {
  id: string
  label: { en: string; 'zh-CN': string }
  items: { command: MenuActionCommand; label: { en: string; 'zh-CN': string }; shortcut?: string; toggle?: boolean }[]
}

const FIGMA_MENU_SECTIONS: SectionDef[] = [
  {
    id: 'edit',
    label: { en: 'Edit', 'zh-CN': '编辑' },
    items: [
      { command: 'undo', label: { en: 'Undo', 'zh-CN': '撤销' }, shortcut: 'undo' },
      { command: 'redo', label: { en: 'Redo', 'zh-CN': '重做' }, shortcut: 'redo' },
      { command: 'duplicate', label: { en: 'Duplicate', 'zh-CN': '再制' }, shortcut: 'duplicate' },
      { command: 'delete', label: { en: 'Delete', 'zh-CN': '删除' }, shortcut: 'delete' },
      { command: 'select-all', label: { en: 'Select all', 'zh-CN': '全选' }, shortcut: 'select-all' },
      { command: 'find-and-replace', label: { en: 'Find and replace…', 'zh-CN': '查找与替换…' }, shortcut: 'open-layer-find-replace' },
    ],
  },
  {
    id: 'view',
    label: { en: 'View', 'zh-CN': '视图' },
    items: [
      { command: 'toggle-pixel-grid', label: { en: 'Pixel grid', 'zh-CN': '像素网格' }, shortcut: 'toggle-pixel-grid', toggle: true },
      { command: 'toggle-layout-grids', label: { en: 'Layout guides', 'zh-CN': '布局网格' }, shortcut: 'toggle-layout-guides', toggle: true },
      { command: 'toggle-rulers', label: { en: 'Rulers', 'zh-CN': '标尺' }, shortcut: 'toggle-rulers', toggle: true },
      { command: 'toggle-outlines', label: { en: 'Show outlines', 'zh-CN': '显示轮廓' }, shortcut: 'toggle-outlines', toggle: true },
      { command: 'toggle-frame-outlines', label: { en: 'Frame outlines', 'zh-CN': '画框轮廓' }, toggle: true },
      { command: 'toggle-show-slices', label: { en: 'Slices', 'zh-CN': '显示切片' }, toggle: true },
      { command: 'zoom-100', label: { en: 'Zoom to 100%', 'zh-CN': '缩放到 100%' }, shortcut: 'zoom-100' },
      { command: 'zoom-fit', label: { en: 'Zoom to fit', 'zh-CN': '缩放以适应' }, shortcut: 'zoom-fit' },
      { command: 'zoom-selection', label: { en: 'Zoom to selection', 'zh-CN': '缩放至选区' }, shortcut: 'zoom-selection' },
    ],
  },
  {
    id: 'object',
    label: { en: 'Object', 'zh-CN': '对象' },
    items: [
      { command: 'group', label: { en: 'Group selection', 'zh-CN': '编组选区' }, shortcut: 'group' },
      { command: 'ungroup', label: { en: 'Ungroup', 'zh-CN': '取消编组' }, shortcut: 'ungroup' },
      { command: 'frame-selection', label: { en: 'Frame selection', 'zh-CN': '将选区转为画框' }, shortcut: 'frame-selection' },
      { command: 'auto-layout', label: { en: 'Add auto layout', 'zh-CN': '添加自动布局' }, shortcut: 'auto-layout' },
      { command: 'suggest-auto-layout', label: { en: 'Suggest auto layout', 'zh-CN': '建议自动布局' }, shortcut: 'suggest-auto-layout' },
      { command: 'remove-all-auto-layout', label: { en: 'Remove all auto layout', 'zh-CN': '移除全部自动布局' } },
      { command: 'convert-to-slot', label: { en: 'Convert to slot', 'zh-CN': '转换为插槽' }, shortcut: 'convert-to-slot' },
      { command: 'convert-slot-to-frame', label: { en: 'Convert slot to frame', 'zh-CN': '将插槽转换为画框' } },
      { command: 'wrap-in-new-slot', label: { en: 'Wrap in new slot', 'zh-CN': '包裹到新插槽' } },
      { command: 'reset-slot', label: { en: 'Reset slot', 'zh-CN': '重置插槽' } },
      { command: 'create-component', label: { en: 'Create component', 'zh-CN': '创建组件' }, shortcut: 'create-component' },
      { command: 'go-to-main-component', label: { en: 'Go to main component', 'zh-CN': '转到主组件' }, shortcut: 'go-to-main-component' },
      { command: 'push-instance-changes', label: { en: 'Push changes to main component', 'zh-CN': '将更改推送到主组件' } },
      { command: 'restore-main-component', label: { en: 'Restore main component', 'zh-CN': '恢复主组件' } },
      { command: 'toggle-multi-edit-variants', label: { en: 'Multi-edit variants', 'zh-CN': '同步编辑变体' }, shortcut: 'toggle-multi-edit-variants', toggle: true },
      { command: 'check-designs', label: { en: 'Check designs', 'zh-CN': '检查设计' } },
      { command: 'mask-selection', label: { en: 'Use as mask', 'zh-CN': '用作蒙版' }, shortcut: 'mask-selection' },
      { command: 'delete-contents', label: { en: 'Delete contents', 'zh-CN': '删除内容' } },
      { command: 'toggle-lock', label: { en: 'Lock / Unlock', 'zh-CN': '锁定 / 解锁' }, shortcut: 'toggle-lock' },
      { command: 'toggle-visibility', label: { en: 'Show / Hide', 'zh-CN': '显示 / 隐藏' }, shortcut: 'toggle-visibility' },
    ],
  },
  {
    id: 'vector',
    label: { en: 'Vector', 'zh-CN': '矢量' },
    items: [
      { command: 'flatten', label: { en: 'Flatten', 'zh-CN': '展平' }, shortcut: 'flatten' },
      { command: 'outline-stroke', label: { en: 'Outline stroke', 'zh-CN': '轮廓化描边' }, shortcut: 'outline-stroke' },
      { command: 'reverse-order', label: { en: 'Reverse path direction', 'zh-CN': '反转路径方向' } },
    ],
  },
  {
    id: 'text',
    label: { en: 'Text', 'zh-CN': '文本' },
    items: [
      { command: 'text-bold', label: { en: 'Bold', 'zh-CN': '加粗' }, shortcut: 'toggle-text-bold' },
      { command: 'text-italic', label: { en: 'Italic', 'zh-CN': '斜体' }, shortcut: 'toggle-text-italic' },
      { command: 'text-underline', label: { en: 'Underline', 'zh-CN': '下划线' }, shortcut: 'toggle-text-underline' },
      { command: 'text-strikethrough', label: { en: 'Strikethrough', 'zh-CN': '删除线' }, shortcut: 'toggle-text-strikethrough' },
      { command: 'text-bullet-list', label: { en: 'Bulleted list', 'zh-CN': '无序列表' }, shortcut: 'text-bullet-list' },
      { command: 'text-numbered-list', label: { en: 'Numbered list', 'zh-CN': '有序列表' }, shortcut: 'text-numbered-list' },
    ],
  },
  {
    id: 'arrange',
    label: { en: 'Arrange', 'zh-CN': '排列' },
    items: [
      { command: 'bring-to-front', label: { en: 'Bring to front', 'zh-CN': '置于顶层' }, shortcut: 'bring-to-front' },
      { command: 'bring-forward', label: { en: 'Bring forward', 'zh-CN': '向上一层' }, shortcut: 'bring-forward' },
      { command: 'send-backward', label: { en: 'Send backward', 'zh-CN': '向下一层' }, shortcut: 'send-backward' },
      { command: 'send-to-back', label: { en: 'Send to back', 'zh-CN': '置于底层' }, shortcut: 'send-to-back' },
      { command: 'flip-horizontal', label: { en: 'Flip horizontal', 'zh-CN': '水平翻转' }, shortcut: 'flip-horizontal' },
      { command: 'flip-vertical', label: { en: 'Flip vertical', 'zh-CN': '垂直翻转' }, shortcut: 'flip-vertical' },
    ],
  },
]

const PREFS_COPY = {
  en: { file: 'File', preferences: 'Preferences', help: 'Help & shortcuts', keyboardShortcuts: 'Keyboard shortcuts…' },
  'zh-CN': { file: '文件', preferences: '偏好设置', help: '帮助与快捷键', keyboardShortcuts: '键盘快捷键…' },
} as const

export const figmaFileSectionLabel = (locale: InterfaceLocale) => PREFS_COPY[locale].file

export function FigmaMainMenuSections({
  editor,
  locale,
  shortcutContext,
  close,
  openSettings,
  openShortcuts,
}: {
  editor: Editor
  locale: InterfaceLocale
  shortcutContext: ShortcutContext
  close: () => void
  openSettings: () => void
  openShortcuts?: () => void
}) {
  const copy = PREFS_COPY[locale]
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const prefs = useInterfacePreferences()
  const figmaDev = useFigmaDevMode()
  const readOnly = editor.readOnly || (prefs.uiMode === 'figma' && figmaDev)
  const doc = state.doc
  const selection = state.selection
  const nodes = selection.map(id => doc.nodes[id]).filter(Boolean)
  const page = doc.pages.find(item => item.id === state.page)
  const blocked = state.busy || editor.interactionActive
  const mutable = !blocked && nodes.length > 0 && lockedSelectionIds(editor).length === 0
  const menu = new Map(canvasMenuItems(editor, shortcutContext).map(item => [item.command, item]))
  const autoLayoutActive = menu.has('remove-auto-layout')
  const disableFor = (command: MenuActionCommand): boolean => {
    if (command === 'find-and-replace') return blocked || readOnly
    if (command === 'check-designs') return blocked || !page?.children.length
    if (command === 'toggle-multi-edit-variants') {
      const status = multiEditVariantsStatus(editor)
      return blocked || !status.available || status.disabled
    }
    if (command === 'select-all') return blocked || !page?.children.length
    if (command === 'undo') return blocked || !editor.canUndo
    if (command === 'redo') return blocked || !editor.canRedo
    if (command === 'zoom-100' || command === 'zoom-fit') return blocked || (command === 'zoom-fit' && !page?.children.length)
    if (command === 'zoom-selection') return blocked || selection.length === 0
    if (command.startsWith('toggle-')) return blocked
    if (command === 'reverse-order') return blocked || !canReverseSelectionPath(editor)
    if (['text-bold', 'text-italic', 'text-underline', 'text-strikethrough', 'text-bullet-list', 'text-numbered-list'].includes(command))
      return blocked || !mutable || !nodes.some(node => node.kind === 'text')
    if (command === 'toggle-lock') {
      const item = menu.get('lock-selection') ?? menu.get('unlock-selection')
      return !item || !!item.disabled
    }
    if (command === 'toggle-visibility') {
      const item = menu.get('hide-selection') ?? menu.get('show-selection')
      return !item || !!item.disabled
    }
    if (command === 'ungroup') {
      return !mutable || !selectionCommandAdmission(doc, selection, 'unwrap', editor.parentMap()).ok
    }
    if (command === 'auto-layout') {
      const item = menu.get('auto-layout')
      if (item) return !!item.disabled
      return autoLayoutActive ? true : !mutable
    }
    if (command === 'remove-auto-layout') {
      const item = menu.get('remove-auto-layout')
      return item ? !!item.disabled : !mutable
    }
    if (command === 'convert-to-slot') return blocked || readOnly || !canConvertToSlot(doc, editor.topSelection(), editor.parentMap()).ok
    if (command === 'convert-slot-to-frame') return blocked || readOnly || !canConvertSlotToFrame(doc, editor.topSelection(), editor.parentMap()).ok
    if (command === 'wrap-in-new-slot') return blocked || readOnly || !canWrapInNewSlot(doc, editor.topSelection(), editor.parentMap()).ok
    if (command === 'reset-slot') return blocked || readOnly || !canResetSlot(doc, selection, editor.parentMap()).ok
    if (command === 'go-to-main-component') return blocked || selection.length !== 1 || !componentSourceId(doc, selection[0], editor.parentMap())
    if (command === 'push-instance-changes') return blocked || readOnly || !canPushChangesToMainComponent(doc, selection, editor.parentMap()).ok
    if (command === 'restore-main-component') return blocked || readOnly || !canRestoreMainComponent(doc, selection, editor.parentMap()).ok
    if (command === 'suggest-auto-layout') return blocked || readOnly || !canSuggestAutoLayout(doc, editor.topSelection(), editor.parentMap()).ok
    if (command === 'remove-all-auto-layout') return blocked || readOnly || !canRemoveAllAutoLayout(doc, editor.topSelection(), editor.parentMap()).ok
    if (command === 'delete-contents') return blocked || readOnly || !canDeleteContents(doc, editor.topSelection(), editor.parentMap()).ok
    if (command === 'group' || command === 'frame-selection') {
      const item = menu.get(command)
      return item ? !!item.disabled : !mutable
    }
    const item = menu.get(command)
    return item ? !!item.disabled : true
  }
  const checkedFor = (command: MenuActionCommand): boolean | undefined => {
    if (command === 'toggle-multi-edit-variants') return multiEditVariantsStatus(editor).active
    if (command === 'toggle-pixel-grid') return !!state.pixelGrid
    if (command === 'toggle-layout-grids') return state.showAuthoredLayout !== false
    if (command === 'toggle-rulers') return !!state.rulers
    if (command === 'toggle-outlines') return !!state.outlines
    if (command === 'toggle-frame-outlines') return !!prefs.figmaFrameOutlines
    if (command === 'toggle-show-slices') return prefs.figmaShowSlices !== false
    return undefined
  }
  return <>
    {FIGMA_MENU_SECTIONS.map(section => (
      <details key={section.id} className="figma-menu-group" data-figma-menu-section={section.id}>
        <summary>{section.label[locale]}</summary>
        <div className="figma-menu-group-items">
          {(section.id === 'object' && autoLayoutActive ? section.items.map(item => item.command === 'auto-layout' ? {
            ...item,
            command: 'remove-auto-layout' as const,
            label: { en: 'Remove auto layout', 'zh-CN': '移除自动布局' },
            shortcut: 'remove-auto-layout',
          } : item) : section.items).map(item => {
            const keyText = item.shortcut ? shortcutLabels(item.shortcut as never, shortcutContext) : ''
            const disabled = disableFor(item.command)
            const checked = item.toggle ? checkedFor(item.command) : undefined
            return (
              <button key={item.command} type="button" disabled={disabled}
                role={item.toggle ? 'menuitemcheckbox' : 'menuitem'}
                aria-checked={item.toggle ? !!checked : undefined}
                data-menu-command={item.command}
                onClick={() => {
                  if (disabled) return
                  close()
                  if (item.command === 'find-and-replace') requestLayerFind(null, readOnly ? 'find' : 'replace')
                  else void dispatchEditorCommand(editor, item.command)
                }}>
                <span>{item.label[locale]}</span>
                {keyText && <kbd>{keyText}</kbd>}
              </button>
            )
          })}
        </div>
      </details>
    ))}
    <details className="figma-menu-group" data-figma-menu-section="preferences">
      <summary>{copy.preferences}</summary>
      <div className="figma-menu-group-items">
        <button type="button" onClick={() => { close(); openSettings() }}>{copy.preferences}</button>
        {openShortcuts && <button type="button" onClick={() => { close(); openShortcuts() }}>{copy.keyboardShortcuts}</button>}
      </div>
    </details>
  </>
}

export function FigmaFileHistoryItems({ editor, locale, disabled, shortcutContext, openHistory }: {
  editor: Editor
  locale: InterfaceLocale
  disabled: boolean
  shortcutContext: ShortcutContext
  openHistory: (milestone: boolean) => void
}) {
  const text = fileMenuText[locale]
  const open = (milestone: boolean) => {
    if (disabled || !commitPendingEdits(editor)) return
    openHistory(milestone)
  }
  return <>
    <button type="button" disabled={disabled} onClick={() => open(false)}>{text.showHistory}</button>
    <button type="button" disabled={disabled} onClick={() => open(true)}>{text.saveHistory} <kbd>{formatShortcutCombo('Mod+Alt+S', shortcutContext.platform)}</kbd></button>
  </>
}
