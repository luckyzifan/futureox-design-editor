export type RuntimeErrorLocale = 'zh-CN' | 'en'

let activeLocale: RuntimeErrorLocale = 'zh-CN'

export function setRuntimeErrorLocale(locale: RuntimeErrorLocale) {
  activeLocale = locale
}

const EXACT_EN: Readonly<Record<string, string>> = Object.freeze({
  '开发模式只能查看，不能修改文档': 'Dev Mode is view-only; documents cannot be modified.',
  '开发模式只能查看，不能导入图片': 'Dev Mode is view-only; images cannot be imported.',
  '只读文档无法修改': 'Read-only document cannot be modified.',
  '请先完成颜色输入': 'Finish the current color input first.',
  '请选择完整字素范围': 'Select a complete grapheme range.',
  '插入或删除会连接选区外的字素；请扩大选区并显式提供完整字素': 'This edit would join a grapheme outside the selection. Expand the selection to include the complete grapheme.',
  'SVG 大小或声明不受支持': 'Unsupported SVG size or declaration.',
  'SVG XML 格式无效，无法导入': 'Invalid SVG XML format; unable to import.',
  '文件内容不是有效的 SVG 文档': 'File is not a valid SVG document.',
  'SVG 事件脚本不能导入': 'SVG event scripts cannot be imported.',
  'SVG 链接地址不安全或不支持': 'Unsafe or unsupported SVG link URL.',
  'SVG 变换超出有限数值范围': 'SVG transform exceeds finite numeric bounds.',
  'SVG style 样式表超过 256 KiB 上限；请改用表现属性重新导出 SVG': 'SVG style stylesheet exceeds the 256 KiB limit. Re-export the SVG using presentation attributes.',
  'SVG style 包含暂不支持的 CSS 规则或外部引用；请改用表现属性重新导出 SVG': 'SVG style contains unsupported CSS rules or external references. Re-export the SVG using presentation attributes.',
  'SVG style 语法不受支持；请改用表现属性重新导出 SVG': 'SVG style syntax is not supported. Re-export the SVG using presentation attributes.',
  'SVG style 规则数量超过 2048 上限；请改用表现属性重新导出 SVG': 'SVG style exceeds the 2048-rule limit. Re-export the SVG using presentation attributes.',
  'SVG style 仅支持简单标签、类、ID 及后代选择器（如 rect、.cls-1、#hero、svg path）；请改用表现属性重新导出 SVG': 'SVG style only supports simple tag, class, ID, and descendant selectors (such as rect, .cls-1, #hero, svg path). Re-export the SVG using presentation attributes.',
  'SVG style 声明语法无效；请改用表现属性重新导出 SVG': 'SVG style declaration syntax is invalid. Re-export the SVG using presentation attributes.',
  'SVG style 未包含可应用的样式规则；请改用表现属性重新导出 SVG': 'SVG style contains no applicable style rules. Re-export the SVG using presentation attributes.',
  'SVG 根元素 opacity 必须为 0–1': 'SVG root element opacity must be between 0 and 1.',
  '图层嵌套最多支持 64 层；本次操作未应用': 'Layers can be nested at most 64 levels deep; this change was not applied.',
  '图层结构包含无效或重复引用；本次操作未应用': 'Layer hierarchy contains invalid or duplicate references; this change was not applied.',
  '存在未归属页面的图层；本次操作未应用': 'Some layers do not belong to any page; this change was not applied.',
  '图层结构包含循环、重复或无效引用': 'Layer hierarchy contains cyclic, duplicate, or invalid references.',
  '组件集数据无效': 'Invalid component set data.',
  '组件集属性无效': 'Invalid component set properties.',
  '页面数据无效': 'Invalid page data.',
  '文件包含未归属页面的图层': 'File contains layers that do not belong to any page.',
  '主组件数据无效': 'Invalid main component data.',
  '变体属性无效': 'Invalid variant properties.',
  '组件属性无效': 'Invalid component properties.',
  '组件图层标识无效': 'Invalid component layer key.',
  '实例引用或覆盖数据无效': 'Invalid instance reference or override data.',
  '实例文字区间的可变字体轴无效': 'Invalid variable font axes on instance text run.',
  '实例图层来源无效': 'Invalid instance layer origin.',
  'FIG 归档预算无效': 'Invalid FIG archive budget.',
  '分区不能转换为组件': 'Sections cannot be converted to components.',
  '图层已锁定': 'Layer is locked.',
  '带透视的 3D 倾斜 / 挤出仅支持纯矢量图层，且不能与其他已启用的效果同时使用': 'Tilt with perspective requires solid vector layers without other enabled effects',
  '路径文本仅支持单条连续路径，不支持分叉或多轮廓路径': 'Text on path requires one continuous path without branches or multiple contours.',
  '图片填充缺少图片资源': 'Image fill is missing its image asset',
  '主组件已锁定，无法推送更改': 'The main component is locked; changes cannot be pushed.',
  '外部组件库的主组件为只读，无法推送更改': 'Main component belongs to a read-only external library; changes cannot be pushed.',
  '请先移除编组色调，再将编组转换为画框。': 'Remove the group tints before converting this group to a frame.',
  '插槽层级存在循环引用': 'Cyclic slot ancestry',
  '插槽内容或其父级已锁定': 'Slot content or ancestor is locked',
  '插槽内容缺失、已锁定或包含主组件定义': 'Missing, locked, or component-definition content',
  '无法切换变体：目标必须是组件变体': 'Prototype change-to destination must be a component',
  '无法应用交互：未找到有效的原型目标': 'Action target not found',
  '无法应用交互：过渡动画样式无效': 'Invalid directional transition',
  '无法应用交互：外部链接地址或打开方式无效': 'Invalid external prototype URL or target',
  '矢量圆角数值无效': 'Invalid vector corner radius.',
  '矢量圆角平滑度无效': 'Invalid vector corner smoothing.',
  '所选顶点不属于同一圆角对象': 'Selected vertices do not belong to the same corner object.',
  '组件集内的变体名称必须包含有效的“属性=值”组合': 'Variant names in a component set must use valid "Property=Value" pairs.',
  '同一组件集内的所有变体必须使用相同的属性轴，请同时调整该组件集下其他变体的名称': 'All variants in a component set must use the same property axes. Rename the other variants in the set together.',
  '同一组件集内存在重复的变体属性组合，请确保每个变体名称对应唯一组合': 'Duplicate variant property combinations exist in this component set. Ensure each variant has a unique combination.',
  '请选择组件集': 'Select a component set.',
  '组件集至少需要保留一个变体属性': 'A component set must keep at least one variant property.',
  '删除该变体属性会导致多个变体组合冲突': 'Removing this variant property would create conflicting variant combinations.',
})

