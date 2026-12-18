import type { InterfaceLocale } from './interface-preference'

/** Exact `SelectionCommandError` reasons, presented in the interface language.
 * The refusal and its code stay unchanged; only the wording is localized. */
const SELECTION_ERROR_ZH: Readonly<Record<string, string>> = Object.freeze({
  'Select at least one node': '没有选中图层',
  'Selection or an affected ancestor/child is locked': '选区或父级已锁定',
  'A selected node no longer exists': '所选图层已不存在',
  'Selection has no page owner': '所选图层不属于当前页面',
  'Selection has no valid parent': '所选图层没有有效的父级容器',
  'Selection commands require one page': '操作需要同一页面内的图层',
  'Selection coordinate basis cannot be inverted safely': '所选图层的坐标变换无法安全求逆',
  'Auto-layout flow children must be positioned through layout controls': '自动布局流中的子图层需通过布局控件调整位置',
  'Single-node alignment requires a finite node parent': '单个图层对齐需要位于画框或编组内',
  'Distribution requires at least three nodes': '等距分布至少需要选择三个图层',
  'Tidying requires at least two nodes': '整理排列至少需要选择两个图层',
  'Detach the instance before changing its internal structure': '请先分离实例再修改其内部结构',
  'Sections must be on a page or inside another section': '分区只能位于页面顶层或另一分区内',
  'Grouping in auto-layout requires a layout-aware command': '自动布局内编组需要使用布局感知操作',
  'Boolean containers require their dedicated structural operations': '布尔容器需使用专用结构操作',
  'Component and instance containers require their dedicated structural operations': '组件与实例容器需使用专用结构操作',
  'Only groups, frames, sections and boolean containers can be ungrouped': '仅编组、画框、分区和布尔容器可以取消编组',
  'Components and instances cannot be ungrouped': '组件和实例不能直接取消编组',
  'Ungrouping auto-layout topology requires a layout-aware command': '自动布局取消编组需要使用布局感知操作',
  'Instance-internal children cannot be reparented': '实例内部子图层不能更改父级',
  'Mask grouping requires at least two nodes': '蒙版编组至少需要选择两个图层',
  'Layout commands cannot restructure components or edit instance internals': '布局命令不能重组组件或编辑实例内部结构',
  'Bound or dependent layout geometry is not supported by this command': '此命令不支持含绑定或依赖关系的布局几何',
  'Layout geometry must have a finite invertible basis': '布局几何必须具有有限且可逆的坐标变换',
  'Changing the surrounding flow inside an active layout ancestor is not supported': '不支持在自动布局父级中更改外围流式结构',
  'Removing layout inside a responsive ancestor is not supported for this selection': '当前选区不支持在响应式父级中移除自动布局',
  'Derived ancestor layout is not supported': '不支持在派生父级中执行此布局操作',
  'Ancestor basis must be finite and invertible': '父级坐标变换必须有限且可逆',
  'Supply 1–1000 unique node identifiers': '请选择 1–1000 个不重复的图层',
  'Layout affected subtree exceeds 10000 nodes': '受影响的布局子树超过 10000 个节点',
  'layout.remove requires ordinary frames': '移除自动布局需要普通画框',
  'Current geometry conflicts with min/max sizing constraints': '当前几何尺寸与最小/最大尺寸约束冲突',
})

/** Command-palette disabled reason. An uncatalogued reason reads as a generic refusal. */
export function localizeSelectionError(message: string, locale: InterfaceLocale): string {
  if (locale === 'en') return message
  return Object.prototype.hasOwnProperty.call(SELECTION_ERROR_ZH, message)
    ? SELECTION_ERROR_ZH[message]
    : '当前选区不支持此操作'
}

/** Status-bar notice. The engine already words some refusals for the locale
 * itself, so a reason outside the catalog stays verbatim. */
export function selectionErrorNotice(message: string, locale: InterfaceLocale): string {
  return locale === 'en' ? message
    : Object.prototype.hasOwnProperty.call(SELECTION_ERROR_ZH, message) ? SELECTION_ERROR_ZH[message] : message
}
