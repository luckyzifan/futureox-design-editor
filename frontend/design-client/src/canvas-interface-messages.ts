import { interfacePreference, type InterfaceLocale, type UiMode } from './interface-preference'
import { shortcutPlatform, type ShortcutPlatform } from './shortcut-profiles'
/** UI presentation only; identifiers, authored names and history labels stay unchanged. */
const phrases = {
  devicePresets: ['设备与尺寸预设…', 'Device and size presets…'], editVector: ['编辑矢量', 'Edit vector'],
  menu: ['画布右键菜单', 'Canvas context menu'], selectLayer: ['选择图层', 'Select layer'], moveToPage: ['移动到页面', 'Move to page'],
  layerMenu: ['图层列表右键菜单', 'Layer list context menu'], layerActions: ['图层操作', 'Layer actions'],
  toggleUi: ['显示/隐藏界面', 'Show/Hide UI'],
  viewMenu: ['查看', 'View'], showInterface: ['显示界面', 'Show Interface'], commandBar: ['命令栏…', 'Command Bar…'],
  copyAs: ['复制／粘贴为', 'Copy/Paste as'], selectSame: ['选择相同', 'Select all with…'], editText: ['编辑文字', 'Edit text'], lockedSuffix: ['（已锁定）', ' (locked)'],
  plugins: ['插件', 'Plugins'], openPlugins: ['打开插件…', 'Open plugins…'],
  commentsShown: ['评论已显示', 'Comments shown'],
  commentsHidden: ['评论已隐藏', 'Comments hidden'], cursorChat: ['光标聊天', 'Cursor chat'],
  cursorChatPlaceholder: ['说点什么', 'Say something'], widgets: ['小组件', 'Widgets'], manageWidgets: ['管理小组件…', 'Manage widgets…'],
  designTools: ['设计工具', 'Design tools'], workspaceNavigation: ['工作区导航', 'Workspace navigation'],
  localDesignFiles: ['本机设计文件', 'Local design files'], files: ['文件', 'Files'], pagesAndLayers: ['页面与图层', 'Pages and layers'], layers: ['图层', 'Layers'],
  componentsAndAssets: ['组件与资源', 'Components and assets'], assets: ['资源', 'Assets'], tools: ['工具', 'Tools'], localDesignVariables: ['本地设计变量', 'Local design variables'], variables: ['变量', 'Variables'],
  moveTools: ['移动工具', 'Move tools'], regionTools: ['区域工具', 'Region tools'], shapeTools: ['形状工具', 'Shape tools'], creationTools: ['创建工具', 'Creation tools'], drawingTools: ['绘图工具', 'Drawing tools'], utilityTools: ['实用工具', 'Utility tools'], arrangeAndEdit: ['排列与编辑', 'Arrange and edit'],
  decodedUnavailable: ['已解码但尚未提供', 'Decoded but not available'], unavailable: ['未提供', 'Unavailable'], whiteboardAndResponsive: ['白板与响应式', 'Whiteboard and responsive'], alignAndDistribute: ['对齐与分布', 'Align and distribute'], combineShapes: ['组合形状', 'Combine shapes'],
  undo: ['撤销', 'Undo'], redo: ['重做', 'Redo'], alignLeft: ['左对齐', 'Align left'], alignCenter: ['水平居中', 'Align horizontal centers'], alignRight: ['右对齐', 'Align right'], alignTop: ['顶部对齐', 'Align top'], alignMiddle: ['垂直居中', 'Align vertical centers'], alignBottom: ['底部对齐', 'Align bottom'], distributeHorizontal: ['水平等距', 'Distribute horizontally'], distributeVertical: ['垂直等距', 'Distribute vertically'],
  union: ['联合', 'Union'], subtract: ['减去顶层', 'Subtract selection'], intersect: ['交集', 'Intersect'], exclude: ['排除交集', 'Exclude selection'], divideLegacy: ['分割为多边形区域（旧版）', 'Divide into polygon regions (legacy)'], shapeBuilder: ['形状构建器…', 'Shape builder…'], maskGroup: ['蒙版组', 'Mask group'], group: ['编组', 'Group'], ungroup: ['解除编组', 'Ungroup'], designSystems: ['变量 · 组件库 · 原型', 'Variables · Libraries · Prototypes'], outlineStroke: ['轮廓化描边', 'Outline stroke'],
  creationHint: ['拖拽绘制 · 单击 100×100 · Shift 约束 · Alt 从中心', 'Drag to draw · Click for 100×100 · Shift constrains · Alt from center'],
  creationHintLine: ['拖拽绘制 · 单击为 100 长 · Shift 锁定角度 · Alt 从中心', 'Drag to draw · Click for length 100 · Shift locks the angle · Alt from center'],
  canvasEditor: ['设计画布编辑器', 'Design canvas'],
  canvasSurface: ['设计画布', 'Design canvas'],
  editPreviewRefining: ['编辑预览 · 正在细化', 'Edit preview · refining'],
  freeCanvas: ['自由画布', 'Free canvas'],
  freeCanvasHint: ['拖入图片 · 双击编辑矢量 · 空格拖动画布', 'Drop images · Double-click to edit vectors · Space to pan'],
  brushWidth: ['笔宽', 'Stroke width'],
  brushSmoothing: ['平滑', 'Smoothing'],
  brushColor: ['画笔颜色', 'Brush color'],
  brushStyle: ['笔触样式', 'Brush style'],
  brushStyleBasic: ['基本', 'Basic'],
  brushStyleStretch: ['Stretch 笔触', 'Stretch brushes'],
  brushStyleScatter: ['Scatter 笔触', 'Scatter brushes'],
  brushDirection: ['笔刷方向', 'Brush direction'],
  brushDirectionForward: ['正向', 'Forward'],
  brushDirectionBackward: ['反向', 'Backward'],
  brushPressure: ['笔压', 'Pressure'],
  brushHelp: ['鼠标 / 触控笔绘制 · Esc 取消 · V 选择', 'Draw with mouse or stylus · Esc cancels · V selects'],
  penHint: ['单击角点，拖出曲线。Shift 45°，⌥ 单侧手柄。Esc 保留开放路径。', 'Click corners, drag curves. Shift 45°, Option for one handle. Esc keeps the open path.'],
  penClosedHint: ['路径已闭合。Esc、Enter 或完成将结束绘制并返回选择工具。', 'Path closed. Esc, Enter, or Done finishes and returns to the move tool.'],
  penToolHint: ['单击角点 · 拖出曲线 · Shift 45° · ⌥ 单侧 · Esc 完成', 'Click corners · Drag curves · Shift 45° · Option one side · Esc finishes'],
  eraserToolHint: ['拖动擦除笔画 · 填充形状减去笔刷 · 锁定图层跳过', 'Drag to erase strokes · Filled shapes subtract the brush · Locked layers stay'],
  penDone: ['完成 ↵', 'Done ↵'],
  rotateOrigin: ['拖动旋转中心 · 双击复位 · ⌥R 显示/隐藏', 'Drag the rotation origin · Double-click to reset · ⌥R show/hide'],
  arcStart: ['拖动调整圆弧起始角', 'Drag to change the arc start'],
  arcSweep: ['拖动调整圆弧扫过角', 'Drag to change the arc sweep'],
  arcInner: ['拖动调整圆环内径', 'Drag to change the inner radius'],
  cornerRadiusHandle: ['拖动调整顶点圆角', 'Drag to change the corner radius'],
  rectangleCorner: ['拖动调整圆角 · Alt 只改这一角', 'Drag to change corner radius · Alt changes this corner'],
  glassLight: ['拖动调整玻璃光线 · Shift 按 15°', 'Drag to change the glass light · Shift snaps to 15°'],
  gradientAngle: ['拖动调整渐变角度 · Shift 按 45°', 'Drag to change the gradient angle · Shift snaps to 45°'],
  gradientStart: ['拖动调整渐变起点', 'Drag to move the gradient start'],
  gradientCenter: ['拖动调整渐变中心', 'Drag to move the gradient center'],
  gradientEnd: ['拖动调整渐变终点和长度 · Shift 锁定角度', 'Drag to move the gradient end and length · Shift locks the angle'],
  gradientStop: ['拖动调整渐变色标', 'Drag to move the gradient stop'],
  gradientCross: ['拖动调整渐变椭圆半径', 'Drag to change the gradient ellipse'],
  blurAspect: ['拖动调整径向模糊椭圆比例 · Shift 锁定角度', 'Drag to change the radial blur aspect · Shift locks the angle'],
  gradientAddStop: ['点击轴线添加色标', 'Click the axis to add a stop'],
  meshPoint: ['拖动网格渐变控制点', 'Drag a mesh gradient point'],
  eyedropperSample: ['点击取样', 'Click to sample'],
  vertexCount: ['拖动调整顶点数量', 'Drag to change the point count'],
  starInner: ['拖动调整星形内半径', 'Drag to change the star inner radius'],
  lineEndpointStart: ['拖动调整直线起点', 'Drag to move the line start'],
  lineEndpointEnd: ['拖动调整直线终点', 'Drag to move the line end'],
} as const
const nonMacPhrases = {
  penHint: ['单击角点，拖出曲线。Shift 45°，Alt 单侧手柄。Esc 保留开放路径。', 'Click corners, drag curves. Shift 45°, Alt for one handle. Esc keeps the open path.'],
  penToolHint: ['单击角点 · 拖出曲线 · Shift 45° · Alt 单侧 · Esc 完成', 'Click corners · Drag curves · Shift 45° · Alt one side · Esc finishes'],
  rotateOrigin: ['拖动旋转中心 · 双击复位 · Alt+R 显示/隐藏', 'Drag the rotation origin · Double-click to reset · Alt+R show/hide'],
} as const
type PlatformSensitiveKey = keyof typeof nonMacPhrases
const catalog = (locale: InterfaceLocale) => {
  const column: 0 | 1 = locale === 'en' ? 1 : 0
  const entries = Object.fromEntries(Object.entries(phrases).map(([key, pair]) => [key, pair[column]])) as Record<keyof typeof phrases, string>
  for (const key of Object.keys(nonMacPhrases) as PlatformSensitiveKey[]) {
    Object.defineProperty(entries, key, {
      enumerable: true,
      configurable: true,
      get: () => canvasPhrase(key, locale),
    })
  }
  return entries as { readonly [K in keyof typeof phrases]: string }
}
export const canvasText = { 'zh-CN': catalog('zh-CN'), en: catalog('en') } as const

