import type { InterfaceLocale } from '../interface-preference'
import type { PermissionMode } from './slash-commands'

export type AgentSystemCard = {
  title: string
  subtitle?: string
  metrics?: Array<{ label: string; value: string }>
  items?: Array<{ label: string; badge?: string; detail?: string }>
}

export type McpServerSummary = {
  name: string
  connected: boolean
  tools: readonly unknown[]
  trustLevel: string
}

export type McpStatusInput = {
  activeToolCount: number
  totalToolCount: number
  designApiCount: number
  unlockedGroups: readonly string[]
  externalServers: readonly McpServerSummary[]
  sketchMode: boolean
}

type PermissionModeText = { label: string; description: string }

const PERMISSION_MODE_COPY: Record<InterfaceLocale, Record<PermissionMode, PermissionModeText>> = {
  'zh-CN': {
    plan: { label: '规划', description: '仅读取分析，不修改画布' },
    ask: { label: '确认', description: '读取自动执行，写入前弹窗确认' },
    auto: { label: '自动', description: '自动读写画布（支持单步撤销）' },
  },
  en: {
    plan: { label: 'Plan', description: 'Read and analyze only; no canvas edits' },
    ask: { label: 'Ask', description: 'Auto-read; confirm before canvas writes' },
    auto: { label: 'Auto', description: 'Auto read/write canvas with single-step undo' },
  },
}

export function permissionModeCopy(mode: PermissionMode, locale: InterfaceLocale): PermissionModeText {
  return PERMISSION_MODE_COPY[locale][mode]
}

const PERMISSION_CARD_COPY: Record<InterfaceLocale, {
  switchedTitle: (label: string) => string
  currentTitle: (label: string) => string
  currentBadge: string
}> = {
  'zh-CN': {
    switchedTitle: label => `权限模式已切换为：${label}`,
    currentTitle: label => `当前权限模式：${label}`,
    currentBadge: '当前',
  },
  en: {
    switchedTitle: label => `Permission mode switched to: ${label}`,
    currentTitle: label => `Current permission mode: ${label}`,
    currentBadge: 'Current',
  },
}

export function permissionModeSwitchedCard(mode: PermissionMode, locale: InterfaceLocale): AgentSystemCard {
  const text = permissionModeCopy(mode, locale)
  return {
    title: PERMISSION_CARD_COPY[locale].switchedTitle(text.label),
    subtitle: text.description,
  }
}

export function permissionModeCurrentCard(current: PermissionMode, locale: InterfaceLocale): AgentSystemCard {
  const card = PERMISSION_CARD_COPY[locale]
  return {
    title: card.currentTitle(permissionModeCopy(current, locale).label),
    items: (['plan', 'ask', 'auto'] as PermissionMode[]).map(mode => ({
      label: `/mode ${mode}`,
      badge: mode === current ? card.currentBadge : undefined,
      detail: permissionModeCopy(mode, locale).description,
    })),
  }
}

