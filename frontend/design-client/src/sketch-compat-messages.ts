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
