// SKILL.md design skills catalog and safe on-demand loader.
// Adapted from Cookieboty/nomi-ai ExtensionsService Skills pattern (MIT License,
// Copyright (c) 2026 Cookieboty and contributors): only lightweight name +
// description are injected upfront; full Markdown instructions are read on
// demand when invoked via `/skill` or `design_skill_load`.
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { writeFileAtomic } from './atomic-replace.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'
import { hasHostPathOrOsError } from './security.mjs'

const MAX_STATE_BYTES = 256 * 1024
const invalidStateSize = () => Object.assign(new Error('本机技能状态文件超出大小限制，未覆盖现有配置。'), { code: 'SKILL_STATE_CORRUPT' })
const MAX_SKILL_BYTES = 64 * 1024
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const STATE_FILENAME = '.skills-state.json'
const reportDefaultSkillsError = createHostErrorReporter()

function sanitizeFrontmatterValue(raw, maxLen) {
  return String(raw ?? '')
    .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu, ' ')
    .trim()
    .slice(0, maxLen)
}

function parseFrontmatterScalar(raw) {
  const trimmed = String(raw ?? '').trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed === 'string') return parsed
    } catch {}
    return trimmed.slice(1, -1)
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

const SKILL_MESSAGES = Object.freeze({
  en: Object.freeze({
    operationFailed: 'Skill operation failed',
    invalidName: 'Invalid skill name',
    notFound: 'Skill not found',
  }),
  'zh-CN': Object.freeze({
    operationFailed: '技能操作失败',
    invalidName: '技能名称不合法',
    notFound: '未找到技能',
  }),
})

const skillMessages = locale => SKILL_MESSAGES[locale] ?? SKILL_MESSAGES['zh-CN']

const fail = (error, code = error?.code || 'SKILLS', locale = 'zh-CN') => {
  const raw = typeof error?.message === 'string' ? error.message : ''
  const fallback = skillMessages(locale).operationFailed
  const message = !raw || hasHostPathOrOsError(raw) ? fallback : raw.slice(0, 500)
  return {
    status: 'error',
    code: typeof code === 'string' && code ? code : 'SKILLS',
    message,
  }
}

