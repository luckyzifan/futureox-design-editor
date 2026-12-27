import { ensureExportExtension, filename } from './export-names'
import { blankForLocale, defaultSizing, defaultTextStyle, MAX_TEXT_CODE_UNITS, node, paint, type DesignDocument, type DesignNode, type Point } from './model'
import type { InterfaceLocale } from './interface-preference'

export const MAX_SPECIFICATION_NAME_LENGTH = 200

const specificationTooLongPattern = {
  en: (limit: string) => `Markdown must fit in a ${limit}-character text layer.`,
  'zh-CN': (limit: string) => `Markdown 需要放入最多 ${limit} 字符的文本图层。`,
} as const

function tooLongText(locale: InterfaceLocale): string {
  return specificationTooLongPattern[locale](MAX_TEXT_CODE_UNITS.toLocaleString('en-US'))
}

export const specificationText = {
  en: {
    untitled: 'Untitled specification', create: 'New specification', insert: 'Insert specification',
    edit: 'Edit specification', name: 'Name', source: 'Markdown', preview: 'Preview',
    save: 'Save', cancel: 'Cancel', export: 'Export Markdown',
    stale: 'The specification changed while you were editing. Your draft is still available to export.',
    get tooLong() { return tooLongText('en') },
    nameTooLong: 'Name must be at most 200 characters.',
    missingLayer: 'Layer not found or removed.',
    discardTitle: 'Discard unsaved specification changes',
    discardPrompt: 'You have unsaved changes. Discard them and close?',
    keepEditing: 'Keep editing',
    discard: 'Discard changes',
    readOnly: 'This document is read-only. You can review or export this specification, but changes cannot be saved.',
    protectedPage: 'Specifications on protected external library or system pages cannot be modified or inserted.',
    locked: 'This specification layer or an ancestor is locked. Unlock it before saving changes.',
  },
  'zh-CN': {
    untitled: '未命名规格文档', create: '新建规格文档', insert: '插入规格文档',
    edit: '编辑规格文档', name: '名称', source: 'Markdown', preview: '预览',
    save: '保存', cancel: '取消', export: '导出 Markdown',
    stale: '规格文档在编辑期间发生变化，仍可导出当前草稿。',
    get tooLong() { return tooLongText('zh-CN') },
    nameTooLong: '名称最多 200 个字符。',
    missingLayer: '图层不存在或已移除。',
    discardTitle: '放弃未保存的规格文档更改',
    discardPrompt: '当前有未保存的 Markdown 内容，确定放弃更改并关闭吗？',
    keepEditing: '继续编辑',
    discard: '放弃更改',
    readOnly: '当前文档为只读，仅可查看或导出规格文档，无法修改或保存。',
    protectedPage: '受保护的外部组件库或系统页面中的规格文档不可插入或修改。',
    locked: '当前规格文档图层或其父级已锁定，请先解锁后再修改或保存。',
  },
} as const

/** Export a specification's Markdown with exactly one canonical `.md` suffix. */
export function specificationMarkdownFileName(name: string, untitled: string): string {
  return ensureExportExtension(filename(name.trim() || untitled), 'md')
}

export function isSpecification(node: DesignNode | undefined): node is DesignNode & { kind: 'text'; board: { kind: 'spec' } } {
  return node?.kind === 'text' && node.board?.kind === 'spec'
}

export function createSpecification(locale: InterfaceLocale, position: Point) {
  const label = specificationText[locale].untitled
  const specification = node('text', position.x, position.y, 500, 304)
  specification.name = label
  specification.board = { kind: 'spec' }
  specification.text = `# ${label}\n`
  specification.fontSize = 17
  specification.textStyle = { ...defaultTextStyle(), wrap: true, lineHeight: 1.5 }
  specification.fills = [paint('#243248')]
  specification.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug' }
  return specification
}

export function createSpecificationDocument(locale: InterfaceLocale): { document: DesignDocument; nodeId: string } {
  const document = blankForLocale(locale, specificationText[locale].untitled)
  const specification = createSpecification(locale, { x: 80, y: 80 })
  document.schemaVersion = 10
  document.nodes[specification.id] = specification
  document.pages[0].children = [specification.id]
  return { document, nodeId: specification.id }
}