const MCP_CARD_BUILDERS: Record<InterfaceLocale, (input: McpStatusInput) => AgentSystemCard> = {
  'zh-CN': input => {
    const connectedCount = input.externalServers.filter(server => server.connected).length
    return {
      title: 'MCP 工具与服务器状态',
      metrics: [
        { label: '已激活工具（按需门控）', value: `${input.activeToolCount} / ${input.totalToolCount}` },
        { label: '内置 Design API', value: `${input.designApiCount} 项` },
        { label: '已解锁工具组', value: [...input.unlockedGroups].join(', ') },
        { label: '外部 MCP 服务器', value: `${connectedCount} / ${input.externalServers.length} 已连接` },
      ],
      items: [
        input.sketchMode
          ? {
              label: 'futureox-sketch-mcp',
              badge: '内置 Sketch 2026 工具',
              detail: '画框 · 图形 · 分区 · 层叠 · 组件 · 颜色变量 · layer:<ID>',
            }
          : {
              label: 'futureox-figma-mcp',
              badge: '内置只读/截图/审计',
              detail: 'get_selection · get_metadata · get_screenshot · design_parallel_audit · design_task_plan',
            },
        {
          label: 'futureox-design',
          badge: `${input.designApiCount} Ops`,
          detail: 'design_batch_apply · design_tool_search 按需解锁全部 Design API',
        },
        {
          label: 'futureox-local-knowledge',
          badge: '记忆与知识库',
          detail: 'design_memory_save · design_memory_search · design_knowledge_search',
        },
        ...input.externalServers.map(server => ({
          label: server.name,
          badge: server.connected ? `已连接 · ${server.tools.length} 工具` : '未连接',
          detail: `信任级别：${server.trustLevel}`,
        })),
      ],
    }
  },
  en: input => {
    const connectedCount = input.externalServers.filter(server => server.connected).length
    return {
      title: 'MCP tools and servers',
      metrics: [
        { label: 'Active tools (gated on demand)', value: `${input.activeToolCount} / ${input.totalToolCount}` },
        { label: 'Built-in Design API', value: `${input.designApiCount} ${input.designApiCount === 1 ? 'API' : 'APIs'}` },
        { label: 'Unlocked tool groups', value: [...input.unlockedGroups].join(', ') },
        { label: 'External MCP servers', value: `${connectedCount} / ${input.externalServers.length} connected` },
      ],
      items: [
        input.sketchMode
          ? {
              label: 'futureox-sketch-mcp',
              badge: 'Built-in Sketch 2026 MCP',
              detail: 'Frame · Graphic · Section · Stack · Component · Color Variable · layer:<ID>',
            }
          : {
              label: 'futureox-figma-mcp',
              badge: 'Built-in read-only / screenshot / audit',
              detail: 'get_selection · get_metadata · get_screenshot · design_parallel_audit · design_task_plan',
            },
        {
          label: 'futureox-design',
          badge: `${input.designApiCount} Ops`,
          detail: 'design_batch_apply · design_tool_search unlocks all Design APIs on demand',
        },
        {
          label: 'futureox-local-knowledge',
          badge: 'Memory & knowledge base',
          detail: 'design_memory_save · design_memory_search · design_knowledge_search',
        },
        ...input.externalServers.map(server => ({
          label: server.name,
          badge: server.connected ? `Connected · ${server.tools.length} ${server.tools.length === 1 ? 'tool' : 'tools'}` : 'Not connected',
          detail: `Trust level: ${server.trustLevel}`,
        })),
      ],
    }
  },
}

export function mcpStatusCard(input: McpStatusInput, locale: InterfaceLocale): AgentSystemCard {
  return MCP_CARD_BUILDERS[locale](input)
}

const PLAN_MODE_PREVIEW_COPY: Record<InterfaceLocale, { header: string; bullet: string }> = {
  'zh-CN': { header: '规划模式（只读，画布没有写入）：', bullet: '· ' },
  en: { header: 'Plan mode (read-only, no canvas changes):', bullet: '· ' },
}

export function planModePreviewText(lines: readonly string[], locale: InterfaceLocale): string {
  const copy = PLAN_MODE_PREVIEW_COPY[locale]
  return `${copy.header}\n${lines.map(line => `${copy.bullet}${line}`).join('\n')}`
}

export type OperationSummaryCopy = {
  unnamedLayer: string
  targetLayer: string
  targetText: string
  sharedStyle: string
  untitled: string
  quote: (name: string) => string
  subject: (names: readonly string[]) => string
  pageCreate: (name: string) => string
  pageSetCurrent: string
  styleKind: (kind: unknown) => string
  styleSet: (subject: string, color: string) => string
  styleCreate: (kind: string, name: string) => string
  styleUpdate: (style: string) => string
  styleDelete: (style: string) => string
  styleApply: (subject: string, style: string) => string
  styleUnapply: (subject: string, field: string) => string
  styleBindVariable: (style: string, path: string) => string
  styleUnbindVariable: (style: string, path: string) => string
  radius: (subject: string, value: string) => string
  fontSize: (subject: string, value: string) => string
  opacity: (subject: string) => string
  property: (subject: string) => string
  moveOrResize: (subject: string) => string
  nodeCreate: (name: string) => string
  textSet: (subject: string, text: string) => string
  moreChanges: (count: number) => string
  fallback: string
}