export const BUILTIN_DESIGN_SKILLS = Object.freeze([
  {
    name: 'design-system-audit',
    title: '设计系统一致性审查',
    titleEn: 'Design system consistency audit',
    description: '审查当前页面或选中图层的颜色变量、字体层级、圆角与间距规范，定位硬编码样式并给出可执行替换建议。',
    descriptionEn: 'Audit color variables, type hierarchy, corner radii, and spacing on the current page or selection, find hard-coded styles, and suggest actionable replacements.',
    builtin: true,
    bodyEn: `# Design System Audit

1. Use get_selection or get_metadata to identify the target layers.
2. Read design_variable_list, design_style_list and design_component_list.
3. Inspect get_variable_defs or design_node_get for literal colors and font sizes, spacing or radii outside the 4 or 8 px grid, and contrast below 4.5 to 1 for body text or 3 to 1 for large headings.
4. Group findings by severity with links to layer IDs. Apply changes with design_batch_apply only when the user asks for fixes.`,
    body: `# Design System Audit

1. 先调用 \`get_selection\` 或 \`get_metadata\` 获取目标页面与选中节点结构。
2. 调用 \`design_variable_list\`、\`design_style_list\` 与 \`design_component_list\` 读取现有设计变量、样式与组件库。
3. 对目标节点调用 \`get_variable_defs\` 或 \`design_node_get\`，检查是否存在：
   - 未使用颜色变量 / 文本样式的硬编码色值或字号；
   - 不符合 4px/8px 栅格的间距或圆角；
   - 对比度不足（正文 < 4.5:1，大标题 < 3:1）的文字与背景组合。
4. 按严重程度输出可点击图层 ID 的问题清单；仅在用户明确要求修复时调用 \`design_batch_apply\`。`,
  },
  {
    name: 'landing-page-craft',
    title: '高保真落地页设计搭建',
    titleEn: 'High-fidelity landing page build',
    description: '从零创建结构完整、自动布局规范的现代产品落地页（导航栏、首屏主视觉、核心卖点、数据证明、行动按钮与页脚），并在完成后截图自检。',
    descriptionEn: 'Create a complete, auto-layout modern product landing page from scratch (navigation bar, Hero, key benefits, social proof, CTA, and footer), then check it with a screenshot.',
    builtin: true,
    bodyEn: `# Landing Page Craft

1. Check get_metadata for existing artboards and choose an empty area.
2. Use one design_batch_apply transaction for a 1440 px desktop artboard with vertical auto layout, padding and an 8 px spacing scale.
3. Include navigation, an eyebrow, a 48–64 px heading, supporting text, primary and secondary actions, three feature cards, social proof and a footer. Keep contrast high and corner radii consistent.
4. Inspect get_screenshot and correct overflow, misalignment and uneven spacing.`,
    body: `# Landing Page Craft

1. 先用 \`get_metadata\` 确认当前页面结构与已有画板位置，避免重叠。
2. 优先使用单次 \`design_batch_apply\` 原子创建完整页面骨架：
   - 桌面画板宽 1440px，使用垂直 Auto Layout、合理内边距与 8px 节奏间距；
   - 清晰信息层级：Eyebrow / Hero 标题（48–64px）/ 副标题 / 主次按钮 / 3 列特性卡片 / Footer；
   - 保持高对比度配色与统一圆角体系。
3. 创建完成后，调用 \`get_screenshot\` 检查视觉层次与对齐效果，发现文字溢出或留白失衡时立即微调。`,
  },
  {
    name: 'component-spec',
    title: '组件规范与状态矩阵',
    titleEn: 'Component spec and state matrix',
    description: '为选中组件或交互模块生成默认 / 悬停 / 激活 / 禁用状态变体与尺寸规格标注。',
    descriptionEn: 'Generate Default / Hover / Active / Disabled state variants and size spec annotations for the selected component or interactive module.',
    builtin: true,
    bodyEn: `# Component Spec and Variants

1. Inspect the selection with get_selection and get_design_context.
2. Review size, padding, radii, fills, strokes and typography.
3. Use design_batch_apply to place Default, Hover, Pressed and Disabled variants beside the original. Add measurements and annotations.
4. Prefer the existing semantic tokens returned by design_variable_list.`,
    body: `# Component Spec & Variants

1. 调用 \`get_selection\` 和 \`get_design_context\` 读取当前选中的基础元素。
2. 分析其尺寸、内边距、圆角、填充、描边与文字样式。
3. 在相邻位置通过 \`design_batch_apply\` 构建包含 Default / Hover / Pressed / Disabled 的组件状态矩阵，并添加规范说明标注。
4. 如项目已有 \`design_variable_list\`，优先绑定现有语义 Token。`,
  },
  {
    name: 'accessibility-contrast',
    title: '无障碍对比度与可读性检查',
    titleEn: 'Accessibility contrast and readability audit',
    description: '检查选中区域或整页的 WCAG AA/AAA 对比度、最小字号、触控点击热区尺寸，并可一键修复。',
    descriptionEn: 'Check WCAG AA/AAA contrast, minimum font size, and touch target sizes on the selection or full page, with one-click fixes.',
    builtin: true,
    bodyEn: `# Accessibility and Contrast Audit

1. Inspect get_selection or use get_metadata and design_node_find for the page.
2. Review type size, line height and contrast. Aim for at least 14 px body text, 12 px supporting text and 4.5 to 1 contrast for body copy.
3. Check touch targets for at least 44 by 44 px on mobile and controls for at least 28 px height on desktop.
4. Report layer names, IDs and suggested replacement colors.`,
    body: `# Accessibility & Contrast Audit

1. 读取当前选中节点（\`get_selection\`）或目标页图层（\`get_metadata\` + \`design_node_find\`）。
2. 检查每个文本节点的字号（正文建议 >= 14px，辅助说明 >= 12px）、行高与前景/背景对比度（WCAG AA >= 4.5:1）。
3. 检查按钮与可交互控件尺寸（移动端 >= 44×44px，桌面端 >= 28px 高）。
4. 输出结构化诊断报告，包含具体图层名、节点 ID 与推荐替换色值。`,
  },
  {
    name: 'figma-mcp-workflow',
    title: 'MCP 多步读改验工作流',
    titleEn: 'MCP read-edit-verify workflow',
    description: '标准读-改-截图验证闭环：先读取真实画布与变量，再用批量操作原子写入，最后截图复核质量。',
    descriptionEn: 'A standard read-edit-screenshot verification loop: read the real canvas and variables first, write atomically with batch operations, then verify the result with a screenshot.',
    builtin: true,
    bodyEn: `# Read, Edit and Verify

1. Read the latest IDs and attributes with get_selection, get_metadata or design_node_get. Never guess IDs.
2. Use one design_batch_apply transaction for related edits so they share one undo step and revision check.
3. After visual changes, inspect get_screenshot and report the result.`,
    body: `# Read → Edit → Verify MCP Workflow

1. **Read**: 永远先通过 \`get_selection\` / \`get_metadata\` / \`design_node_get\` 读取最新节点 ID 与真实属性，切勿猜测节点 ID。
2. **Edit**: 将多项关联修改合并为一次 \`design_batch_apply\`，保证单步 Undo 与乐观锁 revision 一致性。
3. **Verify**: 修改视觉布局或配色后，调用 \`get_screenshot\` 复核渲染效果并汇报给用户。`,
  },
])

