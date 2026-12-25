import type { InterfaceLocale } from './interface-preference'

/** Table-selected runtime copy for #4823/#4826; locale never picks text through inline branches. */
export function bilingual<T>(locale: InterfaceLocale, zh: T, en: T): T {
  return { 'zh-CN': zh, en }[locale]
}

export function sketchStackHistoryLabel(action: 'create' | 'set' | 'remove', locale: InterfaceLocale): string {
  const labels = {
    create: { 'zh-CN': '创建层叠布局', en: 'Create Stack' },
    set: { 'zh-CN': '设置层叠布局', en: 'Set Stack Layout' },
    remove: { 'zh-CN': '移除层叠布局', en: 'Remove Stack Layout' },
  } as const
  return labels[action][locale]
}

export function sketchDatasetCountLabel(kind: string, count: number, locale: InterfaceLocale): string {
  const forms = {
    images: { 'zh-CN': (n: number) => `${n} 张图片`, en: (n: number) => `${n} images` },
    json: { 'zh-CN': (n: number) => `${n} 条 JSON 记录`, en: (n: number) => `${n} JSON rows` },
    values: { 'zh-CN': (n: number) => `${n} 个值`, en: (n: number) => `${n} values` },
  } as const
  const form = kind === 'images' ? forms.images : kind === 'json' ? forms.json : forms.values
  return form[locale](count)
}

export function sketchDatasetOriginLabel(builtin: boolean | undefined, locale: InterfaceLocale): string {
  return bilingual(locale, builtin ? '内置' : '本地', builtin ? 'Built-in' : 'Local')
}

export function sketchExportPathsReadyText(grid: boolean, locale: InterfaceLocale): string {
  const zh = 'Sketch 显示主组件路径。用 Futureox 重新打开可恢复实例的矢量点编辑。' +
    (grid ? '网格以当前位置导出。' : '') + '请保留 .fd 副本以保存完整精度。'
  const en = 'Sketch displays the component source path. Reopen this file in Futureox to restore instance point edits. ' +
    (grid ? 'Grid positions are static. ' : '') + 'Keep a .fd copy for full precision.'
  return bilingual(locale, zh, en)
}

export function sketchExportReadyBaseText(kind: 'grid' | 'notices' | 'plain', locale: InterfaceLocale): string {
  const messages = {
    grid: {
      'zh-CN': 'Sketch 兼容文件已生成。网格以当前位置导出，请保留 .fd 文件以继续编辑网格。',
      en: 'Sketch compatibility file ready. Grid layers were exported at their current positions. Keep the .fd file to edit the grid.',
    },
    notices: {
      'zh-CN': 'Sketch 兼容文件已生成；请核对以下兼容性说明。',
      en: 'Sketch compatibility file ready; review the compatibility notes below.',
    },
    plain: {
      'zh-CN': 'Sketch 兼容文件已生成；完整编辑信息请同时保留 .fd 文件',
      en: 'Sketch compatibility file ready; also keep the .fd file for complete editing information',
    },
  } as const
  return messages[kind][locale]
}

export function sketchImageAppearanceReadyText(count: number, locale: InterfaceLocale): string {
  return bilingual(
    locale,
    `已为 ${count} 个图层生成 Sketch 保留外观副本；可编辑源文档保持不变。`,
    `Sketch appearance copy generated for ${count} layer(s); the editable source is unchanged.`,
  )
}

export function sketchNoPageRasterizeError(locale: InterfaceLocale): string {
  return bilingual(locale, '文档没有可栅格化的页面。', 'The document has no page to rasterize.')
}

export function sketchRasterizedPngText(name: string, locale: InterfaceLocale): string {
  return bilingual(
    locale,
    `已将当前页面栅格化并导出为 ${name}；可编辑源文档保持不变。`,
    `Rasterized the current page to ${name}; the editable source document is unchanged.`,
  )
}

export function sketchBakedReadyText(count: number, locale: InterfaceLocale): string {
  return bilingual(
    locale,
    `已导出 Sketch 副本，并把 ${count} 处几何烘焙为可编辑矢量；可编辑源文档保持不变。`,
    `Sketch copy exported with ${count} geometry item(s) baked into editable vectors; the editable source document is unchanged.`,
  )
}

export function sketchDedupedFontsReadyText(baked: number, locale: InterfaceLocale): string {
  if (baked > 0) {
    return bilingual(
      locale,
      `已导出 Sketch 兼容副本，重复的内嵌字体已自动去重，并把 ${baked} 处几何烘焙为可编辑矢量；可编辑源文档保持不变。`,
      `Sketch compatibility copy exported with duplicate embedded fonts deduplicated and ${baked} geometry item(s) baked into editable vectors; the editable source document is unchanged.`,
    )
  }
  return bilingual(
    locale,
    '已导出 Sketch 兼容副本，重复的内嵌字体已自动去重；可编辑源文档保持不变。',
    'Sketch compatibility copy exported with duplicate embedded fonts deduplicated; the editable source document is unchanged.',
  )
}