const OPERATION_SUMMARY_COPY: Record<InterfaceLocale, OperationSummaryCopy> = {
  'zh-CN': {
    unnamedLayer: '图层',
    targetLayer: '目标图层',
    targetText: '目标文字',
    sharedStyle: '共享样式',
    untitled: '未命名',
    quote: name => `「${name}」`,
    subject: names => names.length ? `「${names.slice(0, 3).join('」「')}」` : '',
    pageCreate: name => `新建页面「${name}」`,
    pageSetCurrent: '切换目标页面',
    styleKind: kind => {
      switch (kind) {
        case 'paint': return '颜色'
        case 'text': return '文字'
        case 'effect': return '效果'
        case 'grid': return '布局网格'
        default: return '共享'
      }
    },
    styleSet: (subject, color) => `${subject} 填充${color ? `改为 ${color}` : '调整'}`,
    styleCreate: (kind, name) => `新建${kind}共享样式「${name}」`,
    styleUpdate: style => `更新共享样式${style}`,
    styleDelete: style => `删除共享样式${style}`,
    styleApply: (subject, style) => `${subject} 应用共享样式${style}`,
    styleUnapply: (subject, field) => `${subject} 解除 ${field} 共享样式`,
    styleBindVariable: (style, path) => `为共享样式${style}绑定变量 ${path}`,
    styleUnbindVariable: (style, path) => `解除共享样式${style}的变量 ${path}`,
    radius: (subject, value) => `${subject} 圆角改为 ${value}`,
    fontSize: (subject, value) => `${subject} 字号改为 ${value}`,
    opacity: subject => `${subject} 不透明度调整`,
    property: subject => `${subject} 属性调整`,
    moveOrResize: subject => `${subject} 位置或尺寸调整`,
    nodeCreate: name => `新建图层「${name}」`,
    textSet: (subject, text) => `${subject} 文字改为「${text}」`,
    moreChanges: count => `…另有 ${count} 项改动`,
    fallback: '画布属性调整',
  },
  en: {
    unnamedLayer: 'Layer',
    targetLayer: 'Target layer',
    targetText: 'Target text',
    sharedStyle: 'Shared style',
    untitled: 'Untitled',
    quote: name => `“${name}”`,
    subject: names => names.length ? names.slice(0, 3).map(name => `“${name}”`).join(', ') : '',
    pageCreate: name => `Create page “${name}”`,
    pageSetCurrent: 'Switch target page',
    styleKind: kind => {
      switch (kind) {
        case 'paint': return 'color'
        case 'text': return 'text'
        case 'effect': return 'effect'
        case 'grid': return 'layout grid'
        default: return 'shared'
      }
    },
    styleSet: (subject, color) => `${subject} fill ${color ? `set to ${color}` : 'adjusted'}`,
    styleCreate: (kind, name) => `Create ${kind} shared style “${name}”`,
    styleUpdate: style => `Update shared style ${style}`,
    styleDelete: style => `Delete shared style ${style}`,
    styleApply: (subject, style) => `${subject} apply shared style ${style}`,
    styleUnapply: (subject, field) => `${subject} detach shared style from ${field}`,
    styleBindVariable: (style, path) => `Bind variable ${path} to shared style ${style}`,
    styleUnbindVariable: (style, path) => `Unbind variable ${path} from shared style ${style}`,
    radius: (subject, value) => `${subject} corner radius set to ${value}`,
    fontSize: (subject, value) => `${subject} font size set to ${value}`,
    opacity: subject => `${subject} opacity adjusted`,
    property: subject => `${subject} properties adjusted`,
    moveOrResize: subject => `${subject} position or size adjusted`,
    nodeCreate: name => `Create layer “${name}”`,
    textSet: (subject, text) => `${subject} text set to “${text}”`,
    moreChanges: count => `…and ${count} more ${count === 1 ? 'change' : 'changes'}`,
    fallback: 'Canvas property adjustments',
  },
}

export function operationSummaryCopy(locale: InterfaceLocale): OperationSummaryCopy {
  return OPERATION_SUMMARY_COPY[locale]
}

type SelectionCopy = {
  separator: string
  selection: (names: readonly string[], total: number) => string
  noSelection: (pageName: string | undefined) => string
  queued: (names: readonly string[]) => string
}