const FIG_REASON_EN: Readonly<Record<string, string>> = Object.freeze({
  'DEFLATE 数据或展开预算无效': 'Invalid DEFLATE data or inflation budget',
  'DEFLATE 实际展开长度超限': 'DEFLATE inflated size exceeds limit',
  'DEFLATE 结束标记或压缩边界无效': 'Invalid DEFLATE end marker or compressed boundary',
  '数据截断或范围无效': 'Truncated data or invalid byte range',
  'ZIP64 偏移或长度超出安全范围': 'ZIP64 offset or length exceeds safe range',
  '缺少 ZIP32 目录尾记录': 'Missing ZIP32 end-of-central-directory record',
  '不支持多磁盘 ZIP': 'Multi-disk ZIP archives are not supported',
  '不支持缺少定位记录的 ZIP64': 'ZIP64 without locator record is not supported',
  '不支持多磁盘 ZIP64': 'Multi-disk ZIP64 archives are not supported',
  'ZIP64 目录尾签名无效': 'Invalid ZIP64 end-of-central-directory signature',
  '中央目录范围不一致': 'Inconsistent central directory range',
  '重复的 ZIP64 扩展字段': 'Duplicate ZIP64 extra field',
  'ZIP64 扩展字段缺少展开长度': 'ZIP64 extra field is missing uncompressed size',
  'ZIP64 扩展字段缺少压缩长度': 'ZIP64 extra field is missing compressed size',
  'ZIP64 扩展字段缺少本地偏移': 'ZIP64 extra field is missing local header offset',
  'ZIP64 扩展字段长度无效': 'Invalid ZIP64 extra field length',
  'ZIP64 哨兵缺少 0x0001 扩展字段': 'ZIP64 sentinel is missing the 0x0001 extra field',
  '中央目录签名无效': 'Invalid central directory signature',
  '不支持 ZIP 版本或磁盘': 'Unsupported ZIP version or disk',
  '不支持压缩方法': 'Unsupported compression method',
  '不支持加密或 ZIP 标志': 'Encrypted archives or unsupported ZIP flags are not supported',
  '路径长度预算超限': 'Archive path length exceeds budget',
  '文件名不是有效 UTF-8': 'Archive filename is not valid UTF-8',
  '不安全的路径': 'Unsafe archive entry path',
  '路径层级超过 64': 'Archive path depth exceeds 64 levels',
  '不安全的路径段': 'Unsafe archive path segment',
  '不支持符号链接或特殊文件': 'Symbolic links and special files are not supported',
  '目录属性与路径不符': 'Directory attributes do not match path',
  '文件属性与路径不符': 'File attributes do not match path',
  '重复路径或文件目录冲突': 'Duplicate path or file/directory conflict',
  '文件不能作为父目录': 'A file entry cannot be used as a parent directory',
  '目录包含文件内容': 'Directory entry contains file payload',
  '存储条目长度不一致': 'Stored entry compressed and uncompressed lengths do not match',
  '展开比例超过 200': 'Compression expansion ratio exceeds 200×',
  '中央目录条目数或长度不符': 'Central directory entry count or size mismatch',
  '本地记录存在空隙或重叠': 'Local file records contain gaps or overlaps',
  '本地记录与中央目录不符': 'Local file header does not match central directory',
  '本地文件名不符': 'Local filename does not match central directory',
  '本地 CRC 或长度不符': 'Local header CRC or length mismatch',
  '数据描述符签名无效': 'Invalid data descriptor signature',
  '数据描述符 CRC 或长度不符': 'Data descriptor CRC or length mismatch',
  '数据描述符长度无效': 'Invalid data descriptor length',
  '压缩条目边界不一致': 'Compressed entry boundary mismatch',
  '本地记录与中央目录边界不符': 'Local file records do not align with central directory',
  '实际展开长度超限': 'Actual inflated size exceeds limit',
  '实际展开比例超过 200': 'Actual expansion ratio exceeds 200×',
  '实际长度或 CRC 校验失败': 'Size or CRC verification failed',
  '缺少 canvas.fig': 'Missing canvas.fig entry',
})