export function sketchSelectionDedupedFontsReadyText(name: string, baked: number, locale: InterfaceLocale): string {
  if (baked > 0) {
    return bilingual(
      locale,
      `已导出 ${name}，重复的内嵌字体已自动去重，并把 ${baked} 处几何烘焙为可编辑矢量；可编辑源文档保持不变。`,
      `Exported ${name} with duplicate embedded fonts deduplicated and ${baked} geometry item(s) baked into editable vectors; the editable source document is unchanged.`,
    )
  }
  return bilingual(
    locale,
    `已导出 ${name}，重复的内嵌字体已自动去重；可编辑源文档保持不变。`,
    `Exported ${name} with duplicate embedded fonts deduplicated; the editable source document is unchanged.`,
  )
}

export function exportRefusalChoiceCopy(
  kind: 'fig' | 'sketch',
  fallback: 'bake' | 'discard' | 'rasterize-png' | 'dedupe-fonts',
  locale: InterfaceLocale,
): Readonly<{
  title: string
  note: string
  confirmLabel: string
  affectedLayersHeading: string
  cancelLabel: string
  exportingLabel: string
}> {
  const title = kind === 'fig'
    ? bilingual(locale, '原生 .fig 导出已被拒绝', 'Native .fig export was refused')
    : bilingual(locale, 'Sketch 导出已被拒绝', 'Sketch export was refused')
  const notes = {
    discard: kind === 'fig'
      ? bilingual(
        locale,
        '保存兼容副本前，请核对下一步列出的所有差异。可编辑源文档保持不变。',
        'Review all changes before saving the compatibility copy. Your editable document stays unchanged.',
      )
      : bilingual(
        locale,
        '兼容副本会丢弃 Sketch 无法保留的专有属性（例如组件集裁剪、3D、路径文字、矢量笔刷、连接线、动态图案、图案平铺设置或超色域颜色），并把含已填充插槽的实例展开为等效可视图层组，继续导出可编辑 .sketch；保存前请核对全部兼容性说明。可编辑源文档保持不变。',
        'The compatibility copy discards Sketch-proprietary attributes that Sketch cannot keep (for example component-set clipping, 3D, path text, vector brushes, connectors, dynamic patterns, tile settings or out-of-gamut colors), expands instances with populated slots into equivalent visual layer groups, and continues exporting an editable .sketch. Review all compatibility notes before saving. Your editable source stays unchanged.',
      ),
    'rasterize-png': bilingual(
      locale,
      'Sketch 无法保留这些可编辑特性。可以栅格化当前页面并导出 PNG 以保留外观，或取消并保留 .fd 原生文件。源文档保持不变。',
      'Sketch cannot keep these features editable. You can rasterize the current page to a PNG to preserve its appearance, or cancel and keep the native .fd document. Your source document stays unchanged.',
    ),
    'dedupe-fonts': bilingual(
      locale,
      '兼容副本会按引用频率自动保留一份同名内嵌字体并去重（同时按兼容规则转换 Sketch 无法直接保存的几何），保存前可核对全部兼容性说明。可编辑源文档保持不变。',
      'The compatibility copy keeps one deterministic embedded font per conflicting PostScript name (and converts any unsupported Sketch geometry for compatibility). Review all compatibility notes before saving. Your source document stays unchanged.',
    ),
    bake: bilingual(
      locale,
      '兼容副本可能把圆弧和变换后的图层转换为矢量，让独立描边改用填充轮廓，并隐藏轮廓蒙版自身的样式。外观可能改变，源文档保持不变。',
      'The copy can convert arcs and transformed layers to paths, fit separate strokes to fill outlines and hide outline mask styles. Appearance may change. Your source document stays unchanged.',
    ),
  } as const
  const confirms = {
    discard: bilingual(locale, '丢弃后继续导出', 'Discard and continue exporting'),
    'rasterize-png': bilingual(locale, '栅格化并导出 PNG', 'Rasterize and export PNG'),
    'dedupe-fonts': bilingual(locale, '去重字体并继续导出', 'Deduplicate fonts and continue exporting'),
    bake: bilingual(locale, '烘焙为矢量并继续导出', 'Bake to vectors and continue exporting'),
  } as const
  return {
    title,
    note: notes[fallback],
    confirmLabel: confirms[fallback],
    affectedLayersHeading: bilingual(locale, '受阻图层：', 'Affected layers:'),
    cancelLabel: bilingual(locale, '取消', 'Cancel'),
    exportingLabel: bilingual(locale, '正在导出…', 'Exporting…'),
  }
}
