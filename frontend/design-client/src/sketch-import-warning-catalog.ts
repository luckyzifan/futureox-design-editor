import type { InterfaceLocale } from './interface-preference'
import { blendModeLabel } from './property-interface-messages'

type BilingualMessage = readonly [zh: string, en: string]

/** Complete user-facing translations for kernel Sketch / PDF compatibility
 * diagnostic codes (`interop.rs`, `interop/*.rs`, `pdf_import.rs`). Keys match
 * either the bare diagnostic token or the payload after a `Sketch: ` prefix. */
export const SKETCH_DIAGNOSTIC_CATALOG: Readonly<Record<string, BilingualMessage>> = Object.freeze({
  // Constraints, layout & resizing
  'legacy-mixed-flex-constraints-require-native-resize': [
    '部分图层使用了旧版 Sketch 混合弹性缩放约束，调整父级尺寸时表现可能与 Sketch 略有差异；原始约束已保留。',
    'Some layers use legacy Sketch mixed flex resizing constraints; resizing their parent may differ slightly from Sketch while original constraints are preserved.',
  ],
  'modern-layout-untranslated-fields-retained': [
    '部分 Sketch 新版自动布局属性暂未完全映射到画布，原始布局参数已保留，建议保留原始 .sketch 文件。',
    'Some modern Sketch layout properties could not be fully mapped to the canvas; original layout fields were preserved—keep the original .sketch file.',
  ],
  'inferred-group-layout-not-modeled;static-frames-preserved': [
    'Sketch 智能布局（Smart Layout）已按当前静态位置和尺寸导入，编辑内容后不会自动重排；原始设置已保留。',
    'Sketch Smart Layout groups were imported with their static positions and sizes and will not auto-reflow on edit; original settings were preserved.',
  ],
  'constraint-center->scale': [
    '居中缩放约束在 Sketch 导出中映射为按比例缩放，调整尺寸时可能需要核对位置。',
    'Center constraints map to proportional scaling in Sketch export; check layer positions after resizing.',
  ],
  'stack-align-not-supported': [
    '部分堆叠布局的交叉轴对齐方式不受原生 Sketch 支持，可能与原布局略有差异。',
    'Some stack cross-axis alignment settings are not supported natively in Sketch and may align differently.',
  ],
  'stack-grid-layout-omitted': [
    '网格自动布局属性在 Sketch 格式中无法直接表示，已保留图层位置。',
    'Grid auto-layout settings cannot be represented directly in Sketch format; layer positions were kept.',
  ],
  'graphic-stack-layout-omitted': [
    '图形（Graphic）容器不支持自动布局，已按归档中的静态位置导入并保留裁剪。',
    'A Graphic container cannot hold auto-layout; it was imported with the archived static positions and its clipping preserved.',
  ],
  'stack-justify-stretch->start': [
    '堆叠布局的拉伸分布方式在 Sketch 中近似为起点对齐，可能需要核对间距。',
    'Stack stretch distribution was approximated as start alignment for Sketch; check spacing.',
  ],
  'stack-line-gap-omitted': [
    '换行堆叠布局的行间距未写入原生 Sketch 布局，可能需要人工核对换行间距。',
    'Wrapped stack line gap could not be stored in native Sketch layout; check multi-line spacing.',
  ],
  'stack-wrap-omitted': [
    '堆叠布局的自动换行属性未写入原生 Sketch 布局，可能需要核对子项排列。',
    'Stack wrapping could not be stored in native Sketch layout; check child wrapping.',
  ],

  // Grids & layout guides
  'layout-grid-color-not-in-sketch-document': [
    '布局网格的自定义颜色无法在 Sketch 文档格式中单独存储，已使用默认网格颜色显示。',
    'Custom layout grid colors are not stored in the Sketch document format; default grid colors are shown.',
  ],
  'layout-grid-baselines-omitted': [
    '部分布局网格的基线网格设置未完整映射，画布内容不受影响。',
    'Some layout grid baseline settings were omitted; canvas artwork is unaffected.',
  ],
  'layout-grid-gutters-outside->inside': [
    '布局网格的外侧列间距已转换为内侧间距显示，可能需要核对参考线对齐。',
    'Layout grid outside gutters were converted to inside gutters; check guide alignment.',
  ],
  'layout-grid-offset-recentered-for-columnWidth': [
    '布局网格偏移量已按固定列宽重新居中计算，参考线位置可能略有差异。',
    'Layout grid offset was recentered for fixed column width; guide positions may differ slightly.',
  ],
  'layout-grid-totalWidth-approximated': [
    '布局网格的总宽度由列宽和间距近似换算，参考线位置可能需要核对。',
    'Layout grid total width was approximated from column width and gutters; check guide positions.',
  ],
  'simple-grid-alignment-centered': [
    'Sketch 基础方格网格在当前画布中按左上角原点对齐显示，而原文件采用居中对齐；仅影响辅助网格，不影响图层。',
    'The basic square grid is aligned to the top-left origin here instead of centered as in Sketch; this affects only the helper grid, not layers.',
  ],
  'simple-grid-thickGridTimes-omitted': [
    'Sketch 基础方格网格的粗线间隔设置已省略，辅助网格按默认粗细显示，不影响图层内容。',
    'The Sketch square grid major-line interval (thickGridTimes) was omitted; the helper grid uses default spacing without affecting layers.',
  ],

  // Blurs, glass, blend modes & effects
  'native-blur-portable-kernel;native-pixels-not-identical': [
    '部分 Sketch 模糊效果使用通用模糊算法绘制，边缘像素可能与原生 Sketch 略有差异；原始参数已保留。',
    'Some Sketch blur effects render with a portable blur kernel, so edge pixels may differ slightly from native Sketch; original parameters were preserved.',
  ],
  'multiple-native-blurs-portable-order;source-blurs-retained': [
    '包含多重模糊效果的图层已按通用顺序绘制，叠加效果可能与 Sketch 略有差异；原始模糊设置已保留。',
    'Layers with multiple Sketch blurs render in portable order and may look slightly different; original blur settings were preserved.',
  ],
  'blur-layering-type-not-modeled;source-blur-retained': [
    '部分 Sketch 模糊叠加类型暂不支持直接模拟，原始模糊参数已保留，建议保留原文件。',
    'Some Sketch blur layering modes are not modeled directly; original blur parameters were preserved—keep the source file.',
  ],
  'glass-portable-optics-projection;native-parameters-retained': [
    'Sketch 玻璃（Glass）光学效果已转换为近似渲染显示，原始光学参数已保留。',
    'Sketch Glass optics effects are shown using a portable approximation while preserving the original parameters.',
  ],
  'glass-native-depth-and-lighting-projection;authored-optics-retained': [
    '玻璃效果的景深与光照参数已按 Sketch 兼容格式近似映射，原始光学参数已保留。',
    'Glass depth and lighting parameters were approximated for Sketch compatibility while retaining the authored optics.',
  ],
  'glass-parameters-not-modeled;source-blur-retained': [
    '部分 Sketch 玻璃（Glass）效果参数超出支持范围，未直接绘制；原始效果参数已保留。',
    'Some Sketch Glass blur parameters are outside the supported model and could not be rendered; original blur data was preserved.',
  ],
  'effect-glass->gaussian(refraction-lost)': [
    '玻璃效果在 Sketch 兼容导出中降级为高斯模糊，折射外观无法在原生 Sketch 中完整保留。',
    'Glass effects fall back to Gaussian blur in Sketch compatibility export, losing refraction.',
  ],
  'effect-multiple-blurs-collapsed': [
    '图层上的多个模糊效果在 Sketch 兼容格式中已合并为单一模糊。',
    'Multiple blur effects on a layer were collapsed into a single blur for Sketch compatibility.',
  ],
  'zoom-blur-invalid-parameters;source-retained': [
    '部分缩放模糊（Zoom Blur）参数无效，已保留原始数据但未绘制该效果。',
    'Some Zoom Blur effects have invalid parameters and were not rendered; original data was preserved.',
  ],
  'unknown-blur-type-not-modeled;source-blur-retained': [
    '文件包含暂不支持的 Sketch 模糊类型，已保留原始效果参数但未在画布绘制。',
    'The file contains an unsupported Sketch blur type; original blur data was preserved without rendering.',
  ],
  'plus-blend-native-roundtrip-preserved-portable-compositing-differs': [
    '部分图层使用了 Sketch 的 Plus 混合模式，画布叠加结果可能与原生 Sketch 略有差异；导出回 .sketch 时会保留原始模式。',
    'Some layers use Sketch Plus blend modes; portable compositing may differ slightly from native Sketch, while the original mode is preserved on .sketch export.',
  ],
  'progressive-background-blur-portable-sketch-keeps-filter-support': [
    '渐进背景模糊已按兼容模式映射，导出回 Sketch 时保留滤镜支持。',
    'Progressive background blur was mapped in portable mode while preserving Sketch filter support.',
  ],
  'progressive-blur-ellipse-outside-model': [
    '椭圆渐进模糊超出当前支持范围，效果可能与原文件不同，原始参数已保留。',
    'An elliptical progressive blur is outside the supported model and may differ from the source file; original parameters were preserved.',
  ],
  'progressive-blur-endpoints-missing': [
    '部分渐进模糊缺少起止点参数，未完整渲染，原始参数已保留。',
    'A progressive blur is missing endpoint parameters and could not be fully rendered; original parameters were preserved.',
  ],
  'progressive-blur-endpoints-outside-model': [
    '部分渐进模糊的起止点参数超出支持范围，效果可能与原文件不同，原始参数已保留。',
    'Some progressive blur endpoints fall outside the supported model and may render differently; original parameters were preserved.',
  ],
  'progressive-blur-gradient-missing': [
    '部分渐进模糊缺少渐变定义，未完整渲染，原始参数已保留。',
    'A progressive blur is missing its gradient definition and could not be fully rendered; original parameters were preserved.',
  ],
  'progressive-blur-needs-layer-bounds': [
    '部分渐进模糊依赖有效图层尺寸，当前图层尺寸不足导致效果未完整绘制。',
    'A progressive blur requires non-empty layer bounds and could not be fully rendered on this layer.',
  ],
  'progressive-blur-radius-outside-model': [
    '部分渐进模糊半径超出支持范围，效果可能与原文件略有差异。',
    'A progressive blur radius falls outside the supported range and may render slightly differently.',
  ],
  'progressive-blur-stop-alpha-conflict': [
    '部分渐进模糊色标透明度存在冲突，已按兼容方式处理，建议核对外观。',
    'A progressive blur has conflicting stop alpha values and was imported in compatibility mode; please review its appearance.',
  ],
  'progressive-blur-stop-alpha-outside-unit-interval': [
    '部分渐进模糊色标透明度超出有效范围，已按兼容方式处理。',
    'A progressive blur stop alpha falls outside the valid range and was imported in compatibility mode.',
  ],
  'progressive-blur-stop-count-outside-model': [
    '部分渐进模糊的色标数量超出支持范围，外观可能与原文件不同，原始参数已保留。',
    'A progressive blur has more stops than supported and may appear differently; original parameters were preserved.',
  ],
  'progressive-blur-stop-offset-outside-unit-interval': [
    '部分渐进模糊色标位置超出有效范围，已按兼容方式处理。',
    'A progressive blur stop offset falls outside the valid range and was imported in compatibility mode.',
  ],
  'progressive-blur-stops-missing': [
    '部分渐进模糊缺少色标信息，未完整渲染，原始参数已保留。',
    'A progressive blur is missing gradient stops and could not be fully rendered; original parameters were preserved.',
  ],
  'progressive-blur-unsupported-effect': [
    '部分渐进模糊效果类型暂不支持直接渲染，原始参数已保留。',
    'A progressive blur effect variant is not directly supported for rendering; original parameters were preserved.',
  ],
  'progressive-blur-unsupported-gradient': [
    '部分渐进模糊使用了暂不支持的渐变类型，原始参数已保留。',
    'A progressive blur uses an unsupported gradient type; original parameters were preserved.',
  ],

  // Fills, borders, corners & color adjustments
  'noise-fill-not-modeled;source-retained': [
    'Sketch 噪点填充（Noise Fill）暂不支持直接渲染，原始填充参数已保留，建议保留原文件。',
    'Sketch noise fills cannot be rendered directly yet; original fill settings were preserved—keep the source file.',
  ],
  'pattern-tile-spacing-omitted': [
    '导出到 Sketch 时未保留图片平铺间距。请保留原始 FD 文件。',
    'Sketch export omitted the image tile spacing. Keep the original FD file.',
  ],
  'pattern-tile-rotation-omitted': [
    '导出到 Sketch 时未保留图片平铺旋转角度。请保留原始 FD 文件。',
    'Sketch export omitted the image tile rotation. Keep the original FD file.',
  ],
  'pattern-tile-scale-not-modeled;source-retained': [
    '图案平铺填充的缩放比例暂未完全应用，原始填充参数已保留。',
    'Pattern tile fill scaling is not fully modeled yet; original fill parameters were preserved.',
  ],
  'color-controls-not-modeled;source-retained': [
    'Sketch 图片色彩调整（色相/饱和度/亮度/对比度）暂不支持直接绘制，原始调整参数已保留。',
    'Sketch color adjustment controls (hue, saturation, brightness, contrast) cannot be rendered directly yet; original parameters were preserved.',
  ],
  'multiple-color-controls-collapsed': [
    '多个图片色彩调整在 Sketch 兼容格式中已合并为单一配置。',
    'Multiple color adjustments were collapsed into one configuration for Sketch compatibility.',
  ],
  'fill-mesh-rasterized': [
    '网格渐变在 Sketch 兼容格式中会栅格化为位图填充，请保留 .fd 文件以继续编辑网格渐变。',
    'Mesh gradients are rasterized to bitmap fills in Sketch compatibility output; keep the .fd file to edit mesh gradients.',
  ],
  'video-fill-exported-as-static-poster': [
    '视频填充在 Sketch 兼容格式中按静态封面图导出，播放与时间轴不会保留。',
    'Video fills export as static poster images in Sketch compatibility output; playback and timing are not preserved.',
  ],
  'effect-noise-omitted': [
    '过程噪声效果在 Sketch 兼容格式中已省略，请保留 .fd 文件。',
    'Procedural noise effects were omitted from the Sketch compatibility copy; keep the .fd file.',
  ],
  'effect-texture-omitted': [
    '纹理效果在 Sketch 兼容格式中已省略，请保留 .fd 文件。',
    'Texture effects were omitted from the Sketch compatibility copy; keep the .fd file.',
  ],
  'effect-gradient-blur-omitted': [
    '渐变模糊效果在 Sketch 兼容格式中已省略，请保留 .fd 文件。',
    'Gradient blur effects were omitted from the Sketch compatibility copy; keep the .fd file.',
  ],
  'stroke-variable-width-flattened': [
    '变宽描边在 Sketch 兼容格式中按统一宽度导出，变宽轮廓不会保留。',
    'Variable-width strokes were flattened to a uniform width for Sketch compatibility.',
  ],
  'dynamic-stroke-settings-omitted': [
    '动态描边设置（频率、波动、平滑）未写入 Sketch 副本，描边已按普通线条导出；请保留 .fd 文件以继续编辑动态描边。',
    'Dynamic stroke settings (frequency, wiggle, smoothness) were not written to the Sketch copy; the stroke exported as a plain line. Keep the .fd file to edit dynamic strokes.',
  ],
  'whiteboard-metadata-omitted': [
    '白板容器元数据（便签、表格、代码块或白板图形）未写入 Sketch 副本，可见内容已作为普通图层导出；请保留 .fd 文件以保留白板结构。',
    'Whiteboard container metadata (sticky notes, tables, code blocks or whiteboard shapes) was not written to the Sketch copy; visible content exported as ordinary layers. Keep the .fd file to retain the whiteboard structure.',
  ],
  'document-animation-timeline-omitted': [
    '文档动画时间轴与关键帧未写入 Sketch 副本；请保留 .fd 文件。',
    'The document animation timeline and keyframes were not written to the Sketch copy; keep the .fd file.',
  ],
  'document-reviews-and-comments-omitted': [
    '评论、评审记录与标注未写入 Sketch 副本；请保留 .fd 文件。',
    'Comments, review records and annotations were not written to the Sketch copy; keep the .fd file.',
  ],
  'dev-status-omitted': [
    'Dev Status（待开发 / 已完成）未写入 Sketch 副本；请保留 .fd 文件。',
    'Dev Status (ready for dev / completed) was not written to the Sketch copy; keep the .fd file.',
  ],
  'document-non-swatch-variables-omitted': [
    '非色板变量无法作为 Sketch 原生色板保存，仅保留在源元数据中。',
    'Non-swatch variables have no native Sketch swatch home and remain source metadata only.',
  ],
  'document-variable-modes-projected': [
    '多模式变量绑定仅按当前模式投影到 Sketch 色板，其他模式不会在 Sketch 中保留。',
    'Multi-mode variable bindings were projected to the active mode in Sketch swatches; other modes are not preserved.',
  ],
  'fill-diamond->radial': [
    '菱形渐变在 Sketch 兼容格式中已近似为径向渐变，外观可能需要核对。',
    'Diamond gradients were approximated as radial gradients for Sketch compatibility; please review.',
  ],
  'fill-radial-skew-approximated': [
    '部分椭圆径向渐变仍为近似显示，原始渐变参数已保留。',
    'Some elliptical radial gradients are shown approximately while preserving their original parameters.',
  ],
  'adaptable-color-appearance-values-in-bindings': [
    'Sketch 自适应浅色/深色外观颜色已保留在源数据中，当前画布按主色值显示。',
    'Sketch light/dark appearance adaptive color values were retained in source metadata; the canvas displays the primary color.',
  ],
  'border-center-dashes-mixed-per-stroke': [
    '多条描边具有不同的居中虚线设置，Sketch 兼容格式中按统一描边选项保留。',
    'Mixed per-stroke centered dash settings were unified to Sketch’s single border options.',
  ],
  'border-dash-offset-omitted': [
    '描边虚线偏移量未写入原生 Sketch 描边选项，虚线起始位置可能略有差异。',
    'Stroke dash offset is not supported in native Sketch border options; dash phase may differ slightly.',
  ],
  'border-markers-mixed-per-stroke': [
    '多条描边具有不同的端点箭头设置，Sketch 兼容格式中按统一选项保留。',
    'Mixed per-stroke arrow markers were unified to Sketch’s single border options.',
  ],
  'border-miter-limit-mixed-per-stroke': [
    '多条描边具有不同的斜接限制，Sketch 兼容格式中按统一选项保留。',
    'Mixed per-stroke miter limits were unified to Sketch’s single border options.',
  ],
  'border-options-mixed-per-stroke': [
    '多条描边具有不同的端点/连接样式，Sketch 兼容格式中按统一描边选项保留。',
    'Mixed per-stroke cap/join options were unified to Sketch’s single border options.',
  ],
  'invalid-sketch-border-sides': [
    '部分独立四边描边参数无效，已回退为常规描边显示，原始数据已保留。',
    'Some per-side Sketch border settings were invalid and fell back to standard borders; source data was preserved.',
  ],
  'marker-diamond-not-expressible': [
    '菱形端点箭头无法在原生 Sketch 中直接表示，可能显示为其他箭头样式。',
    'Diamond stroke markers cannot be represented directly in native Sketch and may appear differently.',
  ],
  'marker-open-circle->filled-circle': [
    '空心圆端点在 Sketch 兼容格式中映射为实心圆端点。',
    'Open circle stroke markers map to filled circles in Sketch compatibility format.',
  ],
  'marker-open-square->filled-square': [
    '空心方块端点在 Sketch 兼容格式中映射为实心方块端点。',
    'Open square stroke markers map to filled squares in Sketch compatibility format.',
  ],
  'shapepath-point-corner-radius-not-modeled': [
    '部分矢量路径的独立顶点圆角暂不支持直接渲染，可能需要核对圆角外形；原始路径数据已保留。',
    'Per-vertex corner radii on some vector paths are not directly modeled yet; please review corner shapes—source path data was preserved.',
  ],
  'corner-smoothing-quantized-to-sketch-smooth': [
    '平滑圆角参数已按 Sketch 的平滑圆角档位近似保留。',
    'Corner smoothing was quantized to Sketch’s smooth-corner setting.',
  ],
  'invalid-container-corner-radii': [
    '部分容器圆角参数无效，已按安全默认值显示，原始参数已保留。',
    'Some container corner radius values were invalid and used safe defaults; original parameters were preserved.',
  ],
  'unknown-container-corner-shape': [
    '容器使用了暂不支持的圆角形状类型，已按标准圆角显示，原始参数已保留。',
    'A container uses an unsupported corner shape and renders with standard rounded corners; original parameters were preserved.',
  ],
  'unknown-rectangle-point-corner-style': [
    '矩形顶点使用了暂不支持的圆角样式，已按标准圆角显示，原始参数已保留。',
    'A rectangle uses an unsupported vertex corner style and renders with standard rounded corners; original parameters were preserved.',
  ],
  'network-contours-split-into-layers': [
    'Sketch 副本将包含多个轮廓或分支的矢量保存为形状组。重新打开后，每个轮廓都是可单独选择和编辑的子图层。如需维持原有图层结构，请保留 .fd 原稿。',
    'The Sketch copy stores vectors with multiple contours or branches as shape groups. When you reopen it, you can select and edit each contour separately as a child layer. Keep the .fd file for the original layer structure.',
  ],
  'network-topology-flattened-to-ring': [
    '复杂分支矢量网络在 Sketch 兼容格式中已展平为闭合路径轮廓。',
    'Complex branching vector networks were flattened to ring paths for Sketch compatibility.',
  ],
  'outline-mask-paint-disabled-for-native-sketch': [
    '轮廓蒙版的填充/描边已在原生 Sketch 兼容数据中关闭，以匹配 Sketch 的蒙版语义。',
    'Outline mask fills/strokes were disabled in native Sketch data to match Sketch masking semantics.',
  ],
  'group-pass-through-isolated-in-sketch': [
    '该组在 Sketch 中没有「穿透」混合模式，已写成普通组：组的混合模式会从穿透变为正常，组内带混合模式的子图层不再与组外底层内容混合，重开后颜色可能与原稿不同。请保留原始文件并核对外观。',
    'Sketch has no pass-through blend mode, so this group was written as a normal group: its blend mode changes from pass-through to normal, and children with their own blend modes no longer blend with the content behind the group; colors may change on reopen. Keep the original file and review the appearance.',
  ],

  // Text & typography
  'sketch-archived-text-attributes-partially-supported': [
    '部分 Sketch 归档文字属性仅获得部分支持，文字排版细节可能需要人工核对；建议保留原文件。',
    'Some archived Sketch text attributes are only partially supported; review text typography details and keep the original .sketch file.',
  ],
  'text-wrap-in-userInfo-native-sketch-may-wrap-differently': [
    '文字自动换行设置保存在兼容元数据中，原生 Sketch 打开时换行位置可能略有不同。',
    'Text wrapping behavior is stored in compatibility metadata; native Sketch may wrap lines slightly differently.',
  ],
  'text-sizing-not-representable-in-native-sketch': [
    '部分文本框尺寸模式无法在原生 Sketch 中精确表示，打开时断行或宽高可能略有差异。',
    'Some text box sizing modes cannot be represented exactly in native Sketch; wrapping or box size may differ slightly.',
  ],
  'text-vertical-alignment-value-not-modeled': [
    '部分文字的垂直对齐方式暂不支持直接模拟，显示位置可能与 Sketch 不同；原始设置已保留。',
    'Vertical alignment on some text layers is not modeled directly and may differ from Sketch; original settings were preserved.',
  ],
  'text-transform-value-not-modeled': [
    '部分文字的大小写转换样式暂不支持直接模拟，已保留原始文字内容与设置。',
    'Some text case transform values are not modeled directly; original text content and settings were preserved.',
  ],
  'text-case-smallcaps': [
    '小型大写字母（Small Caps）排版样式可能需要核对，原始文字设置已保留。',
    'Small Caps typography may need review; original text settings were preserved.',
  ],
  'text-case-smallcaps-forced': [
    '强制小型大写字母排版样式可能需要核对，原始文字设置已保留。',
    'Forced Small Caps typography may need review; original text settings were preserved.',
  ],
  'text-case-title': [
    '首字母大写（Title Case）样式可能需要核对，原始文字设置已保留。',
    'Title Case styling may need review; original text settings were preserved.',
  ],
  'paragraph-values-outside-supported-range': [
    '部分文字段落参数超出支持范围，已按默认段落设置显示，原始数据已保留。',
    'Some paragraph spacing values fall outside the supported range and use defaults; original data was preserved.',
  ],
  'paragraph-tightening-not-modeled': [
    'Sketch 文字段落自动紧凑（Tightening）暂不支持直接模拟，行内字距可能与 Sketch 略有差异。',
    'Sketch paragraph tightening is not modeled directly; character spacing may differ slightly from Sketch.',
  ],
  'synthetic-text-italic': [
    '所选字体缺少独立斜体字形，文字按合成倾斜或常规样式显示。',
    'The font lacks a dedicated italic face; text may render using synthetic slanting or regular style.',
  ],
  'unsupported-font-variation': [
    '部分可变字体轴参数暂不支持直接应用，已保留原始字体设置。',
    'Some variable font variation axes cannot be applied directly; original font settings were preserved.',
  ],
  'text-opentype-in-userInfo': [
    '文字 OpenType 特性已保存在兼容元数据中，原生 Sketch 打开时可能无法直接启用。',
    'Text OpenType features were saved in compatibility metadata and may not activate directly in native Sketch.',
  ],
  'text-opentype-ranges-changed': [
    '文字区段发生变动，部分原有局部 OpenType 特性范围可能需要重新核对。',
    'Text ranges changed; some localized OpenType feature ranges may need review.',
  ],

  // Symbols, shared styles, components & overrides
  'unresolved shared style reference retained as source metadata.': [
    '部分图层引用的共享样式在当前文件中未找到定义，画布保留其现有外观，原始样式引用已保留。',
    'Some layers reference a shared style whose definition is missing from this file; their current appearance and original style reference were preserved.',
  ],
  'external symbols without an embedded master remain source data.': [
    '部分外部组件库符号未包含嵌入主组件，无法在本地直接编辑其主定义，原始数据已保留。',
    'Some external library symbols have no embedded master component and cannot be edited locally; their source data was preserved.',
  ],
  'additional compatibility notices omitted; inspect retained source fields.': [
    '其余更多兼容提示已省略，原始文件的兼容字段均已保留，建议保留原始 .sketch 文件。',
    'Additional compatibility notices were omitted; all source compatibility fields were retained—keep the original .sketch file.',
  ],
  'image override reference unresolved; source value retained': [
    '部分组件实例的图片覆盖资源未解析成功，已保留原始覆盖记录并显示默认图片。',
    'An image override reference on a symbol instance could not be resolved; the original override value was preserved.',
  ],
  'sketch-foreign-symbol:library-link-static;originalMaster-preserved-raw': [
    '外部库组件已作为静态本地副本导入，不会随外部库自动更新；原始库引用信息已保留。',
    'External library symbols were imported as static local copies and will not auto-sync with the source library; original link metadata was preserved.',
  ],
  'Variant set cannot be switched locally. Original properties and configurations are retained.': [
    '部分 Sketch 变体组件集暂不支持在本地切换变体，原始属性和配置已无损保留。',
    'Some Sketch variant sets cannot be switched locally yet; original properties and configurations were preserved.',
  ],
  'component-definition-in-userInfo': [
    '组件定义扩展信息保存在兼容元数据中，原生 Sketch 打开时仅显示基础组件结构。',
    'Extended component definitions are stored in compatibility metadata; native Sketch shows the base symbol structure.',
  ],
  'component-override-path-in-userInfo': [
    '嵌套组件覆盖路径保存在兼容元数据中，导出回原生 Sketch 时可能需要核对覆盖结果。',
    'Nested component override paths are stored in compatibility metadata; review overrides if reopening in native Sketch.',
  ],
  'component-overrides-in-userInfo': [
    '部分组件实例覆盖属性保存在兼容元数据中，原生 Sketch 打开时可能无法直接编辑。',
    'Some component instance overrides are stored in compatibility metadata and may not be editable directly in native Sketch.',
  ],
  'override-properties-binding-unreadable': [
    '部分组件覆盖配置未能完整解析，已跳过损坏字段并保留其余内容。',
    'Some component override binding metadata could not be read and was skipped while keeping the rest of the layer.',
  ],

  // Prototypes & export settings
  'unsupported-custom-prototype-viewport': [
    '部分原型自定义视口设置暂不支持，预览时将按画板原始尺寸显示，原始设置已保留。',
    'Some custom prototype viewport settings are unsupported; preview uses the frame size while preserving the source settings.',
  ],
  'unsupported-prototype-visibility': [
    '部分原型层的可见性模式暂不支持，画布保留普通图层显示，原始设置已保留。',
    'Some prototype visibility modes are unsupported; the layer renders normally while preserving source settings.',
  ],
  'prototype-interactions-in-userInfo': [
    '部分原型交互保存在兼容元数据中，原生 Sketch 打开时仅保留基础跳转连线。',
    'Some prototype interactions are stored in compatibility metadata; native Sketch preserves only basic flow links.',
  ],
  'prototypeInteractions-payload-unreadable': [
    '部分原型交互数据格式无法读取，已保留原始字段但未转换为可播放交互。',
    'Some prototype interaction metadata could not be parsed; raw data was preserved without creating playable flows.',
  ],
  'prototypeInteractions-dangling-target-dropped': [
    '部分兼容元数据中的原型交互指向已删除的图层，这些交互已跳过。',
    'Some prototype interactions in compatibility metadata targeted deleted layers and were skipped.',
  ],
  'flow-hold-trigger-approximated': [
    '原生 Sketch 连线仅能表达单次悬停/按下触发；按住或悬停期间保持的完整交互已保存在兼容元数据中。',
    'Native Sketch flow links only express one-shot hover/press triggers; full hold behavior was preserved in compatibility metadata.',
  ],
  'flow-destination-unresolved': [
    '部分原型跳转连线的目标画板不存在或未解析成功，原始连线数据已保留。',
    'Some prototype flow links point to a missing or unresolved destination artboard; source flow metadata was preserved.',
  ],
  'flow-easing-curve-not-in-sketch-flow': [
    '部分原型交互的缓动曲线无法写入原生 Sketch 连线，过渡动画节奏可能略有差异。',
    'Some prototype easing curves cannot be stored in native Sketch flows; transition timing may differ slightly.',
  ],
  'flow-overlay-animation-unmapped': [
    '部分原型浮层（Overlay）的过渡动画暂未映射到可播放动画，原始设置已保留。',
    'Some prototype overlay transition animations were not mapped to playable animations; source settings were preserved.',
  ],
  'flow-overlay-position-not-serialized': [
    '部分原型浮层（Overlay）的定位信息无法写入原生 Sketch 连线，已保存在兼容元数据中。',
    'Some prototype overlay positions could not be serialized to native Sketch flows and were stored in compatibility metadata.',
  ],
  'flow-overlayRelativePosition-unmapped': [
    '部分原型浮层的相对定位规则暂未完整映射，预览时浮层位置可能需要核对；原始设置已保留。',
    'Some prototype overlay relative positioning settings were not fully mapped; review overlay placement during preview—source settings were preserved.',
  ],
  'flow-overlaySettings-position-unmapped': [
    '部分原型浮层的对齐定位参数暂未完整映射，预览时浮层位置可能需要核对；原始设置已保留。',
    'Some prototype overlay position settings were not fully mapped; review overlay placement during preview—source settings were preserved.',
  ],
  'export-setting-preserved-without-local-render-support': [
    '部分 Sketch 导出预设使用了暂不支持本地渲染的格式或参数，导出配置已原样保留。',
    'Some Sketch export presets use formats or options not supported for local rendering yet; export settings were preserved as-is.',
  ],

  // PDF import notices (for en-US translation)
  'PDF Helvetica 文字已转为可编辑文字，使用随包替代字体 Inter，字形和字距可能有差异': [
    'PDF Helvetica 文字已转为可编辑文字，使用随包替代字体 Inter，字形和字距可能有差异',
    'PDF Helvetica text was converted to editable text using the bundled Inter substitute font; glyph shapes and spacing may differ slightly.',
  ],
  'PDF 中使用未支持字体、编码或绘制模式的文字未转换': [
    'PDF 中使用未支持字体、编码或绘制模式的文字未转换',
    'Some PDF text using unsupported fonts, encodings, or rendering modes could not be converted.',
  ],
  'PDF 中未支持的剪裁、透明度模式、图形或图像指令未完整转换': [
    'PDF 中未支持的剪裁、透明度模式、图形或图像指令未完整转换',
    'Some unsupported PDF clipping, transparency, graphics, or image operators could not be fully converted.',
  ],
})

