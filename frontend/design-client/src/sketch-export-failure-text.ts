import { translateSketchKernelDiagnostic } from './sketch-import-warning-catalog'
import type { InterfaceLocale } from './interface-preference'
import type { DesignDocument } from './model'
import { bilingual } from './sketch-compat-messages'

/** Kernel refusal (interop_resources.rs) when two embedded fonts share one Sketch PostScript name.
 * Older builds and wrappers may use single quotes, backticks, or plain quotes around the name. */
const FONT_CONFLICT = /Conflicting embedded fonts share Sketch PostScript name\s+(?:`([^`]+)`|'([^']+)'|"([^"]+)"|“([^”]+)”|「([^」]+)」|([^\s，。；]+))/i
const REFUSAL_TAG = /\[sketch-refusal:([a-z0-9-]+)\]/i
const UUID_SHAPED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_ANYWHERE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const LAYER_ID_PATTERN = /(?:layer|instance)\s+`([^`]+)`/g
const REFUSAL_LOCALE = { 'zh-CN': 'zh', en: 'en' } as const

type RefusalContext = { layer: (id: string) => string }
type RefusalEntry = {
  match: RegExp
  zh: (match: RegExpExecArray, context: RefusalContext) => string
  en: (match: RegExpExecArray, context: RefusalContext) => string
}

function cleanLabel(raw: string, max = 80) {
  return [...raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, max).join('')
}

/** Hide internal UUID layer ids from localized messages; the UI resolves the
 * user-visible layer name before calling this helper when a document exists. */
function safeLayer(raw: string, context: RefusalContext) {
  const label = cleanLabel(raw)
  return UUID_SHAPED.test(label) ? context.layer(label) : label
}

/** Refusals a Sketch compatibility export can return. Each entry matches one
 * refusal so an unrelated failure keeps its existing handling. */
const ENTRIES: readonly RefusalEntry[] = [
  {
    match: /Sketch rounded oval export requires an explicit vector conversion/,
    zh: () => '无法导出 Sketch：这个椭圆带有圆角，而 Sketch 的原生椭圆没有圆角。请先把它转换为矢量路径，或保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。',
    en: () => 'Cannot export Sketch: this oval carries a corner radius and a native Sketch oval has none. Convert it to a vector path first, or keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.',
  },
  {
    match: /Sketch parametric arc export requires an explicit vector conversion/,
    zh: () => '无法导出 Sketch：这个图层带有参数圆弧，Sketch 无法无损表示。请先把它转换为矢量路径，或保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。',
    en: () => 'Cannot export Sketch: this layer carries a parametric arc that Sketch cannot represent losslessly. Convert it to a vector path first, or keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.',
  },
  {
    match: /Sketch cannot preserve image transform\/adjust/,
    zh: () => '无法导出 Sketch：这张图片带有调整或变换，Sketch 无法无损保留。请保存 .fd 原生文件，或改用“保留外观并导出”。',
    en: () => 'Cannot export Sketch: this image carries adjustments or a transform that Sketch cannot keep losslessly. Save the native .fd file, or use “Preserve Appearance and Export”.',
  },
  {
    match: /Sketch cannot preserve independent fill and stroke paths on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的填充路径和描边路径互相独立，Sketch 只能保存一条可编辑路径。请保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。`,
    en: (m, c) => `Cannot export Sketch: layer ${c.layer(m[1])} has independent fill and stroke paths and Sketch keeps only one editable path. Keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.`,
  },
  {
    match: /Sketch cannot preserve a compound independent (.+?) path on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[2])} 的${m[1] === 'Stroke' ? '描边' : '填充'}复合路径无法在 Sketch 中无损拆分。请保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。`,
    en: (m, c) => `Cannot export Sketch: the compound ${m[1] === 'Stroke' ? 'stroke' : 'fill'} path on layer ${c.layer(m[2])} cannot be split losslessly in Sketch. Keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.`,
  },
  {
    match: /Sketch cannot preserve independently aligned strokes on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的独立描边对齐方式无法无损保留。请保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。`,
    en: (m, c) => `Cannot export Sketch: independently aligned strokes on layer ${c.layer(m[1])} cannot be preserved losslessly. Keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.`,
  },
  {
    match: /Sketch export cannot represent scaled or sheared affine placement on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的放置带有缩放或斜切，Sketch 只能保存刚性放置。请使用原生 .fd 文档；也可以选择「烘焙为矢量并继续导出」。`,
    en: (m, c) => `Cannot export Sketch: layer ${c.layer(m[1])} uses a scaled or sheared placement and Sketch only keeps rigid placement. Use the native .fd document; you can also choose “Bake to vectors and continue exporting”.`,
  },
  {
    match: /Sketch export cannot preserve the prototype reference to variable `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：原型引用了变量 ${c.layer(m[1])}，但文档里找不到这个变量，或它的取值引用了 Sketch 无法原样带走的原生色板变量。请保存 .fd 或 .fig 原生文档，或先移除该变量引用。`,
    en: (m, c) => `Cannot export Sketch: the prototype references variable ${c.layer(m[1])}, but the document has no such variable, or its value aliases a native colour-swatch variable a Sketch archive re-derives under another key. Save the native .fd or .fig document, or remove the variable reference first.`,
  },
  {
    match: /Sketch export cannot preserve (?:the prototype variable-mode reference to collection `([^`]+)`|a prototype variable reference)/,
    zh: (m, c) => `无法导出 Sketch：原型的变量模式引用了变量集合${m[1] ? ` ${c.layer(m[1])}` : ''}，而文档里没有这个集合。请保存 .fd 或 .fig 原生文档，或先移除该模式引用。`,
    en: (m, c) => `Cannot export Sketch: the prototype variable-mode reference names variable collection${m[1] ? ` ${c.layer(m[1])}` : ''}, which the document does not define. Save the native .fd or .fig document, or remove the mode reference first.`,
  },
  {
    match: /Sketch export cannot preserve more than (\d+) prototype-referenced variables/,
    zh: m => `无法导出 Sketch：原型引用的变量超过 ${m[1]} 个上限。请保存 .fd 或 .fig 原生文档，或先减少变量引用。`,
    en: m => `Cannot export Sketch: the prototype references more than ${m[1]} variables. Save the native .fd or .fig document, or reduce the variable references first.`,
  },
  {
    match: /Sketch export cannot preserve editable 3D effects/,
    zh: () => '无法导出 Sketch：文档包含可编辑的 3D 变换或透视效果，Sketch 无法保留。请保留 .fd 原生文件；也可以选择「丢弃专有属性并继续导出」（丢弃 3D 效果）或「栅格化并导出 PNG」保留当前外观。',
    en: () => 'Cannot export Sketch: the document contains editable 3D transforms or perspective effects that Sketch cannot keep. Keep the native .fd file; you can also choose “Discard proprietary attributes and continue exporting” to omit the 3D effects, or “Rasterize and export PNG” to preserve the current appearance.',
  },
  {
    match: /Sketch export cannot preserve text on a path/,
    zh: () => '无法导出 Sketch：路径文字无法在 Sketch 中保留为可编辑文字。请保留 .fd 原生文件；也可以选择「丢弃专有属性并继续导出」把路径文字降级为普通文字，或选择「栅格化并导出 PNG」保留外观。',
    en: () => 'Cannot export Sketch: text on a path cannot stay editable in Sketch. Keep the native .fd file; you can also choose “Discard proprietary attributes and continue exporting” to downgrade it to plain text, or “Rasterize and export PNG” to preserve the appearance.',
  },
  {
    match: /Sketch cannot preserve editable vector brush on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 使用了可编辑矢量笔刷，Sketch 无法保留笔刷编辑。请保留原生 .fd 文件；也可以选择「丢弃专有属性并继续导出」丢弃矢量笔刷，或选择「栅格化并导出 PNG」保留外观。`,
    en: (m, c) => `Cannot export Sketch: layer ${c.layer(m[1])} uses an editable vector brush that Sketch cannot keep editable. Preserve the native .fd document; you can also choose “Discard proprietary attributes and continue exporting” to omit the brush, or “Rasterize and export PNG” to keep its appearance.`,
  },
  {
    match: /Sketch export cannot preserve Luminance masks/,
    zh: () => '无法导出 Sketch：亮度蒙版（Luminance mask）无法在 Sketch 中保留可编辑性。请保存原生 .fd/.fig，或选择「丢弃专有属性并继续导出」按透明度蒙版导出，或导出 PNG/SVG/PDF 作为视觉输出。',
    en: () => 'Cannot export Sketch: luminance masks cannot stay editable in Sketch. Save native FD/FIG, choose “Discard proprietary attributes and continue exporting” to export them as alpha masks, or export PNG/SVG/PDF for visual output.',
  },
  {
    match: /Sketch cannot preserve non-destructive repeated transforms on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的非破坏性重复变换无法保留为可编辑设置。请保存原生 .fd/JSON；也可以选择「丢弃专有属性并继续导出」只保留当前外观，或导出 PNG/SVG/PDF。`,
    en: (m, c) => `Cannot export Sketch: non-destructive repeated transforms on layer ${c.layer(m[1])} cannot stay editable. Save native FD/JSON; you can also choose “Discard proprietary attributes and continue exporting” to keep only the current appearance, or export PNG/SVG/PDF.`,
  },
  {
    match: /Sketch export cannot preserve editable connector on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的可编辑连接线及端点绑定无法保留。请保存原生 .fd/.fig 文件以保留连接线；也可以选择「丢弃专有属性并继续导出」移除连接线。`,
    en: (m, c) => `Cannot export Sketch: the editable connector and endpoint bindings on layer ${c.layer(m[1])} cannot be kept. Save native FD/FIG to retain connectors; you can also choose “Discard proprietary attributes and continue exporting” to omit them.`,
  },
  {
    match: /Sketch export cannot preserve the clipping component set on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的组件集带有裁剪，Sketch 分区无法裁剪内容。请保存原生 .fd/.fig 文件以保留该容器；也可以选择「丢弃专有属性并继续导出」去掉组件集裁剪并继续导出可编辑 .sketch。`,
    en: (m, c) => `Cannot export Sketch: component set on layer ${c.layer(m[1])} clips its contents, which Sketch sections cannot do. Save native FD/FIG to retain the container; you can also choose “Discard proprietary attributes and continue exporting” to drop component-set clipping and export an editable .sketch.`,
  },
  {
    match: /Sketch export cannot preserve component set on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的组件集只能放在页面或分区下，Sketch 无法保留该层级。请保存原生 .fd/.fig 文件；也可以选择「丢弃专有属性并继续导出」展开为普通图层。`,
    en: (m, c) => `Cannot export Sketch: component set on layer ${c.layer(m[1])} must sit directly under a page or section in Sketch. Save native FD/FIG to retain the component set; you can also choose “Discard proprietary attributes and continue exporting” to flatten it into ordinary layers.`,
  },
  {
    match: /Sketch export cannot preserve assigned component slots on instance `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：实例 ${c.layer(m[1])} 的插槽内容无法保存为可编辑符号结构。请保存原生 .fd 文件以保留这些图层；也可以选择兼容烘焙/展开导出，把这些实例展开为等效可视图层组并查看保真报告。`,
    en: (m, c) => `Cannot export Sketch: the assigned slot contents on instance ${c.layer(m[1])} cannot be stored as editable symbol structure. Save the native .fd document to keep these layers; you can also use the baked compatibility export to expand those instances into equivalent visual groups with a fidelity report.`,
  },
  {
    match: /Sketch only supports sRGB or Display P3 document profiles/,
    zh: () => '无法导出 Sketch：Sketch 仅支持 sRGB 或 Display P3 文档色彩配置。请保留原生文件，或先显式转换到 SDR 配置后再导出；也可以选择「丢弃专有属性并继续导出」转换为 sRGB 副本。',
    en: () => 'Cannot export Sketch: Sketch only supports sRGB or Display P3 document profiles. Preserve the native file or explicitly convert to an SDR profile before exporting; you can also choose “Discard proprietary attributes and continue exporting” to convert to an sRGB copy.',
  },
  {
    match: /Sketch export cannot preserve gradient spreadMethod/,
    zh: () => '无法导出 Sketch：渐变展开方式（spreadMethod）无法在 Sketch 中保留。请保留 .fd 原生文件；也可以选择「丢弃专有属性并继续导出」重置为默认填充方式。',
    en: () => 'Cannot export Sketch: gradient spreadMethod cannot be kept in Sketch. Keep the native .fd file; you can also choose “Discard proprietary attributes and continue exporting” to reset it to the default pad mode.',
  },
  {
    match: /Sketch export cannot preserve a dynamic pattern fill/,
    zh: () => '无法导出 Sketch：动态图案填充无法在 Sketch 中保留为实时引用。请导出 FIG，或先把图案展开/扁平化；也可以选择「丢弃专有属性并继续导出」转换为纯色填充。',
    en: () => 'Cannot export Sketch: a dynamic pattern fill cannot stay live in Sketch. Export FIG or flatten the pattern first; you can also choose “Discard proprietary attributes and continue exporting” to convert it to a solid fill.',
  },
  {
    match: /Sketch export cannot preserve a WGSL shader fill/,
    zh: () => '无法导出 Sketch：WGSL 着色器填充无法在 Sketch 中保留。请保存原生 .fd 文件或先栅格化；也可以选择「丢弃专有属性并继续导出」转换为纯色填充。',
    en: () => 'Cannot export Sketch: WGSL shader fills cannot be preserved in Sketch. Save the native .fd file or rasterize first; you can also choose “Discard proprietary attributes and continue exporting” to convert them to solid fills.',
  },
  {
    match: /Sketch export cannot preserve a WGSL shader effect/,
    zh: () => '无法导出 Sketch：WGSL 着色器效果无法在 Sketch 中保留。请保存原生 .fd 文件或先栅格化；也可以选择「丢弃专有属性并继续导出」移除着色器效果。',
    en: () => 'Cannot export Sketch: WGSL shader effects cannot be preserved in Sketch. Save the native .fd file or rasterize first; you can also choose “Discard proprietary attributes and continue exporting” to omit shader effects.',
  },
  {
    match: /Sketch export cannot preserve a Code Layer on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[1])} 的代码图层无法在 Sketch 中保留。请保存原生 .fd 文件以保留代码图层；也可以选择「丢弃专有属性并继续导出」移除代码图层元数据。`,
    en: (m, c) => `Cannot export Sketch: the Code Layer on layer ${c.layer(m[1])} cannot be preserved in Sketch. Save the native .fd file to retain the code layer; you can also choose “Discard proprietary attributes and continue exporting” to omit Code Layer metadata.`,
  },
  {
    match: /Sketch cannot preserve pattern spacing\/offset\/stagger/,
    zh: () => '无法导出 Sketch：图片平铺的间距、偏移或错位排布无法保留。请保留 .fd 原生文件；也可以选择「丢弃专有属性并继续导出」重置为默认网格。',
    en: () => 'Cannot export Sketch: pattern tile spacing, offset or stagger cannot be preserved. Keep the native .fd file; you can also choose “Discard proprietary attributes and continue exporting” to reset to a default grid.',
  },
  {
    match: /Sketch export cannot preserve (\S+) stroke paints/,
    zh: m => `无法导出 Sketch：描边使用的 ${cleanLabel(m[1], 24)} 填充无法在 Sketch 中保留。请保留原生文件格式；也可以选择「丢弃专有属性并继续导出」转换为纯色描边。`,
    en: m => `Cannot export Sketch: ${cleanLabel(m[1], 24)} stroke paints cannot be preserved in Sketch. Use the native format instead; you can also choose “Discard proprietary attributes and continue exporting” to convert them to solid strokes.`,
  },
  {
    match: /Sketch cannot preserve HDR color/,
    zh: () => '无法导出 Sketch：文档包含 Sketch 无法保留的 HDR 颜色。请保留 .fd 原生文件，或先显式色调映射到 SDR 副本；也可以选择「丢弃专有属性并继续导出」裁剪到 SDR 色域。',
    en: () => 'Cannot export Sketch: the document contains HDR colors Sketch cannot preserve. Keep the native .fd file or explicitly tone-map an SDR copy; you can also choose “Discard proprietary attributes and continue exporting” to clip into the SDR gamut.',
  },
  {
    match: /Sketch color .* (?:is outside the target .* gamut|:|requires)|Invalid Sketch color/,
    zh: () => '无法导出 Sketch：部分颜色超出目标色彩空间或格式无效，无法无损写入 Sketch。请保留 .fd 原生文件，或先转换颜色；也可以选择「丢弃专有属性并继续导出」裁剪到目标色域。',
    en: () => 'Cannot export Sketch: some colors fall outside the target color space or are invalid and cannot be written losslessly. Keep the native .fd file or convert the colors first; you can also choose “Discard proprietary attributes and continue exporting” to clip into the target gamut.',
  },
  {
    match: /Sketch (?:cannot preserve this edited geometry|layer edit cannot preserve)|Source field .* is not supported by the Sketch save codec/,
    zh: () => '无法导出 Sketch：这项已编辑的几何或图层属性无法由 Sketch 保存。请保留源草稿或保存原生 .fd 文档。',
    en: () => 'Cannot export Sketch: this edited geometry or layer property cannot be saved by the Sketch codec. Keep the source draft or save a native .fd document.',
  },
  {
    match: /Sketch requires an explicit SDR profile conversion/,
    zh: () => '无法导出 Sketch：当前色彩配置需要先显式转换为 SDR 才能导出。请保留原生文件，或先转换色彩配置；也可以选择「丢弃专有属性并继续导出」转换为 sRGB 副本。',
    en: () => 'Cannot export Sketch: the current color profile needs an explicit SDR conversion before export. Preserve the native file or convert the profile first; you can also choose “Discard proprietary attributes and continue exporting” to convert to an sRGB copy.',
  },
  {
    match: /Sketch foreign layer style `([^`]+)` edit cannot preserve/,
    zh: () => '无法导出 Sketch：已编辑的外部共享图层样式包含 Sketch 无法保留的损耗设置。请保留原始 .sketch 文件。',
    en: () => 'Cannot export Sketch: the edited foreign shared layer style contains lossy settings Sketch cannot preserve. Keep the original .sketch file.',
  },
  {
    match: /Sketch (?:font|font resources|export exceeds|embedded font)|Font embedding flags prohibit|Invalid embedded Sketch font|Invalid font resource|Malformed font collection|Sketch curve points|Sketch curve coordinate/,
    zh: () => '无法导出 Sketch：文档字体或几何数据无法无损写入 Sketch。请保留 .fd 原生文件，并检查嵌入字体的授权与资源限制。',
    en: () => 'Cannot export Sketch: document fonts or geometry cannot be written losslessly to Sketch. Keep the native .fd file and check embedded-font permissions and resource limits.',
  },
  {
    match: /Preserve Appearance (?:requires|exceeds|cannot bake)/,
    zh: () => '无法导出 Sketch 保留外观副本：图片调整烘焙超出支持范围或像素预算。请保留 .fd 原生文件。',
    en: () => 'Cannot export Sketch preserve-appearance copy: rasterizing image adjustments is outside the supported range or pixel budget. Keep the native .fd file.',
  },
  {
    match: /Refresh the local Sketch library/,
    zh: () => '无法导出 Sketch：外部组件库变体集不完整。请先刷新本地 Sketch 库，再重新导出。',
    en: () => 'Cannot export Sketch: the external component library variant set is incomplete. Refresh the local Sketch library and export again.',
  },
  {
    match: /The image is outside the current source working set|New Sketch image references require a source asset transaction/,
    zh: () => '无法导出 Sketch：部分图片不在当前源文件工作集内。请保留原始 .sketch 文件或重新置入图片后再导出。',
    en: () => 'Cannot export Sketch: some images are outside the current source working set. Keep the original .sketch file or re-place the image before exporting.',
  },
  {
    match: /Independent FIG paths require a complete Sketch layer export|Sketch (?:export )?cannot preserve this border paint|Sketch curve (?:points|coordinate)/,
    zh: () => '无法导出 Sketch：该图层的矢量几何或曲线数据无法无损写入 Sketch。请保留 .fd 原生文件。',
    en: () => 'Cannot export Sketch: this layer’s vector geometry or curve data cannot be written losslessly to Sketch. Keep the native .fd document.',
  },
  {
    match: /Sketch export layer nesting exceeds the maximum depth of (\d+) on layer `([^`]+)`/,
    zh: (m, c) => `无法导出 Sketch：图层 ${c.layer(m[2])} 所在层级嵌套超过 ${m[1]} 层上限。请保留 .fd 原生文件，或减少嵌套层级后再导出。`,
    en: (m, c) => `Cannot export Sketch: layer ${c.layer(m[2])} exceeds the maximum nesting depth of ${m[1]}. Keep the native .fd file, or flatten the layer nesting before exporting.`,
  },
  {
    match: /Sketch 烘焙导出 处理超过 (\d+) 秒预算|Sketch (?:烘焙|保留外观)?导出 处理超过 (\d+) 秒预算/,
    zh: m => `无法导出 Sketch：生成时间超过 ${m[1] ?? m[2]} 秒预算，已停止。请拆分文档或页面后重试。`,
    en: m => `Cannot export Sketch: generation exceeded the ${m[1] ?? m[2]}-second budget and was stopped. Split the document or page and try again.`,
  },
  {
    match: /Sketch (?:烘焙|保留外观)?导出 (?:工作进程失败|响应无法读取)/,
    zh: () => '无法导出 Sketch：导出进程失败或响应无法读取。请重试；如果仍然失败，请保留 .fd 原生文件并拆分文档后再试。',
    en: () => 'Cannot export Sketch: the export worker failed or its response could not be read. Try again; if it still fails, keep the native .fd file and split the document before retrying.',
  },
  {
    match: /Sketch (?:烘焙|保留外观)?导出(?:结果无效或超过 \d+ MB|损失提示无效|诊断无效)/,
    zh: () => '无法导出 Sketch：导出结果或诊断信息无效，未写出任何文件。请重试；如果仍然失败，请保留 .fd 原生文件。',
    en: () => 'Cannot export Sketch: the export result or diagnostics were invalid, so no file was written. Try again; if it still fails, keep the native .fd file.',
  },
]

/** Refusals the explicit vector-baking Sketch export resolves by converting the
 * named geometry into editable vectors. Every other refusal has no continue path. */
const BAKEABLE: readonly RegExp[] = [
  /Sketch rounded oval export requires an explicit vector conversion/,
  /Sketch parametric arc export requires an explicit vector conversion/,
  /Sketch cannot preserve independent fill and stroke paths on layer `[^`]+`/,
  /Sketch cannot preserve a compound independent .+? path on layer `[^`]+`/,
  /Sketch cannot preserve independently aligned strokes on layer `[^`]+`/,
  /Sketch export cannot represent scaled or sheared affine placement on layer `[^`]+`/,
]

/** True when the caller may offer “bake to vectors and continue exporting” for
 * this refusal. The default export keeps refusing; the baked copy is explicit. */
export function sketchExportBakeableRefusal(error: unknown): boolean {
  const text = errorText(error)
  if (/image transform\/adjust/i.test(text)) return false
  return BAKEABLE.some(entry => entry.test(text))
}

export type SketchExportRefusalCode =
  | 'spatial-3d-effects' | 'text-on-path' | 'vector-brush' | 'luminance-mask'
  | 'repeated-transforms' | 'connector' | 'clipping-component-set' | 'component-set-placement'
  | 'assigned-component-slots' | 'rounded-oval' | 'parametric-arc' | 'independent-fill-stroke'
  | 'compound-independent-path' | 'independently-aligned-strokes' | 'scaled-sheared-placement'
  | 'image-transform-adjust' | 'font-conflict' | 'unsupported-color-profile'
  | 'gradient-spread-method' | 'dynamic-pattern' | 'shader-fill' | 'shader-effect' | 'code-layer' | 'pattern-tile-spacing'
  | 'unsupported-stroke-paint' | 'hdr-color' | 'color-out-of-gamut' | 'invalid-color'
  | 'edited-geometry' | 'sdr-profile-conversion' | 'foreign-style-loss'
  | 'prototype-variables-no-system' | 'prototype-variables-limit'
  | 'prototype-variable-missing' | 'prototype-variable-swatch-alias'
  | 'prototype-variable-mode-missing' | 'prototype-variable-collection-missing'
  | 'font-resource-limit' | 'font-resource-malformed' | 'edited-image-appearance'
  | 'preserve-appearance-limit' | 'readable-edit' | 'layer-nesting-limit' | 'unknown'

/** Stable structured refusal code emitted by the kernel (`[sketch-refusal:<code>]`). */
export function sketchExportRefusalCode(error: unknown): SketchExportRefusalCode | undefined {
  const match = REFUSAL_TAG.exec(errorText(error))
  return match ? match[1] as SketchExportRefusalCode : undefined
}

/** Internal layer ids named by a refusal, in document order of appearance. */
export function sketchExportRefusalLayerIds(error: unknown): string[] {
  const ids: string[] = []
  for (const match of errorText(error).matchAll(LAYER_ID_PATTERN)) {
    if (!ids.includes(match[1])) ids.push(match[1])
  }
  return ids
}

/** Localized, UUID-free blocked layer labels for the refusal dialog. */
export function sketchExportBlockedLayers(
  error: unknown,
  document: DesignDocument | undefined,
  locale: InterfaceLocale,
): string[] {
  const labels: string[] = []
  const add = (raw: string | undefined, fallbackId = '') => {
    const clean = cleanLabel(raw || (UUID_SHAPED.test(fallbackId) ? '' : fallbackId), 80)
    const label = clean && !UUID_SHAPED.test(clean)
      ? clean
      : bilingual(locale, '相关图层', 'Affected layer')
    if (!labels.includes(label)) labels.push(label)
  }
  for (const id of sketchExportRefusalLayerIds(error)) add(document?.nodes[id]?.name, id)
  if (document && labels.length === 0) {
    const text = errorText(error)
    const code = sketchExportRefusalCode(error)
    const matches = (node: DesignDocument['nodes'][string]) =>
      (code === 'spatial-3d-effects' || /editable 3D effects/i.test(text)) ? !!node.spatial
        : (code === 'text-on-path' || /text on a path/i.test(text)) ? !!node.textPath
          : (code === 'luminance-mask' || /Luminance masks/i.test(text)) ? !!node.mask && node.maskType === 'luminance'
            : (code === 'shader-fill' || /WGSL shader fill/i.test(text)) ? node.fills.some(paint => paint.kind === 'shader')
              : (code === 'shader-effect' || /WGSL shader effect/i.test(text)) ? node.effects.some(effect => effect.kind === 'shader')
                : (code === 'code-layer' || /Code Layer on layer/i.test(text)) ? !!node.codeLayer
                  : false
    for (const node of Object.values(document.nodes)) {
      if (matches(node)) {
        add(node.name, node.id)
        if (labels.length >= 8) break
      }
    }
  }
  return labels
}

export type SketchExportFallbackKind = 'bake' | 'discard' | 'rasterize-png' | 'dedupe-fonts'

const DISCARDABLE_CODES: readonly SketchExportRefusalCode[] = [
  'spatial-3d-effects', 'text-on-path', 'vector-brush', 'luminance-mask',
  'repeated-transforms', 'connector', 'clipping-component-set', 'component-set-placement',
  'assigned-component-slots', 'unsupported-color-profile', 'gradient-spread-method',
  'dynamic-pattern', 'shader-fill', 'shader-effect', 'code-layer', 'pattern-tile-spacing', 'unsupported-stroke-paint',
  'hdr-color', 'color-out-of-gamut', 'sdr-profile-conversion',
]

const DISCARDABLE_TEXT: readonly RegExp[] = [
  /Sketch export cannot preserve editable 3D effects/,
  /Sketch export cannot preserve text on a path/,
  /Sketch cannot preserve editable vector brush|Sketch export cannot preserve editable vector brush/,
  /Sketch export cannot preserve Luminance masks/,
  /Sketch cannot preserve non-destructive repeated transforms/,
  /Sketch export cannot preserve editable connector/,
  /Sketch export cannot preserve the clipping component set/,
  /Sketch export cannot preserve component set on layer/,
  /Sketch export cannot preserve assigned component slots/,
  /Sketch only supports sRGB or Display P3/,
  /Sketch export cannot preserve gradient spreadMethod/,
  /Sketch export cannot preserve a dynamic pattern fill/,
  /Sketch export cannot preserve a WGSL shader fill/,
  /Sketch export cannot preserve a WGSL shader effect/,
  /Sketch export cannot preserve a Code Layer on layer/,
  /Sketch cannot preserve pattern spacing\/offset\/stagger/,
  /Sketch export cannot preserve (\S+) stroke paints/,
  /Sketch (?:cannot preserve HDR color|color .* (?:is outside the target .* gamut|:|requires))/,
  /Sketch requires an explicit SDR profile conversion/,
]

/** True when the explicit "discard proprietary attributes and continue"
 * compatibility copy can resolve this Sketch refusal. */
export function sketchExportDiscardableRefusal(error: unknown): boolean {
  const code = sketchExportRefusalCode(error)
  if (code && DISCARDABLE_CODES.includes(code)) return true
  const text = errorText(error)
  return DISCARDABLE_TEXT.some(entry => entry.test(text))
}

/** Fallback the refusal dialog can offer: explicit font deduplication for
 * conflicting PostScript names (#5142), explicit vector baking for geometry,
 * explicit proprietary-attribute discard for `.sketch` compatibility copies,
 * or rasterized PNG export for remaining unsupported features. */
export function sketchExportFallbackKind(error: unknown): SketchExportFallbackKind | undefined {
  if (sketchFontConflict(error)) return 'dedupe-fonts'
  const text = errorText(error)
  // Worker/timeout/validation failures are not refusal classes; they keep the
  // persistent toast path instead of opening an export-decision dialog.
  if (/Sketch.*导出.*(?:处理超过|工作进程失败|响应无法读取|结果无效|损失提示无效|诊断无效)/.test(text)) return undefined
  if (sketchExportBakeableRefusal(error)) return 'bake'
  const imageAppearance = /image transform\/adjust|edited-image-appearance|preserve-appearance-limit/i.test(text)
  if (imageAppearance) return undefined
  if (sketchExportDiscardableRefusal(error)) return 'discard'
  if (isKnownSketchRefusal(error)) return 'rasterize-png'
  return undefined
}

function isKnownSketchRefusal(error: unknown): boolean {
  const text = errorText(error)
  if (sketchFontConflict(error)) return true
  if (REFUSAL_TAG.test(text)) return true
  return ENTRIES.some(entry => entry.match.test(text))
}

/** Per-layer lossy notices the Sketch encoder recorded, in the same
 * `Sketch: <note>` form re-import warnings use. */
const NOTICES: readonly { match: RegExp; zh: (m: RegExpExecArray) => string; en: (m: RegExpExecArray) => string }[] = [
  {
    match: /^(?:Sketch:\s*)?fill-diamond->radial$/,
    zh: () => '菱形渐变已近似为径向渐变：Sketch 只支持线性、径向和角度渐变。',
    en: () => 'A diamond gradient was approximated as a radial gradient: Sketch supports only linear, radial and angular gradients.',
  },
  {
    match: /^(?:Sketch:\s*)?fill-mesh-rasterized:(\d+)x(\d+)$/,
    zh: m => `网格渐变已栅格化为 ${m[1]}×${m[2]} PNG 位图填充；Sketch 无法保存可编辑网格渐变，请保留 .fd 文件。`,
    en: m => `Mesh gradients were rasterized to ${m[1]}×${m[2]} PNG bitmap fills; Sketch cannot store editable mesh gradients, so keep the .fd file.`,
  },
  {
    match: /^(?:Sketch:\s*)?video-fill-exported-as-static-poster$/,
    zh: () => '视频填充已按静态封面图导出，视频播放与时间轴不会保留。',
    en: () => 'Video fills were exported as their static poster image; playback and timing are not preserved.',
  },
  {
    match: /^(?:Sketch:\s*)?effect-noise-omitted$/,
    zh: () => '过程噪声效果已从 Sketch 副本中省略；请保留 .fd 文件以继续编辑噪声。',
    en: () => 'Procedural noise effects were omitted from the Sketch copy; keep the .fd file to keep them editable.',
  },
  {
    match: /^(?:Sketch:\s*)?effect-texture-omitted$/,
    zh: () => '纹理效果已从 Sketch 副本中省略；请保留 .fd 文件以继续编辑纹理。',
    en: () => 'Texture effects were omitted from the Sketch copy; keep the .fd file to keep them editable.',
  },
  {
    match: /^(?:Sketch:\s*)?effect-gradient-blur-omitted$/,
    zh: () => '渐变模糊效果已从 Sketch 副本中省略；请保留 .fd 文件以继续编辑。',
    en: () => 'Gradient blur effects were omitted from the Sketch copy; keep the .fd file to keep them editable.',
  },
  {
    match: /^(?:Sketch:\s*)?stroke-variable-width-flattened$/,
    zh: () => '描边的变宽轮廓已按统一宽度导出，变宽曲线不会保留。',
    en: () => 'Variable-width stroke profiles were flattened to a uniform width and will not round-trip.',
  },
  {
    match: /^(?:Sketch:\s*)?document-animation-timeline-omitted$/,
    zh: () => '文档动画时间轴与关键帧未写入 Sketch 副本；请保留 .fd 文件以继续编辑动画。',
    en: () => 'The document animation timeline and keyframes were not written to the Sketch copy; keep the .fd file to keep animations editable.',
  },
  {
    match: /^(?:Sketch:\s*)?document-reviews-and-comments-omitted$/,
    zh: () => '评论、评审记录与标注未写入 Sketch 副本；请保留 .fd 文件以保留评审记录。',
    en: () => 'Comments, review records and annotations were not written to the Sketch copy; keep the .fd file to retain reviews.',
  },
  {
    match: /^(?:Sketch:\s*)?dev-status-omitted$/,
    zh: () => 'Dev Status（待开发 / 已完成）未写入 Sketch 副本；请保留 .fd 文件以保留交付状态。',
    en: () => 'Dev Status (ready for dev / completed) was not written to the Sketch copy; keep the .fd file to retain handoff status.',
  },
  {
    match: /^(?:Sketch:\s*)?document-non-swatch-variables-omitted$/,
    zh: () => '非色板变量无法作为 Sketch 原生色板保存，仅保留在本应用的源元数据中。',
    en: () => 'Non-swatch variables have no native Sketch swatch home and are kept only as source metadata for this app.',
  },
  {
    match: /^(?:Sketch:\s*)?document-variable-modes-projected$/,
    zh: () => '多模式变量绑定仅按当前模式投影到 Sketch 色板，其他模式不会在 Sketch 中保留。',
    en: () => 'Multi-mode variable bindings were projected to the active mode in Sketch swatches; other modes are not preserved in Sketch.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-spatial-3d$/,
    zh: () => '可编辑 3D 变换与透视效果已从 Sketch 兼容副本中丢弃；请保留 .fd 文件以继续编辑。',
    en: () => 'Editable 3D transforms and perspective effects were discarded from the Sketch compatibility copy; keep the .fd file to keep them editable.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-text-path$/,
    zh: () => '路径文字已降级为普通文字位置；请保留 .fd 文件以继续编辑路径文字。',
    en: () => 'Text on a path was downgraded to a plain text position; keep the .fd file to keep editing path text.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-vector-brush$/,
    zh: () => '可编辑矢量笔刷已从 Sketch 兼容副本中丢弃；请保留 .fd 文件以继续编辑笔刷。',
    en: () => 'Editable vector brushes were discarded from the Sketch compatibility copy; keep the .fd file to keep editing brushes.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-luminance-mask$/,
    zh: () => '亮度蒙版已按透明度蒙版导出；外观可能不同，请保留 .fd 文件以继续编辑亮度蒙版。',
    en: () => 'Luminance masks were exported as alpha masks; appearance may differ, so keep the .fd file to keep editing luminance masks.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-repeated-transforms$/,
    zh: () => '非破坏性重复变换已从 Sketch 兼容副本中丢弃，图层仅保留当前外观。',
    en: () => 'Non-destructive repeated transforms were discarded from the Sketch compatibility copy; only the current appearance remains.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-connector$/,
    zh: () => '可编辑连接线已从 Sketch 兼容副本中移除；请保留 .fd 或 .fig 文件以保留连接线。',
    en: () => 'Editable connectors were removed from the Sketch compatibility copy; keep the .fd or .fig file to retain them.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-component-set-clip$/,
    zh: () => '组件集的裁剪已移除；Sketch 分区不能裁剪内容，变体集将作为可编辑分区导出。',
    en: () => 'Component-set clipping was removed because Sketch sections cannot clip; the variant set is exported as an editable section.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-component-set-placement$/,
    zh: () => '嵌套的组件集容器已展开，变体图层将作为普通可编辑图层导出。',
    en: () => 'Nested component-set containers were flattened; variant layers are exported as ordinary editable layers.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-component-slots$/,
    zh: () => '实例插槽中已填充的内容已从 Sketch 兼容副本中移除；请保留 .fd 文件以保留插槽内容。',
    en: () => 'Populated instance slot contents were removed from the Sketch compatibility copy; keep the .fd file to retain them.',
  },
  {
    match: /^(?:Sketch:\s*)?component-slot-instances-expanded$/,
    zh: () => '含已填充插槽的实例已展开为等效可视图层组；插槽作为可编辑符号实例的关联信息不再保留，请保留 .fd 或 .fig 文件以继续编辑插槽。',
    en: () => 'Instances with populated slots were expanded into equivalent visual layer groups; their live symbol-slot relationship is not kept, so retain the .fd or .fig file to keep editing slots.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-gradient-spread$/,
    zh: () => '渐变的重复/反射展开方式已重置为默认填充方式；请保留 .fd 文件以保留展开方式。',
    en: () => 'Gradient repeat/reflect spread modes were reset to the default pad mode; keep the .fd file to retain spread modes.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-dynamic-pattern$/,
    zh: () => '动态图案填充已转换为纯色填充；请保留 .fd 或 .fig 文件以保留实时图案。',
    en: () => 'Dynamic pattern fills were converted to solid fills; keep the .fd or .fig file to retain live patterns.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-shader-fill$/,
    zh: () => 'WGSL 着色器填充已转换为纯色填充；请保留 .fd 文件以保留着色器。',
    en: () => 'WGSL shader fills were converted to solid fills; keep the .fd file to retain shaders.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-shader-effect$/,
    zh: () => 'WGSL 着色器效果已从 Sketch 兼容副本中移除；请保留 .fd 文件以保留着色器效果。',
    en: () => 'WGSL shader effects were omitted from the Sketch compatibility copy; keep the .fd file to retain shader effects.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-code-layer$/,
    zh: () => '代码图层已从 Sketch 兼容副本中移除；请保留 .fd 文件以保留代码图层。',
    en: () => 'Code Layers were omitted from the Sketch compatibility copy; keep the .fd file to retain Code Layers.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-pattern-tile-settings$/,
    zh: () => '图片平铺的自定义间距、偏移或错位已重置为默认网格；请保留 .fd 文件以保留平铺设置。',
    en: () => 'Custom image tile spacing, offset or stagger was reset to a default grid; keep the .fd file to retain tile settings.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-unsupported-stroke-paint$/,
    zh: () => 'Sketch 不支持的描边填充已转换为纯色描边；请保留 .fd 文件以保留原描边。',
    en: () => 'Stroke paints unsupported by Sketch were converted to solid strokes; keep the .fd file to retain the original strokes.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-color-clipped$/,
    zh: () => '超出 sRGB / Display P3 色域或 HDR 的颜色已裁剪到目标 SDR 色域；请保留 .fd 文件以保留原始颜色。',
    en: () => 'HDR or out-of-gamut colors were clipped into the target SDR gamut; keep the .fd file to retain the original colors.',
  },
  {
    match: /^(?:Sketch:\s*)?discarded-color-profile$/,
    zh: () => '不兼容的文档色彩配置已转换为 sRGB；颜色可能与原稿不同，请保留 .fd 文件。',
    en: () => 'An unsupported document color profile was converted to sRGB; colors may differ from the source, so keep the .fd file.',
  },
  {
    match: /^(?:Sketch:\s*)?duplicate-embedded-font-dropped:(.+)$/,
    zh: m => `文档中重复的内嵌字体「${cleanLabel(m[1], 80)}」已在 Sketch 副本中自动合并去重；可编辑源文档保持不变。`,
    en: m => `Duplicate embedded font “${cleanLabel(m[1], 80)}” was deduplicated in the Sketch copy; the editable source document is unchanged.`,
  },
]

/** Keep unknown encoder tokens out of user-visible notifications. */
export function sketchExportNoticeText(notice: string, locale: InterfaceLocale): string {
  for (const entry of NOTICES) {
    const match = entry.match.exec(notice.trim())
    if (match) return entry[REFUSAL_LOCALE[locale]](match)
  }
  return translateSketchKernelDiagnostic(notice, locale) ??
    bilingual(locale, 'Sketch 副本中有些内容已近似处理。', 'Some features were approximated in the Sketch copy.')
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error ?? '')
}

/** The conflicting PostScript name, or undefined when the failure is not a lossless font conflict. */
export function sketchFontConflict(error: unknown): string | undefined {
  const match = FONT_CONFLICT.exec(errorText(error))
  const name = match?.slice(1).find(Boolean)?.replace(/[.,;:'"`”」。；]+$/u, '').trim()
  return name || undefined
}

