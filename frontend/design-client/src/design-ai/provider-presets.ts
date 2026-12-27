/**
 * Provider and Coding Plan preset catalog for the React UI.
 * Adapted from Cookieboty/nomi-ai (`apps/desktop-electron/internal/ai-runtime/src/providers/presets.ts`,
 * MIT License, Copyright (c) 2026 Cookieboty and contributors) and mirrored with
 * `design-studio/crates/design-agent/src/presets.rs`.
 */

export type ProviderWire = 'openai_chat' | 'openai_responses' | 'anthropic' | 'gemini'
export type PresetCategory = 'custom' | 'vendor' | 'platform'

export interface PresetModelMeta {
  id: string
  ctx?: number
  maxOutput?: number
  reasoning?: boolean
  vision?: boolean
  toolCalling?: boolean
}

export interface ProviderQuirks {
  maxTools?: number
  dropParams?: string[]
  reasoningPassback?: boolean
  preferWire?: ProviderWire
  extraBody?: Record<string, Record<string, unknown>>
}

export interface ProviderPreset {
  id: string
  name: string
  nameEn: string
  category: PresetCategory
  wire: ProviderWire
  baseUrl: string
  defaultModel: string
  models: string[]
  requiresApiKey: boolean
  websiteUrl?: string
  apiKeyUrl?: string
  docsUrl?: string
  modelsEndpoint?: boolean | null
  verified: boolean
  checkedAt: string
  icon?: string
  keywords?: string[]
  hint?: string
  hintEn?: string
  codingPlan?: boolean
  urls?: Partial<Record<'chat' | 'responses' | 'messages' | 'gemini', string>>
  modelMeta?: PresetModelMeta[]
  quirks?: ProviderQuirks
}

export const PROTOCOL_OPTIONS: ReadonlyArray<{ value: ProviderWire; label: string; short: string }> = [
  { value: 'openai_chat', label: 'OpenAI Chat Completions (/chat/completions)', short: 'OpenAI Chat' },
  { value: 'openai_responses', label: 'OpenAI Responses (/responses)', short: 'Responses' },
  { value: 'anthropic', label: 'Anthropic Messages (/v1/messages)', short: 'Anthropic' },
  { value: 'gemini', label: 'Google Gemini (:streamGenerateContent)', short: 'Gemini' },
]