const MAX_NOTICE_GROUP_NAME_CHARS = 64
const PASS_THROUGH_GROUP_ISOLATED = /^group-pass-through-isolated-in-sketch:blends=([^:]*):group=([\s\S]*)$/
const UNKNOWN_LAYER_CLASS = /^sketch-unknown-layer-class:(.+)$/
const OVERRIDE_IMAGE_UNRESOLVED = /^override-(.+)-image-ref-unresolved$/
const FLOW_UNMAPPED_FIELD = /^flow-(actionType|animationType|interactionTrigger|animationTiming)=(.+)$/
const FIG_FALLBACK_CONVERSION = /^FIG used fig2sketch compatibility conversion; native import failed: ([\s\S]+)$/
const FIG_DOCUMENT_NOTE = /^FIG document: ([\s\S]+)$/
const FIG_NODE_PROTOTYPE = /^FIG ([^:]+): prototype interactions retained as source metadata, not executable$/
const FIG_NODE_NOTE = /^FIG ([^:]+): ([\s\S]+)$/

/** Detects raw internal slug tokens (e.g. `foo-bar-baz` or `foo-bar;baz`) so
 * future kernel diagnostic codes never leak verbatim to end users. */
const RAW_DIAGNOSTIC_SLUG = /^[a-z][a-z0-9A-Z_]*(?:[-;:>][a-z0-9A-Z_()]+)+$/