const sketchCanvasEnglish = {
  subtract: 'Subtract',
  exclude: 'Difference',
  selectSame: 'Select matching',
} as const

/** Mode-specific canvas chrome. The shared English catalog follows Figma UI3. */
export function canvasPhrase<K extends keyof typeof phrases>(
  key: K,
  locale: InterfaceLocale,
  uiMode: UiMode = 'figma',
  platform: ShortcutPlatform = shortcutPlatform(),
): string {
  const column: 0 | 1 = locale === 'en' ? 1 : 0
  if (platform !== 'mac' && Object.prototype.hasOwnProperty.call(nonMacPhrases, key)) {
    return nonMacPhrases[key as PlatformSensitiveKey][column]
  }
  if (locale !== 'en') return phrases[key][0]
  if (uiMode === 'sketch' && Object.prototype.hasOwnProperty.call(sketchCanvasEnglish, key))
    return sketchCanvasEnglish[key as keyof typeof sketchCanvasEnglish]
  return phrases[key][1]
}

/** Explicit command keys, not string replacement of labels or document data. */
export const canvasCommandEnglish: Readonly<Record<string, string>> = {
  'select-all-force': 'Select all including hidden and locked', 'select-all-top-level': 'Select all top-level frames and graphics',
  undo: 'Undo', redo: 'Redo', 'paste-over-selection': 'Paste over selection', 'paste-to-replace': 'Paste to replace',
  'copy-properties': 'Copy properties', 'paste-properties': 'Paste properties', 'copy-fills': 'Copy fills', 'copy-strokes': 'Copy strokes', 'copy-effects': 'Copy effects',
  'copy-as-png': 'Copy as PNG', 'copy-as-svg': 'Copy as SVG', 'copy-as-html': 'Copy as HTML',
  'copy-as-css': 'Copy as CSS', 'copy-as-tailwind': 'Copy Tailwind CSS', 'copy-as-swiftui': 'Copy SwiftUI Code',
  'copy-as-compose': 'Copy Jetpack Compose Code', 'copy-as-design-layers': 'Copy as Design Layers', copy: 'Copy', cut: 'Cut', 'paste-here': 'Paste here', 'paste-in-place': 'Paste in place',
  'select-matching': 'Select matching layers', 'select-properties': 'Select same properties', 'select-fill': 'Select same fill', 'select-stroke': 'Select same stroke', 'select-effect': 'Select same effects', 'select-text': 'Select same text properties', 'select-font': 'Select same font', 'select-instance': 'Select instances of the same component', 'select-inverse': 'Invert selection',
  rename: 'Rename', duplicate: 'Duplicate', 'flip-horizontal': 'Flip horizontal', 'flip-vertical': 'Flip vertical',
  'bring-to-front': 'Bring to front', 'bring-forward': 'Bring forward', 'send-backward': 'Send backward', 'send-to-back': 'Send to back',
  group: 'Group selection', 'frame-selection': 'Frame selection', flatten: 'Flatten', 'create-component': 'Create component', 'detach-instance': 'Detach instance', 'mask-selection': 'Use as mask', 'mask-image': 'Mask Image',
  'auto-layout': 'Add auto layout', 'remove-auto-layout': 'Remove auto layout', 'convert-section': 'Convert to section', ungroup: 'Ungroup', 'convert-vector': 'Convert to vector', 'outline-stroke': 'Outline stroke', 'flatten-to-bitmap': 'Flatten Selection to Bitmap',
  'unlock-selection': 'Unlock layers', 'lock-selection': 'Lock layers', 'hide-selection': 'Hide layers', 'show-selection': 'Show layers', 'zoom-selection': 'Zoom to selection', 'zoom-next-frame': 'Zoom to next frame', 'zoom-previous-frame': 'Zoom to previous frame', 'next-page': 'Next page', 'previous-page': 'Previous page', 'center-selection': 'Center selection', delete: 'Delete', 'select-all': 'Select all', 'zoom-fit': 'Zoom to all content',
}