export function parseSkillMarkdown(raw, fallbackName = '') {
  const text = String(raw || '').replace(/^\uFEFF/, '')
  let name = fallbackName
  let title = ''
  let description = ''
  let body = text.trim()

  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (fm) {
    const header = fm[1]
    body = fm[2].trim()
    for (const line of header.split(/\r?\n/)) {
      const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
      if (!m) continue
      const key = m[1].toLowerCase()
      const val = parseFrontmatterScalar(m[2])
      if (key === 'name' && val) name = val
      else if (key === 'title' && val) title = val
      else if (key === 'description' && val) description = val
    }
  }
  if (!description) {
    const firstLine = body.split(/\r?\n/).find(l => l.trim() && !l.trim().startsWith('#')) || ''
    description = firstLine.trim().slice(0, 160)
  }
  name = sanitizeFrontmatterValue(name, 48) || sanitizeFrontmatterValue(fallbackName, 48)
  return {
    name, title: sanitizeFrontmatterValue(title, 80) || name,
    description: sanitizeFrontmatterValue(description, 240), body,
  }
}

function resolveSkillsLocale(configured, requested) {
  const raw = typeof configured === 'function' ? configured() : configured
  const locale = raw !== undefined && raw !== null ? raw : requested
  return locale === 'en' ? 'en' : 'zh-CN'
}

function presentBuiltinSkill(skill, locale) {
  if (!skill.builtin || locale !== 'en') return skill
  return {
    ...skill,
    title: skill.titleEn || skill.title,
    description: skill.descriptionEn || skill.description,
    body: skill.bodyEn ?? skill.body,
  }
}