function pick(pair: BilingualMessage, locale: InterfaceLocale): string {
  return locale === 'en' ? pair[1] : pair[0]
}

export function translateSketchKernelDiagnostic(message: string, locale: InterfaceLocale): string | null {
  const trimmed = message.trim()
  if (!trimmed) return null

  const figFallback = FIG_FALLBACK_CONVERSION.exec(trimmed)
  if (figFallback) {
    return locale === 'en'
      ? 'This .fig file was imported through compatibility conversion because native import could not read all structures. Please review the layers and keep the original .fig file.'
      : '此 .fig 文件已通过兼容模式转换导入（原生解析未能完整读取部分结构），请核对画布内容并保留原始 .fig 文件。'
  }
  const figProto = FIG_NODE_PROTOTYPE.exec(trimmed)
  if (figProto) {
    return locale === 'en'
      ? 'Prototype interactions were preserved as source metadata and cannot be played directly yet.'
      : '原型交互已保留为来源数据，尚不能直接播放。'
  }
  const figDoc = FIG_DOCUMENT_NOTE.exec(trimmed)
  if (figDoc) {
    const inner = translateSketchKernelDiagnostic(figDoc[1], locale)
    if (inner) return inner
  }
  const figNode = FIG_NODE_NOTE.exec(trimmed)
  if (figNode) {
    const inner = translateSketchKernelDiagnostic(figNode[2], locale)
    if (inner) return inner
  }

  const hasSketchPrefix = /^Sketch:\s*/i.test(trimmed)
  const body = hasSketchPrefix ? trimmed.replace(/^Sketch:\s*/i, '').trim() : trimmed

  const meshRaster = /^fill-mesh-rasterized:(\d+)x(\d+)$/.exec(body)
  if (meshRaster) {
    const messages = {
      'zh-CN': `网格渐变已栅格化为 ${meshRaster[1]}×${meshRaster[2]} PNG 位图填充；请保留 .fd 文件以继续编辑网格渐变。`,
      en: `Mesh gradients were rasterized to ${meshRaster[1]}×${meshRaster[2]} PNG bitmap fills; keep the .fd file to edit mesh gradients.`,
    }
    return messages[locale]
  }
  if (Object.prototype.hasOwnProperty.call(SKETCH_DIAGNOSTIC_CATALOG, body)) {
    return pick(SKETCH_DIAGNOSTIC_CATALOG[body], locale)
  }

  const passThroughGroup = PASS_THROUGH_GROUP_ISOLATED.exec(body)
  if (passThroughGroup) {
    const parts = passThroughGroup[1].slice(0, 256).split(',').filter(Boolean)
    const labels = parts
      .filter(mode => !/^\+\d+$/.test(mode))
      .map(mode => blendModeLabel(mode, locale))
    const extra = Number(parts.find(mode => /^\+\d+$/.test(mode))?.slice(1) ?? 0)
    if (!labels.length && extra <= 0) {
      return pick(SKETCH_DIAGNOSTIC_CATALOG['group-pass-through-isolated-in-sketch'], locale)
    }
    const modes = locale === 'en'
      ? `${labels.join(', ')}${extra > 0 ? ` and ${extra} more` : ''}`
      : `${labels.join('、')}${extra > 0 ? `等 ${extra} 种` : ''}`
    const rawGroup = passThroughGroup[2].replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
    const group = rawGroup
      ? [...rawGroup].slice(0, MAX_NOTICE_GROUP_NAME_CHARS).join('')
      : locale === 'en' ? 'Unnamed group' : '未命名组'
    return locale === 'en'
      ? `Group “${group}” uses pass-through blending, which Sketch cannot represent: it was written as a normal group, so children using ${modes} blending no longer blend with the content behind the group and colors will change on reopen. Keep the original file and review the appearance.`
      : `组「${group}」是穿透混合组，Sketch 无法保留穿透：已写成普通组，组内使用${modes}混合模式的子图层不再与组外底层内容混合，重开后颜色会与原稿不同。请保留原始文件并核对外观。`
  }

  const unknownClass = UNKNOWN_LAYER_CLASS.exec(body)
  if (unknownClass) {
    const cls = unknownClass[1].trim()
    return locale === 'en'
      ? `The file contains an unsupported Sketch layer type (${cls}); it was preserved as source metadata—keep the original .sketch file.`
      : `文件包含暂不支持的 Sketch 图层类型（${cls}），已保留为源元数据，建议保留原始 .sketch 文件。`
  }

  if (OVERRIDE_IMAGE_UNRESOLVED.test(body)) {
    return pick(SKETCH_DIAGNOSTIC_CATALOG['image override reference unresolved; source value retained'], locale)
  }

  const flowField = FLOW_UNMAPPED_FIELD.exec(body)
  if (flowField) {
    return locale === 'en'
      ? 'Some Sketch prototype flow options could not be mapped directly; original flow settings were preserved.'
      : '部分 Sketch 原型连线选项暂未完整映射，原始连线设置已保留。'
  }

  // Fallback for any unrecognized kebab-case / semicolon-delimited kernel slug.
  if (hasSketchPrefix && RAW_DIAGNOSTIC_SLUG.test(body)) {
    return locale === 'en'
      ? 'Some Sketch-specific properties were imported in compatibility mode with original metadata preserved; review visual details and keep the original .sketch file.'
      : '部分 Sketch 专有属性已按兼容模式导入并保留原始参数，建议核对画布外观并保留原始 .sketch 文件。'
  }

  return null
}
