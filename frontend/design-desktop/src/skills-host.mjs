// SKILL.md design skills catalog and safe on-demand loader.
// Adapted from Cookieboty/nomi-ai ExtensionsService Skills pattern (MIT License,
// Copyright (c) 2026 Cookieboty and contributors): only lightweight name +
// description are injected upfront; full Markdown instructions are read on
// demand when invoked via `/skill` or `design_skill_load`.
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const MAX_SKILL_BYTES = 64 * 1024
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/

export const CRAFT_RULE_SLUGS = Object.freeze([
  'typography',
  'color',
  'layout-rhythm',
  'accessibility-baseline',
  'state-coverage',
  'anti-ai-slop',
])

export const CRAFT_SECTIONS = Object.freeze({
  typography: 'Typography: maintain <= 5 type steps (>=1.25x ratio), >=14px body / >=12px caption floors, tight display tracking, tabular numerals.',
  color: 'Color: bind fills/strokes to document color variables when present, keep a 3-tier neutral ladder, and avoid raw #808080 gray over tinted surfaces.',
  'layout-rhythm': 'Layout Rhythm: snap Auto Layout gap/padding/radii to 4px increments and keep inner padding <= outer spacing.',
  'accessibility-baseline': 'Accessibility: enforce WCAG 2.1 AA contrast (>=4.5:1 normal, >=3.0:1 large), >=28px desktop / >=44px mobile hit targets, never color-only status.',
  'state-coverage': 'State Coverage: specify Default/Hover/Pressed/Focus/Disabled plus empty, loading, error, and truncation states.',
  'anti-ai-slop': 'Anti-AI-Slop: avoid generic Tailwind indigo-purple gradients, emoji-as-UI-iconography, and placeholder Lorem Ipsum / Acme copy.',
})

const CRAFT_SLUG_SET = new Set(CRAFT_RULE_SLUGS)

export function resolveCraftSections(slugs) {
  if (!Array.isArray(slugs)) throw new TypeError('craft slugs must be an array')
  const seen = new Set()
  const out = []
  for (const raw of slugs) {
    const slug = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (!CRAFT_SLUG_SET.has(slug)) {
      const err = new Error(`不支持的 Craft 规则分组：${String(raw)}`)
      err.code = 'SKILL_INVALID_CRAFT'
      throw err
    }
    if (seen.has(slug)) continue
    seen.add(slug)
    out.push({ slug, guidance: CRAFT_SECTIONS[slug] })
  }
  return out
}

export function composeCraftPrompt(slugs) {
  const sections = resolveCraftSections(slugs)
  if (sections.length === 0) return ''
  return `## Craft Guidelines\n${sections.map(s => `- [${s.slug}] ${s.guidance}`).join('\n')}`
}

const fail = (error, code = error?.code || 'SKILLS') => ({
  status: 'error',
  code: typeof code === 'string' && code ? code : 'SKILLS',
  message: String(error?.message || '技能操作失败').slice(0, 500),
})

