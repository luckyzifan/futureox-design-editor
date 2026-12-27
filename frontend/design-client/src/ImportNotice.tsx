import type { InterfaceLocale } from './interface-preference'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { translateSketchKernelDiagnostic } from './sketch-import-warning-catalog'
import { actionableImportWarnings, isActionableImportWarning, isStaleOverrideWarning } from './import-warning-policy'

const STALE_OVERRIDE_DETAIL = /^Sketch stale override ignored \(retained for export\): instance "(.*)" \(([^()]+)\) -> `([^`]+)` \(target layer `([^`]+)` not in symbol tree\)\.$/s
const MISSING_SWAP = /^Sketch nested replacement ([A-Fa-f0-9-]{36}) is missing\. The original symbol is used and the override retained for export\.$/
const STALE_OVERRIDE_SUMMARY = /^Sketch stale overrides: (\d+) additional historical override records across (\d+) instances did not take effect and remain preserved on their parent instances\.$/

export { actionableImportWarnings, isActionableImportWarning, isStaleOverrideWarning }

const FIG_STATIC_EN: Readonly<Record<string, string>> = {
  'FIG 隐藏图片填充缺少图片资源，已跳过该隐藏填充': 'A hidden FIG image fill was missing its image asset and was skipped.',
  'FIG 隐藏图片填充的数据无法解码，已跳过该隐藏填充': 'A hidden FIG image fill could not be decoded and was skipped.',
  'FIG 独立非均匀边描边已保留统一线宽，四边宽度尚未分别绘制': 'FIG per-side stroke weights were imported with a uniform stroke width; per-side rendering is not active yet.',
  'FIG 全零虚线参数已按实线导入': 'FIG all-zero dash patterns were imported as solid strokes.',
  '零尺寸线条已保留为精确可编辑矢量路径，逻辑包围盒使用最小正尺寸': 'Zero-sized lines remain editable vector paths and use a minimum positive selection box.',
  '部分 FIG 布局网格超出支持范围': 'Some FIG layout guides exceed the supported options.',
  '部分 FIG 导出预设选项超出支持范围': 'Some FIG export preset options exceed the supported range.',
  'FIG 基线对齐已原样保留，当前布局仍使用起点，没有改记成其他对齐': 'FIG baseline alignment was preserved in source metadata; active layout currently aligns to start.',
  'FIG 布尔组超过 64 个操作数，已保留原操作数并使用预烘焙轮廓显示': 'A FIG boolean group exceeds 64 operands; original operands are preserved and displayed via its pre-baked outline.',
  'FIG 布尔组超过 64 个操作数且无法在宿主预算内分层重建，已按普通编组降级并保留全部原始操作数顺序': 'A FIG boolean group exceeds 64 operands and cannot be restructured within host nesting budgets; it was degraded to a regular group with all original operands preserved in order.',
  'FIG 非零复合布尔超过 64 个操作数，已按宿主预算分层保留全部操作数顺序，但导出到外部 FIG 时复合缠绕语义会降级': 'A FIG nonzero compound boolean exceeds 64 operands; it was structured within host budgets preserving operand order, but external FIG export degrades nonzero compound winding.',
  '部分 FIG 布尔轮廓无法读取，已保留可编辑的组合图层': 'Some FIG boolean outlines could not be read; editable child layers were preserved.',
  'FIG 自动布局或布尔结构中的非首位或多重蒙版尚需核对，原始顺序已保留': 'Non-leading or multiple masks inside FIG auto-layout or boolean groups need review; layer order was preserved.',
  '原型交互已保留为来源数据，尚不能直接播放': 'Prototype interactions were preserved as source metadata and cannot be played directly yet.',
  '部分原型交互已保留为来源数据，尚不能直接播放': 'Some prototype interactions were preserved as source metadata and cannot be played directly yet.',
  'FIG 矢量圆角包含尚不支持的轮廓、平滑或样式覆盖；源样式需要核对': 'FIG vector corner radii include unsupported contours, smoothing, or style overrides; please review the source styling.',
  'FIG 矢量包含独立顶点或区域样式；几何与区域引用已保留，样式覆盖需要核对': 'FIG vector geometry contains per-vertex or per-region styles; geometry and region references were preserved, please review style overrides.',
  'FIG 曲线连接线已按直线连接保留': 'FIG curved connectors were imported as straight connectors.',
  '文字片段非纯色填充尚需核对': 'Non-solid text span fills need review.',
  '文字片段 lineHeight 尚需核对': 'Text span lineHeight needs review.',
  '文字片段 letterSpacing 尚需核对': 'Text span letterSpacing needs review.',
  '文字片段 textAlignHorizontal 尚需核对': 'Text span textAlignHorizontal needs review.',
  'FIG 文字区段的字体或字体轴在字符内部发生变化。请保留原始 .fig 文件。': 'A FIG text span changes font or variation axes mid-character. Keep the original .fig file.',
  '无法应用此 FIG 文字区段的 OpenType 特性。请保留原始 .fig 文件。': 'Some OpenType features on a FIG text span could not be applied. Keep the original .fig file.',
  '无法应用此 FIG 文字区段的字体轴。请保留原始 .fig 文件。': 'Some font variation axes on a FIG text span could not be applied. Keep the original .fig file.',
  'FIG 文字区段的字体名称超出存储上限。请保留原始 .fig 文件。': 'A FIG text span font name exceeded the storage limit. Keep the original .fig file.',
  '无法应用 FIG 图层的可变字重。请保留原始 .fig 文件。': 'Variable font weight on a FIG text layer could not be applied. Keep the original .fig file.',
  'FIG 组件属性缺少可执行的常量值；原文件未修改': 'A FIG component property is missing an executable constant value; the source file was not modified.',
  'FIG 实例缺少嵌入的主组件，已按普通画板保留': 'A FIG instance had no embedded main component and was preserved as a regular frame.',
  'FIG 实例覆盖 layoutGrids 含暂不支持的选项': 'FIG instance override layoutGrids contains unsupported options.',
  'FIG 实例覆盖 exportSettings 含暂不支持的选项': 'FIG instance override exportSettings contains unsupported options.',
  'FIG 实例覆盖目标已不存在，已跳过其填充覆盖': 'A FIG instance fill override target no longer exists and was skipped.',
  'FIG 实例覆盖图片资源缺失，已保留原填充': 'A FIG instance override image asset was missing; the original fill was preserved.',
  'FIG 实例覆盖自动布局尺寸暂不能执行，其余覆盖已保留': 'FIG instance auto-layout sizing overrides cannot be applied yet; other overrides were preserved.',
  'FIG 实例覆盖约束字段暂不能执行，其余覆盖已保留': 'FIG instance constraint overrides cannot be applied yet; other overrides were preserved.',
  'FIG 实例覆盖 variableModeBySetMap 暂不能完全执行，模式表已保留': 'FIG instance override variableModeBySetMap could not be fully applied; the mode map was preserved.',
  'SVG 文本锚点需要检查': 'SVG text anchors need review.',
  '已跳过不支持的 SVG foreignObject 内容': 'Skipped unsupported SVG foreignObject content.',
  'SVG 外链图片已替换为占位图层（未加载外部链接）': 'External SVG image reference was replaced with a placeholder layer (external URLs are never fetched).',
  'SVG <marker> 端点标记已映射为内置描边端点，自定义尺寸或造型可能与原文件略有差异': 'SVG <marker> endpoints were mapped to built-in stroke markers; custom marker size or shape may differ slightly from the source file.',
  'PDF Helvetica 文字已转为可编辑文字，使用随包替代字体 Inter，字形和字距可能有差异': 'PDF Helvetica text was converted to editable text using the bundled Inter fallback; glyph shapes and spacing may differ.',
  'PDF 中使用未支持字体、编码或绘制模式的文字未转换': 'Some PDF text using unsupported fonts, encodings, or rendering modes was not converted.',
  'PDF 中未支持的剪裁、透明度模式、图形或图像指令未完整转换': 'Some unsupported PDF clipping, transparency, vector, or image operators were not converted completely.',
  'PDF 中未支持的混合模式已回退为正常叠加': 'Some unsupported PDF blend modes fell back to normal compositing.',
  'PDF 中未支持的图案平铺填充未完整转换': 'Some unsupported PDF pattern fills were not converted completely.',
  'PDF 中部分可见批注未完整转换': 'Some visible PDF annotations were not converted completely.',
  'SVG textPath 引用包含多段路径，已仅沿首段连续路径排布文字': 'SVG textPath target contains multiple subpaths; text was placed along the first continuous subpath.',
  'SVG pattern 平铺数量超出上限，已跳过该图案填充': 'SVG pattern tile count exceeded the limit; the pattern fill was skipped.',
  'SVG 图片 preserveAspectRatio 锚点超出可编辑精度范围，已按居中导入': 'SVG image preserveAspectRatio alignment exceeded editable precision and was imported centered.',
}

const FIG_PATTERNS_EN: ReadonlyArray<{ pattern: RegExp; format: (match: RegExpExecArray) => string }> = [
  { pattern: /^FIG 共享样式 (.+?): (.+)$/s, format: m => `FIG shared style ${m[1]}: ${translateFigWarningToEnglish(m[2])}` },
  { pattern: /^FIG 组件属性 (.+) 尚不能执行；变体、布尔、文本和实例交换已导入$/, format: m => `FIG component properties (${m[1]}) cannot run yet; variants, booleans, text, and instance swaps were imported.` },
  { pattern: /^FIG 组件属性 (.+) 暂不能执行，组件已保留$/, format: m => `FIG component property ${m[1]} cannot run yet; the component was preserved.` },
  { pattern: /^FIG 组件属性赋值 (.+) 缺少定义，已跳过$/, format: m => `FIG component property assignment ${m[1]} has no matching definition and was skipped.` },
  { pattern: /^FIG 组件属性赋值 (.+) 暂不能执行，其余覆盖已保留$/, format: m => `FIG component property assignment ${m[1]} cannot run yet; other overrides were preserved.` },
  { pattern: /^FIG 实例覆盖 (.+) 暂不能执行，其余覆盖已保留$/, format: m => `FIG instance override ${m[1]} cannot be applied yet; other overrides were preserved.` },
  { pattern: /^FIG 实例覆盖 (.+) 暂不能执行，消费表已保留$/, format: m => `FIG instance override ${m[1]} cannot be applied yet; the variable consumption map was preserved.` },
  { pattern: /^FIG 实例覆盖 (.+) 未能对应到已导入样式$/, format: m => `FIG instance override ${m[1]} did not match an imported shared style.` },
  { pattern: /^FIG 实例覆盖 (.+)$/s, format: m => `FIG instance override: ${translateFigWarningToEnglish(m[1])}` },
  { pattern: /^FIG 填充 (.+) 暂不能绘制，已保留为源元数据$/, format: m => `FIG fill ${m[1]} cannot be rendered yet and was preserved as source metadata.` },
  { pattern: /^FIG 图片「(.+)」无法解码，已用占位填充代替$/, format: m => `FIG image “${m[1]}” could not be decoded; a placeholder fill was used.` },
  { pattern: /^FIG 图片「(.+)」缺少图片资源，已用占位填充代替$/, format: m => `FIG image “${m[1]}” has no image asset; a placeholder fill was used.` },
  { pattern: /^FIG strokeCap=(.+) 尚不能无损表达，已按平头保留$/, format: m => `FIG strokeCap=${m[1]} cannot be represented losslessly yet and was imported with butt caps.` },
  { pattern: /^字体 (.+) 尚需匹配，已保留文字内容$/, format: m => `Font “${m[1]}” needs matching; text content was preserved.` },
  { pattern: /^字体 (.+) 需要在导入后匹配；当前使用内置字体$/, format: m => `Font “${m[1]}” needs matching after import; currently using the built-in fallback font.` },
  { pattern: /^字体 (.+) 的来源摘要 ([A-Za-z0-9]+) 与随包文件不一致，不能把同名的另一个文件当成这份文字的字形或换行。文字已保留，显示用当前回退。$/, format: m => `Font “${m[1]}” source digest (${m[2]}) does not match the bundled file, so another file with the same name cannot be used for its glyphs or line breaks. Text content was preserved using the current fallback font.` },
  { pattern: /^字体 (.+) 没有同名文件，已用 (.+) 显示$/, format: m => `No exact bundled file was found for font “${m[1]}”; displaying with “${m[2]}”.` },
  { pattern: /^字体 (.+) 没有同名随包文件。不能把 Regular 或 Italic 的换行当成这个请求的结果。文字已保留，显示用当前回退。$/, format: m => `No exact bundled file is shipped for font “${m[1]}”; Regular or Italic metrics cannot be substituted for its line breaks. Text content was preserved using the current fallback font.` },
  { pattern: /^字体 (.+) 未捆绑。许可 (.+)，下载：(.+)$/, format: m => `Font “${m[1]}” is not bundled. License: ${m[2]}; download: ${m[3]}` },
  { pattern: /^字体 (.+) 未捆绑，文字已保留，显示用当前回退。$/, format: m => `Font “${m[1]}” is not bundled; text content was preserved using the current fallback font.` },
  { pattern: /^不支持的 SVG 混合模式 (.+)，已回退为 normal$/, format: m => `Unsupported SVG blend mode “${m[1]}” fell back to normal.` },
  { pattern: /^SVG 文本子节点 (.+) 暂不支持，已跳过$/, format: m => `Unsupported SVG text child element <${m[1]}> was skipped.` },
  { pattern: /^SVG 文本基线 dominant-baseline=(.+) 已近似换算，请核对垂直位置$/, format: m => `SVG text baseline dominant-baseline=${m[1]} was approximated; please verify vertical alignment.` },
  { pattern: /^SVG 路径标记 <marker>（(.+)）暂不能无损导入，已保留主路径$/, format: m => `SVG path marker (${m[1]}) could not be imported losslessly; the main path was preserved.` },
  { pattern: /^SVG vector-effect=(.+) 暂不支持无损导入，已按普通缩放描边保留$/, format: m => `SVG vector-effect=${m[1]} cannot be imported losslessly yet and was imported as a scaled stroke.` },
  { pattern: /^SVG textPath 路径引用 (.+) 无效或为空，已跳过$/, format: m => `SVG textPath target ${m[1]} is invalid or empty and was skipped.` },
  { pattern: /^FIG 矢量 (.+) 的网络几何未能解码，已保留包围盒：(.+)$/s, format: m => `Vector network geometry for FIG layer “${m[1]}” could not be decoded (bounding box preserved): ${m[2]}` },
  { pattern: /^FIG 矢量图层「(.+)」混合填充区域 (\d+) 的烘焙样式\((\d+)\)与网络区域样式\((\d+)\)存在歧义，已按烘焙显示路径降级并保留独立几何$/, format: m => `Mixed-fill region ${m[2]} on FIG vector layer “${m[1]}” had ambiguous baked style (${m[3]}) vs network region style (${m[4]}); separate geometries were preserved using the degraded baked display path.` },
  { pattern: /^FIG 笔刷预设「(.+)」缺少可用轮廓$/, format: m => `FIG brush preset “${m[1]}” has no usable outline.` },
  { pattern: /^FIG 笔刷图层「(.+)」轮廓未能解码：(.+)$/s, format: m => `Outline for FIG brush layer “${m[1]}” could not be decoded: ${m[2]}` },
  { pattern: /^FIG 笔刷图层「(.+)」的笔刷外观无法保留，其他图层和该图层的原有填充已导入$/, format: m => `Brush appearance on FIG layer “${m[1]}” could not be preserved; other layers and its base fills were imported.` },
  { pattern: /^FIG 笔刷图层已按原文件轮廓导入（共 (\d+) 处，可编辑矢量外形）$/, format: m => `Imported ${m[1]} FIG brush layer(s) as editable vector outlines from the source file.` },
  { pattern: /^FIG 节点 (.+) 已按可编辑图层导入，其专用内容尚未执行$/, format: m => `FIG node ${m[1]} was imported as an editable layer; its specialized widget behavior is not active yet.` },
  { pattern: /^FIG 代码语言 (.+) 已按纯文本保留$/, format: m => `FIG code block (${m[1]}) was preserved as plain text.` },
  { pattern: /^FIG 连接线样式 (.+) 已按直线保留$/, format: m => `FIG connector style ${m[1]} was imported as a straight line.` },
  { pattern: /^FIG 连接线端点 (.+) 已按中心锚点近似$/, format: m => `FIG connector endpoint (${m[1]}) was approximated using a center anchor.` },
  { pattern: /^文字片段大小写 (.+) 尚需核对$/, format: m => `Text span case (${m[1]}) needs review.` },
  { pattern: /^文字大小写 (.+) 尚需核对$/, format: m => `Text case (${m[1]}) needs review.` },
  { pattern: /^文字换行 (.+) 尚需核对$/, format: m => `Text wrapping (${m[1]}) needs review.` },
  { pattern: /^文字截断 (.+) 尚需核对$/, format: m => `Text truncation (${m[1]}) needs review.` },
  { pattern: /^文字垂直对齐 (.+) 尚需核对$/, format: m => `Text vertical alignment (${m[1]}) needs review.` },
  { pattern: /^文字装饰 (.+) 尚需核对$/, format: m => `Text decoration (${m[1]}) needs review.` },
]

function translateFigWarningToEnglish(message: string): string {
  const exact = FIG_STATIC_EN[message]
  if (exact) return exact
  for (const { pattern, format } of FIG_PATTERNS_EN) {
    const match = pattern.exec(message)
    if (match) return format(match)
  }
  return message
}

type UnsupportedFeatureNotice = { feature: string; count?: number; detail?: string }

const UNSUPPORTED_FEATURE = /^(?:FIG [^:]+:\s*)?unsupported_feature:\s*([A-Za-z0-9_.:-]+)(?:\s*\(([\s\S]*)\))?$/

const UNSUPPORTED_FEATURE_COUNT = /(?:^|[\s(,;:])(\d+)\s*(?:(?:layer|paint|node|item|instance|fill|stroke|effect)(?:\(s\)|s)?|omitted|个|处)(?=$|[\s.,;:)])/i
const UNSUPPORTED_FEATURE_TRAILING_COUNT = /(?:^|[\s(,;:])(\d+)\s*$/

function parseUnsupportedFeature(message: string): UnsupportedFeatureNotice | undefined {
  const match = UNSUPPORTED_FEATURE.exec(message.trim())
  if (!match) return undefined
  const detail = match[2]?.trim()
  const countMatch = detail
    ? UNSUPPORTED_FEATURE_COUNT.exec(detail) ?? UNSUPPORTED_FEATURE_TRAILING_COUNT.exec(detail)
    : null
  const count = countMatch ? Number(countMatch[1]) : undefined
  return { feature: match[1], ...(count !== undefined && Number.isSafeInteger(count) ? { count } : {}), ...(detail ? { detail } : {}) }
}

function unsupportedFeatureText(notice: UnsupportedFeatureNotice, locale: InterfaceLocale): string {
  const count = notice.count ?? 1
  if (notice.feature === 'figma_code_layer') {
    if (locale === 'en') return `Figma Code Layers (${count}) were imported as non-executable placeholders; their code is not executed.`
    return `Figma 代码图层（共 ${count} 个）已作为不可执行的占位图层导入；代码不会执行。`
  }
  if (notice.feature === 'figma_shader_fill') {
    if (locale === 'en') return `Figma Shader Fills (${count} omitted) are not executed or flattened to solid colors.`
    return `Figma 着色器填充（已省略 ${count} 处）不会执行，也不会被扁平化为纯色。`
  }
  if (locale === 'en') return 'This file contains a feature that is not supported by this version; compatible content was preserved.'
  return '此文件包含当前版本暂不支持的功能，相关兼容内容已保留。'
}

function translateEnglishWarningToChinese(message: string): string {
  if (message === 'Editable SVG imports its validated text model; unavailable font IDs use the built-in font. Visual equivalence is not guaranteed.') {
    return '可编辑 SVG 已导入经校验的文字模型；不可用的字体 ID 将使用内置字体，视觉效果不保证完全一致。'
  }
  if (message.startsWith('Editable SVG references font families without embedding fonts.')) {
    return '可编辑 SVG 仅引用字体名称而未嵌入字体文件；缺失字体、回退字体、排版和渲染差异可能影响外观，如需精确视觉保真请使用轮廓导出。'
  }
  if (message.startsWith('Caller-authorized local fonts are embedded whole, without subsetting.')) {
    return 'SVG 嵌入了完整的本地字体文件（未子集化）；OS/2 标志校验不代表授权许可，缺失回退字体或排版差异仍可能影响外观。'
  }
  const unresolvedStyle = /^FIG (.+?): unresolved shared style (.+)$/.exec(message)
  if (unresolvedStyle) {
    return `FIG 图层「${unresolvedStyle[1]}」：未解析的共享样式引用 ${unresolvedStyle[2]}。`
  }
  const variableBinding = /^FIG (.+?): variable bindings retained as source metadata, not executable$/.exec(message)
  if (variableBinding) {
    return `FIG 图层「${variableBinding[1]}」：变量绑定已保留为源元数据，暂不可直接执行。`
  }
  const figDocument = /^FIG document: (.+)$/.exec(message)
  if (figDocument) {
    return `FIG 文档：${figDocument[1]}`
  }
  return message
}

export function importWarningText(message: string, locale: InterfaceLocale = 'zh-CN', droppedOccurrences?: number): string {
  const unsupported = parseUnsupportedFeature(message)
  if (unsupported) return unsupportedFeatureText(unsupported, locale)
  if (message === 'FIG compatibility warnings truncated; see droppedOccurrences.') {
    const count = Number.isSafeInteger(droppedOccurrences) && (droppedOccurrences ?? 0) > 0 ? droppedOccurrences : undefined
    if (locale === 'en') {
      if (count === undefined) return 'Additional FIG compatibility notes were omitted after reaching the summary limit.'
      return `Additional ${count} FIG compatibility ${count === 1 ? 'note was' : 'notes were'} omitted after reaching the summary limit.`
    }
    return count === undefined ? '兼容提示条数达到摘要上限，其余重复项已省略。' : `兼容提示条数达到摘要上限，其余 ${count} 条重复项已省略。`
  }
  if (message.startsWith('Sketch: Some OpenType settings could not be applied.')) return locale==='en' ? message
    : '部分 OpenType 特性无法应用。文字、区段和字体保持不变时，导出 .sketch 可保留原始开关。'
  if (message.startsWith('Sketch: OpenType settings are invalid')) return locale==='en' ? message
    : '部分 OpenType 设置无效或超出存储上限，无法保留。请保留原始 Sketch 文件。'
  if (message.startsWith('Sketch extended RGB fills')) return locale==='en' ? message
    : '扩展 RGB 填充会按原色彩配置保存。sRGB 预览和图像导出会裁切高亮和负值分量。其他 SDR 屏幕也可能裁切高亮。'
  const replacement = MISSING_SWAP.exec(message)
  if (replacement) return locale === 'en' ? message :
    `找不到用于替换的嵌套组件 ${replacement[1]}。画布显示原组件，导出 .sketch 时会保留这条替换记录。`
  if (message.startsWith('Sketch Fade is preserved in .sketch files')) return locale === 'en' ? message :
    '此图层暂时不能预览、编辑或导出渐隐效果。导回 .sketch 时会保留原始设置。'
  const detail = STALE_OVERRIDE_DETAIL.exec(message)
  if (detail) {
    const [, name, id, overrideName, missing] = detail
    return locale === 'en'
      ? `Historical stale override did not take effect (retained for .sketch export): instance “${name}” (${id}) → ${overrideName} (missing layer ${missing}).`
      : `历史悬空覆盖未生效（导出 .sketch 时原样保留）：实例「${name}」（${id}）→ ${overrideName}（目标图层 ${missing} 不存在于组件子树）。`
  }
  const summary = STALE_OVERRIDE_SUMMARY.exec(message)
  if (summary) {
    const [, count, instances] = summary
    return locale === 'en'
      ? `${count} additional historical stale override records across ${instances} instances did not take effect and remain preserved on their parent instances.`
      : `另有 ${count} 条历史悬空覆盖记录（涉及 ${instances} 个实例）未生效，已在各自父实例上无损保留。`
  }
  if (message.includes('fonts without embedded resources')) {
    return locale === 'en'
      ? 'This file does not embed all used fonts and fell back to the built-in font; import and match fonts in the Typography panel.'
      : '文件未嵌入所用字体，已使用内置字体；可在文字面板导入并匹配字体。'
  }
  if (message.includes('unsupported source fields')) {
    return locale === 'en'
      ? 'Some Sketch-specific properties cannot be edited directly yet; keep the original .sketch file as a backup.'
      : '部分 Sketch 专有属性暂不支持完整编辑，建议保留原始 .sketch 文件。'
  }
  if (message.includes('operand boolean')) {
    return locale === 'en'
      ? 'Boolean groups were converted into local vector structures while preserving source settings.'
      : '布尔组合已转换为本地矢量结构，原始设置已保留。'
  }
  if (message.includes('zero-sized layers')) {
    return locale === 'en'
      ? 'Zero-width or zero-height paths were preserved and display a minimum selection box while editing.'
      : '零宽或零高路径已保留，编辑时显示最小选择框。'
  }
  if (message.includes('text-vertical-alignment-not-modeled')) {
    return locale === 'en'
      ? 'Vertical alignment on some text layers may differ from Sketch.'
      : '部分文字的垂直对齐可能与 Sketch 不同。'
  }
  if (message.includes('textbehaviour-fixed-size-not-modeled')) {
    return locale === 'en'
      ? 'Line wrapping and sizing on some fixed text boxes may differ from Sketch.'
      : '部分固定文字框的换行和尺寸可能与 Sketch 不同。'
  }
  if (message.includes('radial') && message.includes('ellipse')) {
    return locale === 'en'
      ? 'Some elliptical radial gradients are shown approximately while preserving their original parameters.'
      : '部分椭圆径向渐变仍为近似显示，原始渐变参数已保留。'
  }
  const diagnostic = translateSketchKernelDiagnostic(message, locale)
  if (diagnostic) return diagnostic
  if (locale === 'en') return translateFigWarningToEnglish(message)
  return translateEnglishWarningToChinese(message)
}

/** Compatibility information never captures the rest of the editor's input. */
export function ImportNotice({ warnings, droppedOccurrences, onClose }: { warnings: string[]; droppedOccurrences?: number; onClose(): void }) {
  const { tr, locale } = useProfessionalDialogText()
  const hasStaleOverrides = warnings.some(isStaleOverrideWarning)
  return <aside className="import-notice" aria-label={tr('导入兼容提示')} data-has-stale-overrides={hasStaleOverrides || undefined}>
    <div className="import-notice-summary">
      <span role="status">{tr('已导入，可以继续编辑')} · {warnings.length} {tr('项兼容提示')}</span>
      <button type="button" aria-label={tr('关闭导入提示')} onClick={onClose}>×</button>
    </div>
    <details open={hasStaleOverrides || warnings.some(w=>w.startsWith('Sketch extended RGB fills')) || undefined}>
      <summary>{tr('查看兼容说明')}</summary>
      <ul>{warnings.map((message, index) => {
        const rendered = importWarningText(message, locale, droppedOccurrences)
        return <li key={`${index}-${message}`}>{isStaleOverrideWarning(message) ? rendered : tr(rendered)}</li>
      })}</ul>
    </details>
  </aside>
}