/** Localized zh-CN/en explanation for a Sketch compatibility export failure.
 * Returns undefined for other error kinds so callers keep their existing handling. */
export function sketchExportFailureText(
  error: unknown,
  locale: InterfaceLocale,
  resolveLayer?: (id: string) => string | undefined,
): string | undefined {
  const message = errorText(error)
  if (message.includes('Sketch baked copy has conflicting vector representations')) {
    return bilingual(locale, '烘焙后的矢量数据存在冲突，未写出文件。请保留 FD 原稿或单独导出受影响图层。',
      'The baked vectors conflict on reopen. No file was written. Keep the FD original or export affected layers separately.')
  }
  if (message.includes('Sketch baked copy failed readback validation')) {
    return bilingual(locale, '烘焙副本未通过重新导入检查，未写出文件。请保留 FD 原稿。',
      'The baked copy failed reimport validation. No file was written. Keep the FD original.')
  }
  const name = sketchFontConflict(error)
  if (name) {
    return bilingual(
      locale,
      `无法导出 Sketch：文档内嵌的两个字体共用 PostScript 名称「${name}」，无法无损区分。请先统一或移除重复的内嵌字体后再导出。`,
      `Cannot export Sketch: two embedded fonts share the PostScript name “${name}” and cannot be distinguished losslessly. Unify or remove the duplicate embedded font, then export again.`,
    )
  }
  const context: RefusalContext = {
    layer: id => {
      const resolved = resolveLayer?.(id)
      if (resolved) return cleanLabel(resolved)
      const fallback = bilingual(locale, '相关图层', 'the affected layer')
      if (UUID_SHAPED.test(id)) return fallback
      return safeLayer(id, { layer: () => fallback })
    },
  }
  const text = errorText(error)
  for (const entry of ENTRIES) {
    const match = entry.match.exec(text)
    if (match) return entry[REFUSAL_LOCALE[locale]](match, context)
  }
  return undefined
}