function translateFigReason(reason: string): string {
  const direct = Object.hasOwn(FIG_REASON_EN, reason) ? FIG_REASON_EN[reason] : undefined
  if (direct) return direct
  const countMatch = /^文件数量超过 (\d+)$/.exec(reason)
  if (countMatch) return `Entry count exceeds ${countMatch[1]}`
  const singleMatch = /^单个条目展开超过 (.+)$/.exec(reason)
  if (singleMatch) return `Single entry exceeds ${singleMatch[1].replace(/ 字节$/, ' bytes')}`
  const totalMatch = /^展开超过 (.+)$/.exec(reason)
  if (totalMatch) return `Total inflated size exceeds ${totalMatch[1].replace(/ 字节$/, ' bytes')}`
  return reason
}

const FIG_NONFINITE_SLOT_EN: Readonly<Record<string, string>> = Object.freeze({
  '顶点坐标': 'vertex coordinate',
  '边切线控制点': 'edge tangent',
  'move 命令': 'move command',
  'line 命令': 'line command',
  'quad 命令': 'quad command',
  'cubic 命令': 'cubic command',
})

function translateFigNonfiniteDetail(detail: string): string {
  const fullMatch = /^（(.+?)为 (NaN|Infinity)）$/.exec(detail)
  if (fullMatch) {
    const slot = Object.hasOwn(FIG_NONFINITE_SLOT_EN, fullMatch[1]) ? FIG_NONFINITE_SLOT_EN[fullMatch[1]] : fullMatch[1]
    return ` (${fullMatch[2]} in ${slot})`
  }
  const valueMatch = /^（坐标值为 (NaN|Infinity)）$/.exec(detail)
  if (valueMatch) return ` (${valueMatch[1]})`
  const slotMatch = /^（(.+?)）$/.exec(detail)
  if (slotMatch) {
    const slot = Object.hasOwn(FIG_NONFINITE_SLOT_EN, slotMatch[1]) ? FIG_NONFINITE_SLOT_EN[slotMatch[1]] : slotMatch[1]
    return ` (${slot})`
  }
  return ''
}

const EXPORT_SETTINGS_REASON_ZH: Readonly<Record<string, string>> = Object.freeze({
  'count > 16': '单个图层的导出预设数量超过上限（最多 16 项）',
  'preset id': '导出预设标识为空或超过 128 字节上限',
  'duplicate preset id': '存在重复的导出预设标识',
  'unsupported format': '包含不支持的导出格式（支持 png、svg、jpeg、jpg、webp、avif、pdf、pdf-vector、tiff、heic、eps）',
  'scale out of range 0..=128': '导出缩放倍率（scale）超出有效范围（0–128）',
  'scale=0 without absolute width/height constraint': '导出预设的缩放倍率（scale）为 0，且缺少有效的绝对宽/高尺寸约束',
  'suffix exceeds 80 UTF-16 code units': '导出后缀长度超过 80 个字符上限',
  'suffix contains forbidden path or control character': '导出后缀包含不支持的路径或控制字符',
})