export const BUILTIN_DESIGN_SKILLS = Object.freeze([
  {
    name: 'design-system-audit',
    title: '设计系统一致性审查',
    description: '审查当前页面或选中图层的颜色变量、字体层级、圆角与间距规范，定位硬编码样式并给出可执行替换建议。',
    craft: Object.freeze(['color', 'typography', 'layout-rhythm', 'accessibility-baseline']),
    builtin: true,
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
    description: '从零创建结构完整、自动布局规范的现代产品落地页（导航栏、Hero、核心卖点、数据证明、CTA 与页脚），并在完成后截图自检。',
    craft: Object.freeze(['typography', 'color', 'layout-rhythm', 'anti-ai-slop']),
    builtin: true,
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
    description: '为选中组件或交互模块生成 Default / Hover / Active / Disabled 状态变体与尺寸规格标注。',
    craft: Object.freeze(['state-coverage', 'layout-rhythm', 'accessibility-baseline']),
    builtin: true,
    body: `# Component Spec & Variants

1. 调用 \`get_selection\` 和 \`get_design_context\` 读取当前选中的基础元素。
2. 分析其尺寸、内边距、圆角、填充、描边与文字样式。
3. 在相邻位置通过 \`design_batch_apply\` 构建包含 Default / Hover / Pressed / Disabled 的组件状态矩阵，并添加规范说明标注。
4. 如项目已有 \`design_variable_list\`，优先绑定现有语义 Token。`,
  },
  {
    name: 'accessibility-contrast',
    title: '无障碍对比度与可读性检查',
    description: '检查选中区域或整页的 WCAG AA/AAA 对比度、最小字号、触控点击热区尺寸，并可一键修复。',
    craft: Object.freeze(['accessibility-baseline', 'typography', 'color']),
    builtin: true,
    body: `# Accessibility & Contrast Audit

1. 读取当前选中节点（\`get_selection\`）或目标页图层（\`get_metadata\` + \`design_node_find\`）。
2. 检查每个文本节点的字号（正文建议 >= 14px，辅助说明 >= 12px）、行高与前景/背景对比度（WCAG AA >= 4.5:1）。
3. 检查按钮与可交互控件尺寸（移动端 >= 44×44px，桌面端 >= 28px 高）。
4. 输出结构化诊断报告，包含具体图层名、节点 ID 与推荐替换色值。`,
  },
  {
    name: 'figma-mcp-workflow',
    title: 'MCP 多步读改验工作流',
    description: '标准读-改-截图验证闭环：先读取真实画布与变量，再用批量操作原子写入，最后截图复核质量。',
    craft: Object.freeze(['layout-rhythm', 'anti-ai-slop']),
    builtin: true,
    body: `# Read → Edit → Verify MCP Workflow

1. **Read**: 永远先通过 \`get_selection\` / \`get_metadata\` / \`design_node_get\` 读取最新节点 ID 与真实属性，切勿猜测节点 ID。
2. **Edit**: 将多项关联修改合并为一次 \`design_batch_apply\`，保证单步 Undo 与乐观锁 revision 一致性。
3. **Verify**: 修改视觉布局或配色后，调用 \`get_screenshot\` 复核渲染效果并汇报给用户。`,
  },
])