/** Once a compatibility operation has run, show its actual blocker. The
 * original advice to click the same action again no longer applies. */
export function sketchCompatibilityFailure(error: unknown, locale: InterfaceLocale, doc: DesignDocument): string {
  const localized = sketchExportFailureText(error, locale, id => doc.nodes[id]?.name)
  const reason = localized?.replace(/；也可以选择「[^」]+」[^。]*。$/, '。')
    .replace(/; you can also choose “[^”]+”[^.]*\.?(?:sketch\.)?$/i, '.')
    ?? sketchExportFailureNotice(error, locale)
  return bilingual(locale, '兼容副本导出失败，源文档未修改。', 'The compatibility copy failed. Your document is unchanged. ') + reason
}

/** A Sketch compatibility export failure must always explain itself, including
 * worker/validation failures that do not match a kernel refusal token. Unknown
 * kernel/Rust refusals collapse to a generic localized explanation so raw
 * English implementation text and internal UUIDs never reach the UI. */
export function sketchExportFailureNotice(error: unknown, locale: InterfaceLocale): string {
  const localized = sketchExportFailureText(error, locale)
  if (localized) return localized
  const raw = errorText(error).trim()
  const detail = raw
    .replace(/^(?:Error:\s*)?(?:unsupported lossless conversion:\s*|unsupported:\s*)?/i, '')
    .replace(/\s*\[sketch-refusal:[^\]]+\]/gi, '')
    .replace(UUID_ANYWHERE, bilingual(locale, '相关图层', 'affected layer'))
    .trim()
  const rustText = /shared Sketch codec/i.test(detail) ? false :
    /unsupported lossless conversion|sketch-refusal|Conflicting embedded fonts|Sketch (?:烘焙|保留外观)?导出|(?:^|[^a-z])Sketch(?:[^a-z]|$)/i.test(detail)
  const kernelLike = /unsupported lossless conversion|sketch-refusal/i.test(raw) || rustText ||
    UUID_SHAPED.test(detail.match(/`([^`]+)`/)?.[1] ?? '')
  if (kernelLike) {
    return bilingual(
      locale,
      '无法导出 Sketch：文档包含 Sketch 无法保留的内容。请保留 .fd 原生文件。',
      'Cannot export Sketch: this document contains content Sketch cannot preserve. Keep the native .fd file.',
    )
  }
  return bilingual(
    locale,
    detail ? `无法导出 Sketch：${detail}` : '无法导出 Sketch。',
    detail ? `Cannot export Sketch: ${detail}` : 'Cannot export Sketch.',
  )
}