const KERNEL_ERROR_ZH: Readonly<Record<string, string>> = Object.freeze({
  'Invalid layer export settings': '图层导出设置无效',
  'Invalid imported font identities': '导入的字体标识信息无效',
})

function translateKernelErrorToZh(message: string): string {
  const prefix = 'invalid imported document: '
  const stripped = message.startsWith(prefix) ? message.slice(prefix.length) : message
  const exact = Object.hasOwn(KERNEL_ERROR_ZH, stripped) ? KERNEL_ERROR_ZH[stripped] : undefined
  if (exact) return exact
  const exportMatch = /^Invalid layer export settings \(([^)]+)\)$/.exec(stripped)
  if (exportMatch) {
    const detail = exportMatch[1]
    const formatMatch = /^unsupported format: ([a-z0-9_-]{1,16})$/.exec(detail)
    if (formatMatch) {
      return `图层导出设置无效：不支持的导出格式「${formatMatch[1]}」（支持 png、svg、jpeg、jpg、webp、avif、pdf、pdf-vector、tiff、heic、eps）`
    }
    const reason = Object.hasOwn(EXPORT_SETTINGS_REASON_ZH, detail) ? EXPORT_SETTINGS_REASON_ZH[detail] : undefined
    if (reason) return `图层导出设置无效：${reason}`
    return `图层导出设置无效：${detail}`
  }
  return message
}

export function translateRuntimeError(message: string, locale: RuntimeErrorLocale = activeLocale): string {
  if (typeof message !== 'string' || !message) return message
  if (locale !== 'en') return translateKernelErrorToZh(message)
  const direct = Object.hasOwn(EXACT_EN, message) ? EXACT_EN[message] : undefined
  if (direct) return direct
  const nonfiniteMatch = /^FIG 几何包含非有限坐标（Nonfinite FIG coordinate）：对象类型 ([A-Z0-9_]+)，字段 ([A-Za-z0-9_.]+)(（[^）]+）)?。为保证几何安全已拒绝导入；请在 Figma 中检查零尺寸或损坏的矢量路径，将其拼合（Flatten）或重新导出为 \.fig 后重试。$/.exec(message)
  if (nonfiniteMatch) {
    const detail = nonfiniteMatch[3] ? translateFigNonfiniteDetail(nonfiniteMatch[3]) : ''
    return `FIG geometry contains a non-finite coordinate (Nonfinite FIG coordinate): object type ${nonfiniteMatch[1]}, field ${nonfiniteMatch[2]}${detail}. Import was rejected to preserve geometry integrity; inspect zero-size or malformed vector paths in Figma, flatten or re-export as .fig, and retry.`
  }
  const figMatch = /^无效 FIG 归档：([\s\S]+)$/.exec(message)
  if (figMatch) return `Invalid FIG archive: ${translateFigReason(figMatch[1])}`
  const layerMatch = /^图层数据无效(?:：([\s\S]+))?$/.exec(message)
  if (layerMatch) return layerMatch[1] ? `Invalid layer data: ${layerMatch[1]}` : 'Invalid layer data.'
  const svgPropUnsupported = /^SVG style 属性 ([^\s]+) 暂不支持无损导入；请改用表现属性重新导出 SVG$/.exec(message)
  if (svgPropUnsupported) {
    return `SVG style property ${svgPropUnsupported[1]} cannot be imported losslessly. Re-export the SVG using presentation attributes.`
  }
  const svgPropValue = /^SVG style 属性 ([^\s]+) 值不受支持；请改用表现属性重新导出 SVG$/.exec(message)
  if (svgPropValue) {
    return `SVG style property ${svgPropValue[1]} has an unsupported value. Re-export the SVG using presentation attributes.`
  }
  const svgPropLocalUrl = /^SVG style 属性 ([^\s]+) 仅支持本地引用或 none；请改用表现属性重新导出 SVG$/.exec(message)
  if (svgPropLocalUrl) {
    return `SVG style property ${svgPropLocalUrl[1]} only supports local references or none. Re-export the SVG using presentation attributes.`
  }
  const svgRootUnsupported = /^SVG 根元素 ([^\s]+) 暂不支持无损导入，请先展开；原文件未修改$/.exec(message)
  if (svgRootUnsupported) {
    return `SVG root element ${svgRootUnsupported[1]} cannot be imported losslessly; expand it first. The original file was not modified.`
  }
  return message
}

export function localizedRuntimeError(message: string, locale: RuntimeErrorLocale = activeLocale): Error {
  return new Error(translateRuntimeError(message, locale))
}