function parseCraftList(raw) {
  const cleaned = String(raw || '').trim().replace(/^\[/, '').replace(/\]$/, '')
  if (!cleaned) return []
  return cleaned
    .split(',')
    .map(token => token.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
    .filter(Boolean)
}

export function parseSkillMarkdown(raw, fallbackName = '') {
  const text = String(raw || '').replace(/^\uFEFF/, '')
  let name = fallbackName
  let title = ''
  let description = ''
  let craft = []
  let body = text.trim()

  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (fm) {
    const header = fm[1]
    body = fm[2].trim()
    for (const line of header.split(/\r?\n/)) {
      const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
      if (!m) continue
      const key = m[1].toLowerCase()
      const val = m[2].trim().replace(/^['"]|['"]$/g, '')
      if (key === 'name' && val) name = val
      else if (key === 'title' && val) title = val
      else if (key === 'description' && val) description = val
      else if (key === 'craft') craft = parseCraftList(m[2])
    }
  }
  if (!description) {
    const firstLine = body.split(/\r?\n/).find(l => l.trim() && !l.trim().startsWith('#')) || ''
    description = firstLine.trim().slice(0, 160)
  }
  return { name: name || fallbackName, title: title || name || fallbackName, description, craft, body }
}

export function createDesignSkillsHost({ skillsDir } = {}) {
  const rootDir = () => typeof skillsDir === 'function' ? skillsDir() : skillsDir
  const disabledSet = new Set()

  async function scanUserSkills() {
    const dir = rootDir()
    if (!dir) return []
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const realRoot = await realpath(dir).catch(() => '')
    if (!realRoot) return []
    const out = []
    for (const ent of entries) {
      if (!ent.isDirectory() || !SLUG_RE.test(ent.name)) continue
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
        craft: parsed.craft,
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
    for (const s of userSkills) byName.set(s.name, s)
    return [...byName.values()]
  }

  return {
    async list() {
      try {
        const list = await allSkills()
        return {
          status: 'ok',
          skills: list.map(s => ({
            name: s.name,
            title: s.title,
            description: s.description,
            craft: [...(s.craft || [])],
            builtin: s.builtin,
            enabled: !disabledSet.has(s.name),
          })),
        }
      } catch (err) {
        return fail(err)
      }
    },

    async load(value) {
      try {
        const name = String(value?.name || '').trim()
        const list = await allSkills()
        const found = list.find(s => s.name === name)
        if (!found) return fail(new Error(`未找到技能：${name}`), 'SKILL_NOT_FOUND')
        const craftSlugs = [...(found.craft || [])]
        const craftPrompt = composeCraftPrompt(craftSlugs)
        return {
          status: 'ok',
          skill: {
            name: found.name,
            title: found.title,
            description: found.description,
            craft: craftSlugs,
            craftPrompt,
            builtin: found.builtin,
            enabled: !disabledSet.has(found.name),
            body: found.body,
          },
        }
      } catch (err) {
        return fail(err)
      }
    },

    async save(value) {
      try {
        const dir = rootDir()
        if (!dir) return fail(new Error('未配置技能存储目录'), 'SKILLS_NO_DIR')
        const slug = String(value?.name || '').trim().toLowerCase()
        if (!SLUG_RE.test(slug)) {
          return fail(new Error('技能名称仅支持小写字母、数字、- 和 _（1–48 字符）'), 'SKILL_INVALID')
        }
        const title = String(value?.title || slug).trim().slice(0, 80)
        const description = String(value?.description || '').trim().slice(0, 240)
        const rawCraft = value?.craft === undefined ? [] : value.craft
        const resolvedCraft = resolveCraftSections(rawCraft).map(s => s.slug)
        const body = String(value?.body || '').trim()
        if (!body || Buffer.byteLength(body, 'utf8') > MAX_SKILL_BYTES) {
          return fail(new Error('技能内容不能为空且不超过 64 KiB'), 'SKILL_INVALID')
        }
        const craftLine = resolvedCraft.length > 0 ? `\ncraft: [${resolvedCraft.join(', ')}]` : ''
        const content = `---\nname: ${slug}\ntitle: ${title}\ndescription: ${description}${craftLine}\n---\n\n${body}\n`
        const targetDir = path.join(dir, slug)
        await mkdir(targetDir, { recursive: true })
        await writeFile(path.join(targetDir, 'SKILL.md'), content, 'utf8')
        return { status: 'ok', name: slug, craft: resolvedCraft }
      } catch (err) {
        return fail(err)
      }
    },

    async remove(value) {
      try {
        const dir = rootDir()
        const slug = String(value?.name || '').trim().toLowerCase()
        if (!SLUG_RE.test(slug)) return fail(new Error('技能名称不合法'), 'SKILL_INVALID')
        if (BUILTIN_DESIGN_SKILLS.some(s => s.name === slug)) {
          return fail(new Error('内置设计技能不可删除，可关闭启用开关'), 'SKILL_BUILTIN')
        }
        if (dir) await rm(path.join(dir, slug), { recursive: true, force: true })
        disabledSet.delete(slug)
        return { status: 'ok' }
      } catch (err) {
        return fail(err)
      }
    },

    async toggle(value) {
      try {
        const name = String(value?.name || '').trim()
        const enabled = value?.enabled !== false
        if (enabled) disabledSet.delete(name)
        else disabledSet.add(name)
        return { status: 'ok', name, enabled }
      } catch (err) {
        return fail(err)
      }
    },
  }
}