const SELECTION_COPY: Record<InterfaceLocale, SelectionCopy> = {
  'zh-CN': {
    separator: '、',
    selection: (names, total) => `当前选区：${names.slice(0, 3).join('、')}${total > 3 ? ` 等 ${total} 个图层` : ''}；发送时会附带图层上下文，× 可仅从本次提示移除。`,
    noSelection: pageName => `未选择图层，将使用当前页${pageName ? `「${pageName}」` : ''}作为上下文。`,
    queued: names => `${names.slice(0, 2).join('、')}${names.length > 2 ? ` +${names.length - 2}` : ''}`,
  },
  en: {
    separator: ', ',
    selection: (names, total) => `Selection: ${names.slice(0, 3).join(', ')}${total > 3 ? ` +${total - 3}` : ''} — included as context when you send; × removes it from this prompt only.`,
    noSelection: pageName => `No layer selected — questions use the current page${pageName ? ` “${pageName}”` : ''}.`,
    queued: names => `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}`,
  },
}

export function selectionListSeparator(locale: InterfaceLocale): string {
  return SELECTION_COPY[locale].separator
}

export function selectionContextText(
  names: readonly string[],
  total: number,
  pageName: string | undefined,
  locale: InterfaceLocale,
): string {
  const copy = SELECTION_COPY[locale]
  return total > 0 ? copy.selection(names, total) : copy.noSelection(pageName)
}

export function queuedSelectionLabel(names: readonly string[], locale: InterfaceLocale): string {
  return SELECTION_COPY[locale].queued(names)
}

const RUNTIME_EXACT_EN = new Map<string, string>([
  ['一键出图：在当前文档新建一页可编辑画板，而不是一张位图。结构对齐常见 Figma/Sketch 模板页：导航、标题、副标题、三个卖点、行动按钮、页脚。颜色用文档强调色 #3459d4，暖色需求改用暖棕。文字必须来自用户原话，不要另造品牌。坐标是父级文档单位，8 的倍数。一次 batch.apply。', 'Generate page: create an editable artboard on a new page in this document instead of a bitmap. Match a common Figma/Sketch template page: nav, title, subtitle, three points, call to action and footer. Use the document accent #3459d4, or warm brown for warm requests. Text must come from the user words; do not invent a brand. Coordinates use parent document units in multiples of 8. Apply one batch.apply.'],
  ['细节调整：默认只改对话指定的目标页（悬停或当前页）。用户点名了另一页的名称时，改那一页，并在回复里说明。改文字和圆角时带上请求时看到的原值，不重建整页。标题不在这次有限上下文里就说明被省略，不要改没提到的圆角。', 'Refine: by default edit only the target page named in the chat (hovered or current page). If the user names another page, edit that page and say so in the reply. For text and corner radius edits, include the original value seen in the request and do not rebuild the whole page. If a title was omitted from the limited context, say it was omitted and do not edit an unmentioned corner radius.'],
  ['布局：只动目标页已有图层的位置，让标题、副标题和卖点保持左对齐和 8px 节奏。不新增页面。', 'Layout: move only existing layers on the target page so the title, subtitle and points stay left-aligned on an 8px rhythm. Do not add a page.'],
  ['样式：只改目标页画板和按钮的填充、圆角。主色默认 #3459d4。用户给出的颜色词或 #hex 优先。不改文案，除非同一句对话也要求改字。', 'Style: change only fills and corner radii on the target page frame and buttons. The default accent is #3459d4. Prefer a color word or #hex from the user. Do not change copy unless the same message also asks for text edits.'],
  ['评论：读目标页上真实的标题和卖点，指出一个具体问题（层级、对比或句子是否没说完）。不要声称看过像素。用户没要求修改时不要写入。', 'Critique: read the real title and points on the target page and point out one concrete issue (hierarchy, contrast, or an unfinished sentence). Do not claim to have seen pixels. Do not write unless the user asked for changes.'],
  ['再来一版：再生成一页，标题保留，副标题或卖点换成对话里的新要求。旧页留在文档里。', 'Another version: generate another page, keep the title, and replace the subtitle or points with the new request from the chat. Keep the old page in the document.'],
])

