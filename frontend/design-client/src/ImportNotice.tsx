import type { InterfaceLocale } from './interface-preference'
import { useProfessionalDialogText } from './professional-dialog-messages'

const STALE_OVERRIDE_DETAIL = /^Sketch stale override ignored \(retained for export\): instance "(.*)" \(([^()]+)\) -> `([^`]+)` \(target layer `([^`]+)` not in symbol tree\)\.$/s
const MISSING_SWAP = /^Sketch nested replacement ([A-Fa-f0-9-]{36}) is missing\. The original symbol is used and the override retained for export\.$/
const STALE_OVERRIDE_SUMMARY = /^Sketch stale overrides: (\d+) additional historical override records across (\d+) instances did not take effect and remain preserved on their parent instances\.$/

export function isStaleOverrideWarning(message: string): boolean {
  return MISSING_SWAP.test(message) || STALE_OVERRIDE_DETAIL.test(message) || STALE_OVERRIDE_SUMMARY.test(message)
}

const ROUTINE_COMPATIBILITY_WARNINGS = [
  'Sketch: native-blur-portable-kernel',
  'Sketch: legacy-mixed-flex-constraints-require-native-resize',
  'Sketch: modern-layout-untranslated-fields-retained',
  'Sketch: shapepath-point-corner-radius-not-modeled',
  'Sketch: operand boolean flags remain source metadata',
  'Sketch: zero-sized layers use a minimum selection box',
  'Sketch: fonts without embedded resources use the default font',
  '部分 FIG 导出预设选项超出支持范围',
]

/** Routine internal format/metadata diagnostics should stay out of the user's way
 * on normal file open (Figma/Sketch parity). Only actionable loss, clipping, or
 * missing-reference notices surface in the floating canvas banner. */
export function isActionableImportWarning(message: string): boolean {
  const trimmed = message.trim()
  if (!trimmed) return false
  return !ROUTINE_COMPATIBILITY_WARNINGS.some(prefix => trimmed.startsWith(prefix))
}

export function actionableImportWarnings(warnings: readonly string[]): string[] {
  return warnings.filter(isActionableImportWarning)
}

export function importWarningText(message: string, locale: InterfaceLocale = 'zh-CN'): string {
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
    '此图层暂时不能预览、编辑或导出淡化效果。导回 .sketch 时会保留原始设置。'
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
  if (message.includes('fonts without embedded resources')) return '文件未嵌入所用字体，已使用内置字体；可在文字面板导入并匹配字体。'
  if (message.includes('unsupported source fields')) return '部分 Sketch 专有属性暂不支持完整编辑，建议保留原始 .sketch 文件。'
  if (message.includes('operand boolean')) return '布尔组合已转换为本地矢量结构，原始设置已保留。'
  if (message.includes('zero-sized layers')) return '零宽或零高路径已保留，编辑时显示最小选择框。'
  if (message.includes('text-vertical-alignment-not-modeled')) return '部分文字的垂直对齐可能与 Sketch 不同。'
  if (message.includes('textbehaviour-fixed-size-not-modeled')) return '部分固定文字框的换行和尺寸可能与 Sketch 不同。'
  if (message.includes('radial') && message.includes('ellipse')) return '部分椭圆径向渐变仍为近似显示，原始渐变参数已保留。'
  return message
}

/** Compatibility information never captures the rest of the editor's input. */
export function ImportNotice({ warnings, onClose }: { warnings: string[]; onClose(): void }) {
  const { tr, locale } = useProfessionalDialogText()
  const hasStaleOverrides = warnings.some(isStaleOverrideWarning)
  return <aside className="import-notice" aria-label={tr('导入兼容提示')} data-has-stale-overrides={hasStaleOverrides || undefined}>
    <div className="import-notice-summary">
      <span role="status">{tr('已导入，可以继续编辑')} · {warnings.length} {tr('项兼容提示')}</span>
      <button type="button" aria-label={tr('关闭导入提示')} onClick={onClose}>×</button>
    </div>
    <details open={hasStaleOverrides || warnings.some(w=>w.startsWith('Sketch extended RGB fills')) || undefined}>
      <summary>{tr('查看兼容说明')}</summary>
      <ul>{warnings.map(message => <li key={message}>{isStaleOverrideWarning(message) ? importWarningText(message, locale) : tr(importWarningText(message, locale))}</li>)}</ul>
    </details>
  </aside>
}
