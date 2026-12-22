import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import type { Editor } from './engine'
import type { InterfaceLocale } from './interface-preference'
import { requestLayerFind } from './layer-find-session'
import { shortcutLabels, type ShortcutContext } from './shortcut-profiles'

type MenuActionCommand = EditorCommand | 'find-and-replace'

type SectionDef = {
  id: string
  label: { en: string; 'zh-CN': string }
  items: { command: MenuActionCommand; label: { en: string; 'zh-CN': string }; shortcut?: string }[]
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
      { command: 'find-and-replace', label: { en: 'Find and replace…', 'zh-CN': '查找与替换…' }, shortcut: 'find-layers' },
    ],
  },
  {
    id: 'view',
    label: { en: 'View', 'zh-CN': '视图' },
    items: [
      { command: 'toggle-pixel-grid', label: { en: 'Pixel grid', 'zh-CN': '像素网格' }, shortcut: 'toggle-pixel-grid' },
      { command: 'toggle-layout-grids', label: { en: 'Layout guides', 'zh-CN': '布局网格' }, shortcut: 'toggle-layout-grids' },
      { command: 'toggle-rulers', label: { en: 'Rulers', 'zh-CN': '标尺' }, shortcut: 'toggle-rulers' },
      { command: 'toggle-outlines', label: { en: 'Show outlines', 'zh-CN': '显示轮廓' }, shortcut: 'toggle-outlines' },
      { command: 'toggle-frame-outlines', label: { en: 'Frame outlines', 'zh-CN': '画框轮廓' } },
      { command: 'toggle-show-slices', label: { en: 'Slices', 'zh-CN': '显示切片' } },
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
      { command: 'create-component', label: { en: 'Create component', 'zh-CN': '创建组件' }, shortcut: 'create-component' },
      { command: 'mask-selection', label: { en: 'Use as mask', 'zh-CN': '用作蒙版' }, shortcut: 'mask-selection' },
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
      { command: 'text-bold', label: { en: 'Bold', 'zh-CN': '加粗' }, shortcut: 'text-bold' },
      { command: 'text-italic', label: { en: 'Italic', 'zh-CN': '斜体' }, shortcut: 'text-italic' },
      { command: 'text-underline', label: { en: 'Underline', 'zh-CN': '下划线' }, shortcut: 'text-underline' },
      { command: 'text-strikethrough', label: { en: 'Strikethrough', 'zh-CN': '删除线' }, shortcut: 'text-strikethrough' },
      { command: 'text-bullet-list', label: { en: 'Bulleted list', 'zh-CN': '无序列表' } },
      { command: 'text-numbered-list', label: { en: 'Numbered list', 'zh-CN': '有序列表' } },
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
  return <>
    {FIGMA_MENU_SECTIONS.map(section => (
      <details key={section.id} className="figma-menu-group" data-figma-menu-section={section.id}>
        <summary>{section.label[locale]}</summary>
        <div className="figma-menu-group-items">
          {section.items.map(item => {
            const keyText = item.shortcut ? shortcutLabels(item.shortcut as never, shortcutContext) : ''
            return (
              <button key={item.command} type="button" onClick={() => {
                close()
                if (item.command === 'find-and-replace') requestLayerFind(null, 'replace')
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