const figmaCommandEnglish: Readonly<Record<string, string>> = {
  'flatten-to-bitmap': 'Rasterize Selection',
  'select-matching': 'Select all with…',
  'toggle-multi-edit-variants': 'Multi-edit variants',
  'select-properties': 'Select all with same properties',
  'select-fill': 'Select all with same fill',
  'select-stroke': 'Select all with same stroke',
  'select-effect': 'Select all with same effects',
  'select-text': 'Select all with same text properties',
  'select-font': 'Select all with same font',
  'select-instance': 'Select all instances of this component',
}

const figmaCommandLookup = new Map(Object.entries(figmaCommandEnglish))
const canvasCommandLookup = new Map(Object.entries(canvasCommandEnglish))
export function canvasCommandLabel(command: string, chinese: string, locale: InterfaceLocale, multiple: boolean, lockedParent: boolean, uiMode: UiMode = interfacePreference.getSnapshot().uiMode) {
  if (locale !== 'en') return chinese
  if (command === 'rename' && multiple) return 'Batch rename…'
  if (command === 'unlock-selection' && lockedParent) return 'Unlock layers and ancestors'
  if (command === 'mask-selection' && chinese === '移除蒙版') return 'Remove mask'
  if (uiMode === 'figma') {
    const overlaid = figmaCommandLookup.get(command)
    if (overlaid !== undefined) return overlaid
  }
  return canvasCommandLookup.get(command) ?? chinese
}