export const PROVIDER_PRESETS: readonly ProviderPreset[] = Object.freeze([
  {
    id: 'custom',
    name: '自定义配置',
    nameEn: 'Custom',
    category: 'custom',
    wire: 'openai_chat',
    baseUrl: '',
    defaultModel: '',
    models: [],
    requiresApiKey: false,
    verified: true,
    checkedAt: '2026-10-21',
    keywords: ['custom', 'openai', 'anthropic', 'compatible'],
    hint: '手动填写请求地址和 API 密钥',
    hintEn: 'Enter endpoint URL and API key manually',
  },
  // ------------------------------------------------------------------ Coding Plans
  {
    id: 'zhipu-coding',
    name: 'GLM Coding Plan',
    nameEn: 'GLM Coding Plan',
    category: 'vendor',
    wire: 'anthropic',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    defaultModel: 'glm-5.3',
    models: ['glm-5.3', 'glm-5.3-flash', 'glm-5.2'],
    requiresApiKey: true,
    websiteUrl: 'https://bigmodel.cn/claude-code',
    apiKeyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    docsUrl: 'https://docs.bigmodel.cn/cn/coding-plan/quick-start',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'zhipu',
    keywords: ['智谱', 'glm', 'coding plan', '编程套餐', '套餐'],
    hint: '编程套餐专用密钥 · Anthropic / Coding Chat',
    hintEn: 'Dedicated key for GLM Coding Plan',
    codingPlan: true,
    urls: {
      chat: 'https://open.bigmodel.cn/api/coding/paas/v4',
      messages: 'https://open.bigmodel.cn/api/anthropic',
    },
    modelMeta: [
      { id: 'glm-5.3', ctx: 1_000_000, maxOutput: 131_072, reasoning: true, vision: false, toolCalling: true },
      { id: 'glm-5.3-flash', ctx: 1_000_000, maxOutput: 131_072, reasoning: true, vision: true, toolCalling: true },
    ],
    quirks: { maxTools: 128, reasoningPassback: true },
  },
  {
    id: 'qwen-coding',
    name: '百炼 Coding Plan',
    nameEn: 'Bailian Coding Plan',
    category: 'vendor',
    wire: 'anthropic',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    defaultModel: 'qwen3.7-plus',
    models: ['qwen3.7-plus', 'qwen3-coder-plus', 'qwen3.8-max'],
    requiresApiKey: true,
    websiteUrl: 'https://bailian.console.aliyun.com',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/coding-plan-faq',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'qwen',
    keywords: ['qwen', '通义', '百炼', 'coding plan', '编程套餐', '套餐'],
    hint: '编程套餐专用密钥 · Anthropic / OpenAI Chat',
    hintEn: 'Dedicated key for Bailian Coding Plan',
    codingPlan: true,
    urls: {
      chat: 'https://coding.dashscope.aliyuncs.com/v1',
      messages: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    },
    modelMeta: [
      { id: 'qwen3.7-plus', ctx: 1_000_000, maxOutput: 65_536, reasoning: true, vision: true, toolCalling: true },
    ],
  },
  {
    id: 'kimi-coding',
    name: 'Kimi Coding Plan',
    nameEn: 'Kimi Coding Plan',
    category: 'vendor',
    wire: 'anthropic',
    baseUrl: 'https://api.kimi.com/coding',
    defaultModel: 'kimi-for-coding',
    models: ['kimi-for-coding', 'kimi-k2.7-code'],
    requiresApiKey: true,
    websiteUrl: 'https://www.kimi.com/coding',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'kimi',
    keywords: ['kimi', 'moonshot', 'coding plan', '编程套餐', '套餐'],
    hint: '编程套餐专用密钥 · Anthropic 端点',
    hintEn: 'Dedicated key for Kimi Coding Plan',
    codingPlan: true,
    urls: {
      messages: 'https://api.kimi.com/coding',
      chat: 'https://api.moonshot.cn/v1',
    },
    modelMeta: [
      { id: 'kimi-for-coding', ctx: 262_144, maxOutput: 65_536, reasoning: true, vision: true, toolCalling: true },
    ],
    quirks: {
      dropParams: ['temperature', 'top_p', 'n', 'presence_penalty', 'frequency_penalty'],
      reasoningPassback: true,
    },
  },
  {
    id: 'minimax-coding',
    name: 'MiniMax Coding Plan',
    nameEn: 'MiniMax Coding Plan',
    category: 'vendor',
    wire: 'anthropic',
    baseUrl: 'https://api.minimaxi.com/anthropic',
    defaultModel: 'MiniMax-M3',
    models: ['MiniMax-M3', 'MiniMax-M3.1-Flash', 'MiniMax-M2.5'],
    requiresApiKey: true,
    websiteUrl: 'https://platform.minimaxi.com',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'minimax',
    keywords: ['minimax', 'coding plan', '编程套餐', '套餐'],
    hint: '编程套餐专用密钥 · Anthropic / Chat',
    hintEn: 'Dedicated key for MiniMax Coding Plan',
    codingPlan: true,
    urls: {
      messages: 'https://api.minimaxi.com/anthropic',
      chat: 'https://api.minimax.cn/v1',
    },
    modelMeta: [
      { id: 'MiniMax-M3', ctx: 1_000_000, maxOutput: 524_288, reasoning: true, vision: true, toolCalling: true },
      { id: 'MiniMax-M3.1-Flash', ctx: 1_000_000, maxOutput: 524_288, reasoning: true, vision: true, toolCalling: true },
    ],
    quirks: {
      dropParams: ['service_tier'],
      reasoningPassback: true,
      extraBody: { chat: { reasoning_split: true } },
    },
  },
  {
    id: 'volcengine-coding',
    name: '火山方舟 Coding Plan',
    nameEn: 'Volcengine Ark Coding Plan',
    category: 'vendor',
    wire: 'anthropic',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
    defaultModel: 'ark-code-latest',
    models: ['ark-code-latest', 'doubao-seed-code'],
    requiresApiKey: true,
    websiteUrl: 'https://console.volcengine.com/ark',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'doubao',
    keywords: ['doubao', 'volcengine', 'ark', '字节', '火山', 'coding plan', '编程套餐', '套餐'],
    hint: '火山方舟编程套餐专用密钥',
    hintEn: 'Dedicated key for Volcengine Ark Coding Plan',
    codingPlan: true,
    urls: {
      messages: 'https://ark.cn-beijing.volces.com/api/coding',
      chat: 'https://ark.cn-beijing.volces.com/api/coding/v3',
    },
    modelMeta: [
      { id: 'ark-code-latest', ctx: 256_000, maxOutput: 32_768, reasoning: true, vision: true, toolCalling: true },
    ],
  },
  // ------------------------------------------------------------------ Vendors
  {
    id: 'openai',
    name: 'OpenAI',
    nameEn: 'OpenAI',
    category: 'vendor',
    wire: 'openai_responses',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    models: ['gpt-5.4', 'gpt-5', 'gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
    requiresApiKey: true,
    websiteUrl: 'https://platform.openai.com',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs/models',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'openai',
    keywords: ['gpt', 'chatgpt', 'o3', 'o4'],
    hint: 'api.openai.com · Responses / Chat',
    hintEn: 'api.openai.com · Responses & Chat API',
    urls: { chat: 'https://api.openai.com/v1', responses: 'https://api.openai.com/v1' },
    modelMeta: [
      { id: 'gpt-5.4', ctx: 400_000, maxOutput: 128_000, reasoning: true, vision: true, toolCalling: true },
      { id: 'gpt-4.1', ctx: 1_047_576, maxOutput: 32_768, reasoning: false, vision: true, toolCalling: true },
    ],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    nameEn: 'Anthropic',
    category: 'vendor',
    wire: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    models: ['claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5'],
    requiresApiKey: true,
    websiteUrl: 'https://console.anthropic.com',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys',
    docsUrl: 'https://docs.anthropic.com/en/docs/about-claude/models/overview',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'anthropic',
    keywords: ['claude', 'sonnet', 'opus'],
    hint: 'api.anthropic.com · 原生 Messages 协议',
    hintEn: 'api.anthropic.com · Native Messages API',
    urls: { messages: 'https://api.anthropic.com' },
    modelMeta: [
      { id: 'claude-opus-4-5', ctx: 200_000, maxOutput: 64_000, reasoning: true, vision: true, toolCalling: true },
      { id: 'claude-sonnet-4-5', ctx: 200_000, maxOutput: 64_000, reasoning: true, vision: true, toolCalling: true },
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    nameEn: 'Google Gemini',
    category: 'vendor',
    wire: 'openai_chat',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-pro',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    requiresApiKey: true,
    websiteUrl: 'https://aistudio.google.com',
    apiKeyUrl: 'https://aistudio.google.com/app/apikey',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/openai',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'gemini',
    keywords: ['google', '谷歌', 'aistudio'],
    hint: 'aistudio.google.com · 原生 Gemini 与 OpenAI 兼容',
    hintEn: 'aistudio.google.com · Native Gemini & OpenAI-compat',
    urls: {
      gemini: 'https://generativelanguage.googleapis.com/v1beta',
      chat: 'https://generativelanguage.googleapis.com/v1beta/openai',
    },
    modelMeta: [
      { id: 'gemini-2.5-pro', ctx: 1_048_576, maxOutput: 65_536, reasoning: true, vision: true, toolCalling: true },
      { id: 'gemini-2.5-flash', ctx: 1_048_576, maxOutput: 65_536, reasoning: true, vision: true, toolCalling: true },
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    nameEn: 'DeepSeek',
    category: 'vendor',
    wire: 'openai_chat',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-v4-pro',
    models: ['deepseek-v4-pro', 'deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'],
    requiresApiKey: true,
    websiteUrl: 'https://platform.deepseek.com',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    docsUrl: 'https://api-docs.deepseek.com/',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'deepseek',
    keywords: ['深度求索', 'r1', 'v3', 'v4'],
    hint: 'api.deepseek.com · 自动开启思考回传',
    hintEn: 'api.deepseek.com · Auto reasoning passback',
    urls: {
      chat: 'https://api.deepseek.com',
      responses: 'https://api.deepseek.com',
      messages: 'https://api.deepseek.com/anthropic',
    },
    modelMeta: [
      { id: 'deepseek-v4-pro', ctx: 1_000_000, maxOutput: 393_216, reasoning: true, vision: false, toolCalling: true },
      { id: 'deepseek-flash', ctx: 1_000_000, maxOutput: 393_216, reasoning: true, vision: true, toolCalling: true },
    ],
    quirks: { reasoningPassback: true },
  },
  {
    id: 'kimi',
    name: 'Kimi',
    nameEn: 'Kimi (Moonshot)',
    category: 'vendor',
    wire: 'openai_chat',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k3',
    models: ['kimi-k3', 'kimi-k2.7-code', 'kimi-k2.6'],
    requiresApiKey: true,
    websiteUrl: 'https://platform.moonshot.cn',
    apiKeyUrl: 'https://platform.moonshot.cn/console/api-keys',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'kimi',
    keywords: ['moonshot', '月之暗面', 'k2', 'k3'],
    hint: 'api.moonshot.cn · Chat / Responses / Anthropic',
    hintEn: 'api.moonshot.cn · Chat, Responses & Anthropic',
    urls: {
      chat: 'https://api.moonshot.cn/v1',
      responses: 'https://api.moonshot.cn/v1',
      messages: 'https://api.moonshot.cn/anthropic',
    },
    modelMeta: [
      { id: 'kimi-k3', ctx: 1_000_000, maxOutput: 1_048_576, reasoning: true, vision: true, toolCalling: true },
      { id: 'kimi-k2.7-code', ctx: 262_144, reasoning: true, vision: true, toolCalling: true },
    ],
    quirks: {
      dropParams: ['temperature', 'top_p', 'n', 'presence_penalty', 'frequency_penalty'],
      reasoningPassback: true,
    },
  },
  {
    id: 'zhipu',
    name: 'Zhipu GLM',
    nameEn: 'Zhipu GLM',
    category: 'vendor',
    wire: 'openai_chat',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-5.3',
    models: ['glm-5.3', 'glm-5.3-flash', 'glm-5.2', 'glm-5.1'],
    requiresApiKey: true,
    websiteUrl: 'https://open.bigmodel.cn',
    apiKeyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'zhipu',
    keywords: ['智谱', 'glm', 'bigmodel'],
    hint: 'open.bigmodel.cn · 按量付费端点',
    hintEn: 'open.bigmodel.cn · Pay-as-you-go',
    urls: {
      chat: 'https://open.bigmodel.cn/api/paas/v4',
      messages: 'https://open.bigmodel.cn/api/anthropic',
    },
    modelMeta: [
      { id: 'glm-5.3', ctx: 1_000_000, maxOutput: 131_072, reasoning: true, vision: false, toolCalling: true },
      { id: 'glm-5.3-flash', ctx: 1_000_000, maxOutput: 131_072, reasoning: true, vision: true, toolCalling: true },
    ],
    quirks: { maxTools: 128, reasoningPassback: true },
  },
  {
    id: 'qwen',
    name: '通义千问 百炼',
    nameEn: 'Qwen (Alibaba Bailian)',
    category: 'vendor',
    wire: 'openai_chat',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3.8-max',
    models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-plus'],
    requiresApiKey: true,
    websiteUrl: 'https://bailian.console.aliyun.com',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'qwen',
    keywords: ['qwen', '阿里', '百炼', 'aliyun', 'dashscope', '通义'],
    hint: 'dashscope.aliyuncs.com · 支持多模态与工具',
    hintEn: 'dashscope.aliyuncs.com · Multimodal & tools',
    urls: {
      chat: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      responses: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      messages: 'https://dashscope.aliyuncs.com/apps/anthropic',
    },
    modelMeta: [
      { id: 'qwen3.8-max', ctx: 1_000_000, maxOutput: 131_072, reasoning: true, vision: true, toolCalling: true },
      { id: 'qwen3.8-flash', ctx: 1_000_000, maxOutput: 131_072, reasoning: true, vision: true, toolCalling: true },
    ],
  },
  {
    id: 'doubao',
    name: '火山方舟 豆包',
    nameEn: 'Doubao (Volcengine Ark)',
    category: 'vendor',
    wire: 'openai_chat',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: '',
    models: [],
    requiresApiKey: true,
    websiteUrl: 'https://console.volcengine.com/ark',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'doubao',
    keywords: ['doubao', 'volcengine', 'ark', '字节', '豆包'],
    hint: 'ark.cn-beijing.volces.com · 填写模型或接入点 ID',
    hintEn: 'ark.cn-beijing.volces.com · Model or endpoint ID',
    urls: { chat: 'https://ark.cn-beijing.volces.com/api/v3' },
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    nameEn: 'MiniMax',
    category: 'vendor',
    wire: 'openai_chat',
    baseUrl: 'https://api.minimax.cn/v1',
    defaultModel: 'MiniMax-M3',
    models: ['MiniMax-M3', 'MiniMax-M3.1-Flash'],
    requiresApiKey: true,
    websiteUrl: 'https://platform.minimaxi.com',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'minimax',
    keywords: ['minimax', '海螺'],
    hint: 'api.minimax.cn · 自动开启 reasoning_split',
    hintEn: 'api.minimax.cn · Auto reasoning_split',
    urls: {
      chat: 'https://api.minimax.cn/v1',
      messages: 'https://api.minimax.cn/anthropic',
    },
    modelMeta: [
      { id: 'MiniMax-M3', ctx: 1_000_000, maxOutput: 524_288, reasoning: true, vision: true, toolCalling: true },
    ],
    quirks: {
      dropParams: ['service_tier'],
      reasoningPassback: true,
      extraBody: { chat: { reasoning_split: true } },
    },
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    nameEn: 'xAI Grok',
    category: 'vendor',
    wire: 'openai_responses',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4',
    models: ['grok-4', 'grok-3', 'grok-3-mini'],
    requiresApiKey: true,
    websiteUrl: 'https://console.x.ai',
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'xai',
    keywords: ['grok', 'xai'],
    hint: 'api.x.ai · Responses / Chat',
    hintEn: 'api.x.ai · Responses & Chat',
    urls: { responses: 'https://api.x.ai/v1', chat: 'https://api.x.ai/v1' },
  },
  // ------------------------------------------------------------------ Platforms & Local
  {
    id: 'openrouter',
    name: 'OpenRouter',
    nameEn: 'OpenRouter',
    category: 'platform',
    wire: 'openai_chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4-5',
    models: ['anthropic/claude-sonnet-4-5', 'openai/gpt-4.1', 'google/gemini-2.5-pro'],
    requiresApiKey: true,
    websiteUrl: 'https://openrouter.ai',
    apiKeyUrl: 'https://openrouter.ai/keys',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'openrouter',
    keywords: ['openrouter', '聚合', '路由'],
    hint: 'openrouter.ai · 用「拉取模型」浏览全平台模型',
    hintEn: 'openrouter.ai · Use Fetch Models to browse',
    urls: {
      chat: 'https://openrouter.ai/api/v1',
      responses: 'https://openrouter.ai/api/v1',
      messages: 'https://openrouter.ai/api',
    },
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow 硅基流动',
    nameEn: 'SiliconFlow',
    category: 'platform',
    wire: 'openai_chat',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen2.5-72B-Instruct'],
    requiresApiKey: true,
    websiteUrl: 'https://siliconflow.cn',
    apiKeyUrl: 'https://cloud.siliconflow.cn/account/ak',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'siliconcloud',
    keywords: ['硅基', 'siliconflow', 'siliconcloud'],
    hint: 'api.siliconflow.cn · 用「拉取模型」选择',
    hintEn: 'api.siliconflow.cn · Use Fetch Models',
  },
  {
    id: 'amux',
    name: 'Amux AI',
    nameEn: 'Amux AI',
    category: 'platform',
    wire: 'openai_chat',
    baseUrl: 'https://gateway.amux.ai/v1',
    defaultModel: '',
    models: [],
    requiresApiKey: true,
    websiteUrl: 'https://amux.ai',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-12',
    icon: 'amux',
    keywords: ['amux', 'gateway'],
    hint: 'amux.ai · 支持 Chat / Responses / Anthropic',
    hintEn: 'amux.ai · Chat, Responses & Anthropic',
    urls: {
      chat: 'https://gateway.amux.ai/v1',
      responses: 'https://gateway.amux.ai/v1',
      messages: 'https://gateway.amux.ai/v1',
    },
  },
  {
    id: 'ollama',
    name: 'Ollama（本地）',
    nameEn: 'Ollama (local)',
    category: 'platform',
    wire: 'openai_chat',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:14b',
    models: [],
    requiresApiKey: false,
    websiteUrl: 'https://ollama.com',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'ollama',
    keywords: ['local', '本地', 'ollama'],
    hint: '本地服务 · 无需密钥，点击「拉取模型」列出已下载模型',
    hintEn: 'Local service · No key required',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio（本地）',
    nameEn: 'LM Studio (local)',
    category: 'platform',
    wire: 'openai_chat',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: '',
    models: [],
    requiresApiKey: false,
    websiteUrl: 'https://lmstudio.ai',
    modelsEndpoint: true,
    verified: true,
    checkedAt: '2026-10-21',
    icon: 'lmstudio',
    keywords: ['local', '本地', 'lmstudio'],
    hint: '本地服务 · 无需密钥，点击「拉取模型」列出已加载模型',
    hintEn: 'Local service · No key required',
  },
])

export function findProviderPreset(id: string | undefined): ProviderPreset | undefined {
  if (!id) return undefined
  return PROVIDER_PRESETS.find(item => item.id === id)
}

export function searchProviderPresets(
  query: string,
  filter: 'all' | 'coding_plan' | 'vendor' | 'platform' = 'all',
  list: readonly ProviderPreset[] = PROVIDER_PRESETS,
): ProviderPreset[] {
  const byCategory = list.filter(preset => {
    if (filter === 'all') return true
    if (filter === 'coding_plan') return Boolean(preset.codingPlan)
    return preset.category === filter
  })
  const q = query.trim().toLowerCase()
  if (!q) return byCategory
  return byCategory.filter(preset =>
    [
      preset.id,
      preset.name,
      preset.nameEn,
      preset.baseUrl,
      preset.hint,
      preset.hintEn,
      preset.defaultModel,
      ...preset.models,
      ...(preset.keywords || []),
    ]
      .filter((value): value is string => Boolean(value))
      .some(value => value.toLowerCase().includes(q)),
  )
}

export function findModelMeta(presetId: string | undefined, modelId: string): PresetModelMeta | undefined {
  const clean = modelId.trim().toLowerCase()
  if (!clean) return undefined
  const preset = findProviderPreset(presetId)
  if (preset?.modelMeta) {
    const exact = preset.modelMeta.find(m => m.id.toLowerCase() === clean)
    if (exact) return exact
  }
  for (const p of PROVIDER_PRESETS) {
    const found = p.modelMeta?.find(m => m.id.toLowerCase() === clean)
    if (found) return found
  }
  // Heuristic capability inference for custom/fetched model IDs (vision, reasoning, context window)
  const bare = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean
  const vision = /(?:gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|gemini-1\.5|gemini-2|gemini-3|qwen.*vl|qwen3|glm-4v|glm-4\.6v|glm-5\.3-flash|kimi-k2|kimi-k3|grok-4|minimax-m3)/i.test(bare)
  const reasoning = /(?:reasoner|deepseek-r1|deepseek-v4|^o1\b|^o3\b|^o4\b|thinking|claude-sonnet-4|claude-opus-4|gemini-2\.5|gpt-5|glm-5|kimi-k2\.7|kimi-k3|minimax-m3|qwq)/i.test(bare)
  let ctx: number | undefined
  if (/gemini-2|gpt-4\.1|qwen3|glm-5|minimax-m3|deepseek-v4|kimi-k3/.test(bare)) ctx = 1_000_000
  else if (/gpt-5/.test(bare)) ctx = 400_000
  else if (/claude-/.test(bare)) ctx = 200_000
  else if (/gpt-4o|deepseek|grok|kimi|qwen/.test(bare)) ctx = 128_000
  if (vision || reasoning || ctx) {
    return { id: modelId, ctx, vision, reasoning, toolCalling: true }
  }
  return undefined
}

export function formatTokenCount(tokens: number | undefined): string {
  if (!tokens || tokens <= 0) return '0'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`
  return String(tokens)
}