const RUNTIME_LINE_PATTERNS: ReadonlyArray<{ pattern: RegExp; format: (groups: string[]) => string }> = [
  { pattern: /^规划模式（只读，画布没有写入）：$/, format: () => 'Plan mode (read-only, no canvas changes):' },
  { pattern: /^正在修改「([^」]+)」：(.+)$/, format: ([name, notes]) => `Editing “${name}”: ${translateRuntimeNotes(notes)}` },
  { pattern: /^「([^」]+)」：(.+)$/, format: ([name, notes]) => `“${name}”: ${translateRuntimeNotes(notes)}` },
  { pattern: /^「([^」]+)」上没有可改的标题或画板。$/, format: ([name]) => `“${name}” has no editable title or frame.` },
  { pattern: /^已生成页面「(.+)」。$/, format: ([name]) => `Generated page “${name}”.` },
  { pattern: /^这一轮没有新的画布改动。$/, format: () => 'No new canvas changes in this turn.' },
  { pattern: /^按对话里选中的技能执行。$/, format: () => 'Running the selected skills for this turn.' },
  { pattern: /^页面 (\d+) 个，目标页文字：(.+)$/, format: ([count, text]) => `${count} ${count === '1' ? 'page' : 'pages'}; target page text: ${text.replace(/（空）/g, '(empty)')}` },
  { pattern: /^这一页还没有文字。生成一页之后再评价。$/, format: () => 'This page has no text yet. Generate a page before critiquing it.' },
  { pattern: /^读到「(.+)」。要改的话直接说改哪一句。$/, format: ([text]) => `Read “${text}”. Tell me which line to change.` },
  {
    pattern: /^「([^」]+)」里有多个同名图层 (.+)，无法确认要改哪一个。请改用图层引用（layer:<ID>）或先在画布选中目标图层。这次没有写入画布。$/,
    format: ([page, names]) => `“${page}” has multiple layers named ${names}, so the target is ambiguous. Use a layer reference (layer:<ID>) or select the target layer on the canvas first. No canvas changes were made.`,
  },
  {
    pattern: /^引用的图层 (.+) 不在「([^」]+)」这次送出的有限上下文里，无法确认目标。请先在画布选中该图层或重新引用。这次没有写入画布。$/,
    format: ([id, page]) => `Referenced layer ${id} is not in the limited context sent for “${page}”, so the target cannot be confirmed. Select that layer on the canvas or reference it again. No canvas changes were made.`,
  },
  {
    pattern: /^「([^」]+)」的标题没有进入这次有限上下文，所以没有修改。(.*)$/,
    format: ([page, omitted]) => `The title of “${page}” was not included in the limited context, so nothing was changed.${omitted ? ` ${translateOmissionText(omitted)}` : ''}`,
  },
  {
    pattern: /^「([^」]+)」里没有可改的标题，没有改圆角或其他属性。$/,
    format: ([page]) => `“${page}” has no editable title, so its corner radius and other properties were left unchanged.`,
  },
  {
    pattern: /^「([^」]+)」的标题不在这次送出的图层里，没有改圆角或其他属性。(.*)$/,
    format: ([page, omitted]) => `The title of “${page}” was not among the layers sent this time, so its corner radius and other properties were left unchanged.${omitted ? ` ${translateOmissionText(omitted)}` : ''}`,
  },
  { pattern: /^已取消写入，画布保持不变。$/, format: () => 'Write cancelled; the canvas was left unchanged.' },
  { pattern: /^操作没有执行$/, format: () => 'The operation did not run.' },
]

const OMISSION_PATTERNS: ReadonlyArray<{ pattern: RegExp; format: (groups: string[]) => string }> = [
  { pattern: /^目标页还有 (\d+) 个图层没有进入这次上下文（上限 (\d+)）。$/, format: ([count, limit]) => `The target page has ${count} more layers outside this context (limit ${limit}).` },
  { pattern: /^目标页的标题没有全部进入这次上下文。被省略不等于页面里没有标题。$/, format: () => 'Not all titles on the target page fit into this context. Omitted does not mean the page has no title.' },
]

function translateOmissionText(source: string): string {
  const parts = source.trim().split(/(?<=。)\s*/).filter(Boolean)
  return parts.map(part => {
    for (const { pattern, format } of OMISSION_PATTERNS) {
      const match = pattern.exec(part)
      if (match) return format(match.slice(1))
    }
    return part
  }).join(' ')
}