export function createDesignSkillsHost({ skillsDir, locale, reportError = reportDefaultSkillsError } = {}) {
  const rootDir = () => typeof skillsDir === 'function' ? skillsDir() : skillsDir
  const currentLocale = requested => resolveSkillsLocale(locale, requested)
  const stateFilePath = () => {
    const dir = rootDir()
    return dir ? path.join(dir, STATE_FILENAME) : ''
  }
  const reportSkillsError = operation => {
    try { reportError(operation) } catch (failure) { void failure }
  }
  let disabledSet = null
  let disabledKey = null
  let tail = Promise.resolve()
  const enqueue = task => {
    const run = tail.then(task, task)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  async function loadDisabledSet() {
    const file = stateFilePath()
    const key = file || ''
    if (!file && disabledSet && disabledKey === key) return disabledSet
    if (!file) {
      disabledSet = new Set()
      disabledKey = key
      return disabledSet
    }
    const meta = await lstat(file).catch(err => (err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? null : Promise.reject(err)))
    if (!meta) {
      disabledSet = new Set()
      disabledKey = key
      return disabledSet
    }
    if (meta.isSymbolicLink() || !meta.isFile()) {
      throw Object.assign(new Error('技能状态文件不是普通文件'), { code: 'SKILL_UNSAFE_PATH' })
    }
    if (meta.size > MAX_STATE_BYTES) throw invalidStateSize()
    const root = await realpath(path.dirname(file))
    const canonical = path.join(root, STATE_FILENAME)
    const unsafe = () => Object.assign(new Error('技能状态文件路径无效'), { code: 'SKILL_UNSAFE_PATH' })
    if (await realpath(file) !== canonical) throw unsafe()
    const handle = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    let raw
    try {
      const current = await handle.stat()
      if (!current.isFile() || current.dev !== meta.dev || current.ino !== meta.ino) throw unsafe()
      if (current.size > MAX_STATE_BYTES) throw invalidStateSize()
      // A concurrent append cannot make this read allocate beyond the cap.
      const data = Buffer.alloc(current.size + 1)
      let used = 0
      while (used < data.length) {
        const { bytesRead } = await handle.read(data, used, data.length - used, used)
        if (!bytesRead) break
        used += bytesRead
      }
      if (used !== current.size) throw unsafe()
      raw = data.toString('utf8', 0, used)
    } finally { await handle.close() }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw Object.assign(new Error('本机技能状态文件已损坏，未覆盖现有配置。'), { code: 'SKILL_STATE_CORRUPT' })
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        !Array.isArray(parsed.disabled) || !parsed.disabled.every(name => typeof name === 'string' && SLUG_RE.test(name))) {
      throw Object.assign(new Error('本机技能状态文件格式无效，未覆盖现有配置。'), { code: 'SKILL_STATE_CORRUPT' })
    }
    disabledSet = new Set(parsed.disabled)
    disabledKey = key
    return disabledSet
  }

  async function persistDisabledSet(nextSet) {
    const file = stateFilePath()
    if (file) {
      const raw = JSON.stringify({ disabled: [...nextSet].sort() }, null, 2)
      if (Buffer.byteLength(raw) > MAX_STATE_BYTES) throw invalidStateSize()
      await writeFileAtomic(file, raw, { mode: 0o600 })
    }
    disabledSet = nextSet
    disabledKey = file || ''
  }

  async function scanUserSkills() {
    const dir = rootDir()
    if (!dir) return []
    const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
      if (error?.code !== 'ENOENT') reportSkillsError('skills-scan')
      return []
    })
    const realRoot = await realpath(dir).catch(error => {
      if (error?.code !== 'ENOENT') reportSkillsError('skills-scan')
      return ''
    })
    if (!realRoot) return []
    const out = []
    for (const ent of entries) {
      if (!ent.isDirectory() || !SLUG_RE.test(ent.name)) continue
      if (BUILTIN_DESIGN_SKILLS.some(s => s.name === ent.name)) continue
      const skillFile = path.join(dir, ent.name, 'SKILL.md')
      const stat = await lstat(skillFile).catch(() => null)
      if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_SKILL_BYTES) continue
      const realFile = await realpath(skillFile).catch(() => '')
      if (!realFile || !realFile.startsWith(realRoot + path.sep)) continue
      const raw = await readFile(realFile, 'utf8').catch(() => '')
      if (!raw.trim()) continue
      const parsed = parseSkillMarkdown(raw, ent.name)
      out.push({
        name: ent.name,
        title: parsed.title,
        description: parsed.description,
        body: parsed.body,
        builtin: false,
      })
    }
    return out
  }

  async function allSkills() {
    const userSkills = await scanUserSkills()
    const byName = new Map()
    for (const s of BUILTIN_DESIGN_SKILLS) byName.set(s.name, s)
    for (const s of userSkills) {
      if (!byName.has(s.name)) byName.set(s.name, s)
    }
    return [...byName.values()]
  }

  return {
    async list(value) {
      try {
        const disabled = await loadDisabledSet()
        const list = await allSkills()
        const shownLocale = currentLocale(value?.locale)
        return {
          status: 'ok',
          skills: list.map(s => {
            const shown = presentBuiltinSkill(s, shownLocale)
            return {
              name: shown.name,
              title: shown.title,
              description: shown.description,
              builtin: shown.builtin,
              enabled: !disabled.has(shown.name),
            }
          }),
        }
      } catch (err) {
        return fail(err)
      }
    },

    async load(value) {
      const shownLocale = currentLocale(value?.locale)
      const messages = skillMessages(shownLocale)
      try {
        const name = String(value?.name || '').trim().toLowerCase()
        if (!SLUG_RE.test(name)) {
          return fail(new Error(messages.invalidName), 'INVALID_SKILL_NAME', shownLocale)
        }
        const list = await allSkills()
        const disabled = await loadDisabledSet()
        const found = list.find(s => s.name === name)
        if (!found) {
          return fail(new Error(messages.notFound), 'SKILL_NOT_FOUND', shownLocale)
        }
        const shown = presentBuiltinSkill(found, shownLocale)
        return {
          status: 'ok',
          skill: {
            name: shown.name,
            title: shown.title,
            description: shown.description,
            builtin: shown.builtin,
            enabled: !disabled.has(shown.name),
            body: disabled.has(shown.name) ? '' : shown.body,
          },
        }
      } catch (err) {
        return fail(err, undefined, shownLocale)
      }
    },

    async save(value) {
      return enqueue(async () => {
        try {
          const dir = rootDir()
          if (!dir) return fail(new Error('未配置技能存储目录'), 'SKILLS_NO_DIR')
          const slug = String(value?.name || '').trim().toLowerCase()
          if (!SLUG_RE.test(slug)) {
            return fail(new Error('技能名称仅支持小写字母、数字、- 和 _（1–48 字符）'), 'SKILL_INVALID')
          }
          if (BUILTIN_DESIGN_SKILLS.some(s => s.name === slug)) {
            return fail(new Error('内置设计技能不可覆盖，请使用新的自定义技能标识'), 'SKILL_BUILTIN')
          }
          const title = sanitizeFrontmatterValue(value?.title, 80) || slug
          const description = sanitizeFrontmatterValue(value?.description, 240)
          const body = String(value?.body || '').trim()
          const content = `---\nname: ${JSON.stringify(slug)}\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`
          if (!body || Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) {
            return fail(new Error('技能内容不能为空且含头部信息总大小不超过 64 KiB'), 'SKILL_INVALID')
          }
          await mkdir(dir, { recursive: true })
          const realRoot = await realpath(dir)
          const targetDir = path.join(realRoot, slug)
          const dirStat = await lstat(targetDir).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
          if (dirStat) {
            if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
              return fail(new Error('技能目录不安全，拒绝写入'), 'SKILL_UNSAFE_PATH')
            }
          } else {
            await mkdir(targetDir)
          }
          const realTargetDir = await realpath(targetDir)
          if (!realTargetDir.startsWith(realRoot + path.sep)) {
            return fail(new Error('技能目录超出允许范围，拒绝写入'), 'SKILL_UNSAFE_PATH')
          }
          const skillFile = path.join(realTargetDir, 'SKILL.md')
          const fileStat = await lstat(skillFile).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
          if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) {
            return fail(new Error('技能文件是符号链接或非普通文件，拒绝覆写'), 'SKILL_UNSAFE_PATH')
          }
          await writeFileAtomic(skillFile, content, { mode: 0o600 })
          return { status: 'ok', name: slug }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async remove(value) {
      return enqueue(async () => {
        try {
          const dir = rootDir()
          const slug = String(value?.name || '').trim().toLowerCase()
          if (!SLUG_RE.test(slug)) return fail(new Error('技能名称不合法'), 'SKILL_INVALID')
          if (BUILTIN_DESIGN_SKILLS.some(s => s.name === slug)) {
            return fail(new Error('内置设计技能不可删除，可关闭启用开关'), 'SKILL_BUILTIN')
          }
          if (!dir) return fail(new Error('未配置技能存储目录'), 'SKILLS_NO_DIR')
          const child = path.join(dir, slug)
          const entry = await lstat(child).catch(err => err?.code === 'ENOENT' ? null : Promise.reject(err))
          if (!entry) return fail(new Error('未找到技能'), 'SKILL_NOT_FOUND')
          const root = await realpath(dir)
          const target = path.join(root, slug)
          if (entry.isSymbolicLink() || !entry.isDirectory() || await realpath(child) !== target)
            return fail(new Error('技能目录不安全，拒绝删除'), 'SKILL_UNSAFE_PATH')
          const file = await lstat(path.join(target, 'SKILL.md')).catch(err => err?.code === 'ENOENT' ? null : Promise.reject(err))
          if (!file || file.isSymbolicLink() || !file.isFile())
            return fail(new Error('技能文件不安全，拒绝删除'), 'SKILL_UNSAFE_PATH')
          // Read and update disabled state BEFORE deleting the skill directory:
          // a corrupt state file must fail closed without destroying the skill,
          // and a state write failure must not leave a half-removed skill.
          const disabled = await loadDisabledSet()
          const hadDisabled = disabled.has(slug)
          if (hadDisabled) {
            const nextSet = new Set(disabled)
            nextSet.delete(slug)
            await persistDisabledSet(nextSet)
          }
          try {
            const check = await lstat(target)
            if (!check.isDirectory() || check.dev !== entry.dev || check.ino !== entry.ino || await realpath(target) !== target)
              throw Object.assign(new Error('技能目录已更改，拒绝删除'), { code: 'SKILL_UNSAFE_PATH' })
            await rm(target, { recursive: true })
          } catch (error) {
            if (hadDisabled) {
              try { await persistDisabledSet(disabled) } catch { reportSkillsError('skills-remove') }
            }
            throw error
          }
          return { status: 'ok' }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async toggle(value) {
      return enqueue(async () => {
        try {
          const name = String(value?.name || '').trim().toLowerCase()
          if (!SLUG_RE.test(name)) return fail(new Error('技能名称不合法'), 'SKILL_INVALID')
          if (!(await allSkills()).some(skill => skill.name === name))
            return fail(new Error('未找到技能'), 'SKILL_NOT_FOUND')
          const enabled = value?.enabled
          if (typeof enabled !== 'boolean') return fail(new Error('技能启用状态不合法'), 'SKILL_INVALID')
          const disabled = await loadDisabledSet()
          const nextSet = new Set(disabled)
          if (enabled) nextSet.delete(name)
          else nextSet.add(name)
          await persistDisabledSet(nextSet)
          return { status: 'ok', name, enabled }
        } catch (err) {
          return fail(err)
        }
      })
    },
  }
}