function translateRuntimeNote(source: string): string | null {
  const note = source.trim()
  const patterns: ReadonlyArray<{ pattern: RegExp; format: (groups: string[]) => string }> = [
    { pattern: /^标题改为「(.*)」$/, format: ([text]) => `Title set to “${text}”` },
    { pattern: /^「([^」]+)」\s*填充(?:改为\s*(.+)|调整)$/, format: ([name, color]) => color ? `“${name}” fill set to ${color}` : `“${name}” fill adjusted` },
    { pattern: /^「([^」]+)」\s*圆角改为\s*(.+)$/, format: ([name, radius]) => `“${name}” corner radius set to ${radius}` },
    { pattern: /^「([^」]+)」\s*字号改为\s*(.+)$/, format: ([name, size]) => `“${name}” font size set to ${size}` },
    { pattern: /^「([^」]+)」\s*不透明度调整$/, format: ([name]) => `“${name}” opacity adjusted` },
    { pattern: /^「([^」]+)」\s*属性调整$/, format: ([name]) => `“${name}” properties adjusted` },
    { pattern: /^「([^」]+)」\s*位置或尺寸调整$/, format: ([name]) => `“${name}” position or size adjusted` },
    { pattern: /^「([^」]+)」\s*文字改为「(.*)」$/, format: ([name, text]) => `“${name}” text set to “${text}”` },
    { pattern: /^已按 8px 节奏调整文字位置$/, format: () => 'Adjusted text positions to the 8px grid' },
    { pattern: /^没有更具体的句子，先把标题字号调到 (.+)$/, format: ([size]) => `No more specific instruction; set the title font size to ${size} first` },
    { pattern: /^没有更具体的句子，先把画板圆角调到 (.+)$/, format: ([radius]) => `No more specific instruction; set the frame corner radius to ${radius} first` },
    { pattern: /^新建页面「(.+)」$/, format: ([name]) => `Create page “${name}”` },
    { pattern: /^新建(颜色|文字|效果|布局网格|共享)共享样式「(.+)」$/, format: ([kind, name]) => `Create ${translateStyleKind(kind)} shared style “${name}”` },
    { pattern: /^更新共享样式「(.+)」$/, format: ([name]) => `Update shared style “${name}”` },
    { pattern: /^删除共享样式「(.+)」$/, format: ([name]) => `Delete shared style “${name}”` },
    { pattern: /^新建图层「(.+)」$/, format: ([name]) => `Create layer “${name}”` },
  ]
  for (const { pattern, format } of patterns) {
    const match = pattern.exec(note)
    if (match) return format(match.slice(1))
  }
  return null
}

function translateStyleKind(kind: string): string {
  switch (kind) {
    case '颜色': return 'color'
    case '文字': return 'text'
    case '效果': return 'effect'
    case '布局网格': return 'layout grid'
    default: return 'shared'
  }
}

function splitRuntimeNotes(source: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0
  for (const char of source) {
    if (char === '「' || char === '“') depth += 1
    else if (char === '」' || char === '”') depth = Math.max(0, depth - 1)
    if (char === '，' && depth === 0) {
      if (current.trim()) parts.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function translateRuntimeNotes(source: string): string {
  const direct = translateRuntimeNote(source)
  if (direct !== null) return direct
  return splitRuntimeNotes(source).map(part => translateRuntimeNote(part) ?? part).join(', ')
}

function translateRuntimeLine(line: string): string {
  const bullet = /^(\s*(?:·|[-*])\s*)(.*)$/.exec(line)
  if (bullet) {
    const body = bullet[2]
    const translatedBullet = translateRuntimeNote(body) ?? translateRuntimeLineBody(body)
    return `${bullet[1]}${translatedBullet}`
  }
  return translateRuntimeLineBody(line)
}

function translateRuntimeLineBody(line: string): string {
  const exact = RUNTIME_EXACT_EN.get(line.trim())
  if (exact !== undefined) return exact
  const note = translateRuntimeNote(line)
  if (note !== null) return note
  for (const { pattern, format } of RUNTIME_LINE_PATTERNS) {
    const match = pattern.exec(line)
    if (match) return format(match.slice(1))
  }
  return line
}

/** Display-only translation of known Chinese local-rule runtime summaries. Authored layer names stay inside quotes. */
export function translateAgentRuntimeText(source: string, locale: InterfaceLocale): string {
  if (locale !== 'en' || !source) return source
  if (!/[\u3400-\u9fff]/.test(source)) return source
  return source.split('\n').map(line => translateRuntimeLine(line)).join('\n')
}
