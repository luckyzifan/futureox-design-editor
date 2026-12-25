// Host-owned bounded offline audio transcription for prompt attachments.
// Uses a locally installed whisper.cpp-compatible binary + model configured by
// trusted host environment/bundle paths only. Stays fail-closed when absent;
// temp audio/transcript files are private (0700/0600), bounded, and removed.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { writeFileAtomic } from './atomic-replace.mjs'
import { createHostErrorFormatter } from './atomic-json-store.mjs'

export const MAX_TRANSCRIPTION_BYTES = 32 * 1024 * 1024
export const MAX_TRANSCRIPT_CHARS = 40_000
const MAX_TRANSCRIPT_FILE_BYTES = 1024 * 1024
const MAX_SAFE_TRANSCRIPT_MS = 120_000
const MEDIA_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus', 'mp4', 'mov', 'webm', 'm4v'])
const MIME_ALLOWED = /^(?:audio\/(?:mpeg|mp3|wav|x-wav|wave|mp4|x-m4a|m4a|ogg|oga|flac|aac|opus)|video\/(?:mp4|webm|quicktime|x-m4v|m4v))$/i
const fail = createHostErrorFormatter('TRANSCRIBE', '音频转写失败')
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function resolveLocalWhisperConfig({
  env = process.env,
  resourcesRoot,
  platform = process.platform,
  exists = existsSync,
} = {}) {
  const exe = platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli'
  const candidates = []
  if (typeof env.FUTUREOX_WHISPER_BIN === 'string' && env.FUTUREOX_WHISPER_BIN) candidates.push(env.FUTUREOX_WHISPER_BIN)
  if (resourcesRoot) {
    candidates.push(path.join(resourcesRoot, 'bin', exe))
    candidates.push(path.join(resourcesRoot, 'bin', platform === 'win32' ? 'whisper.exe' : 'whisper'))
  }
  const binary = candidates.find(candidate => typeof candidate === 'string' && path.isAbsolute(candidate) && exists(candidate))
  if (!binary) return null
  const modelCandidates = []
  if (typeof env.FUTUREOX_WHISPER_MODEL === 'string' && env.FUTUREOX_WHISPER_MODEL) modelCandidates.push(env.FUTUREOX_WHISPER_MODEL)
  if (resourcesRoot) modelCandidates.push(path.join(resourcesRoot, 'models', 'ggml-base.bin'))
  const model = modelCandidates.find(candidate => typeof candidate === 'string' && path.isAbsolute(candidate) && exists(candidate))
  if (!model) return null
  return { binary, model, engine: 'whisper-cpp' }
}

function runProcess({ command, args, timeoutMs = MAX_SAFE_TRANSCRIPT_MS }) {
  return new Promise(resolve => {
    let settled = false
    let stderrBytes = 0
    const finish = code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok: code === 0, code })
    }
    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], shell: false, windowsHide: true })
    } catch {
      finish(-1)
      return
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* process may already have exited */ }
      finish(-1)
    }, timeoutMs)
    child.stderr?.on('data', chunk => {
      stderrBytes += chunk?.byteLength || 0
      if (stderrBytes > 64 * 1024) {
        try { child.kill('SIGKILL') } catch { /* process may already have exited */ }
        finish(-1)
      }
    })
    child.once('error', () => finish(-1))
    child.once('exit', code => finish(code))
  })
}

function cleanTranscript(text) {
  const normalized = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (normalized.length <= MAX_TRANSCRIPT_CHARS) return { text: normalized, truncated: false }
  let end = MAX_TRANSCRIPT_CHARS
  if (normalized.charCodeAt(end - 1) >= 0xd800 && normalized.charCodeAt(end - 1) <= 0xdbff) end -= 1
  return { text: normalized.slice(0, end), truncated: true }
}

export function createAttachmentMediaHost({
  resolveConfig = () => resolveLocalWhisperConfig({ resourcesRoot: undefined }),
  runCommand = runProcess,
}) {
  return {
    status() {
      const config = resolveConfig()
      return {
        status: 'ok',
        transcriptionAvailable: Boolean(config),
        ...(config?.engine ? { engine: String(config.engine) } : {}),
      }
    },
    async transcribeAudio(value) {
      let tempRoot = ''
      try {
        if (!plain(value) || Object.keys(value).some(key => !['name', 'mimeType', 'bytes'].includes(key)) ||
            typeof value.name !== 'string' || !value.name.trim() || value.name.length > 180 ||
            /[\u0000-\u001f\u007f]/.test(value.name) ||
            typeof value.mimeType !== 'string' || !MIME_ALLOWED.test(value.mimeType.trim())) {
          return fail(Object.assign(new Error('音频转写参数无效。'), { code: 'TRANSCRIBE_INVALID' }))
        }
        const bytes = value.bytes
        if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_TRANSCRIPTION_BYTES) {
          return fail(Object.assign(new Error('音频文件为空或超过 32 MiB。'), { code: 'TRANSCRIBE_LIMIT' }))
        }
        const extension = path.extname(value.name).slice(1).toLowerCase()
        if (!MEDIA_EXTENSIONS.has(extension)) {
          return fail(Object.assign(new Error('不支持的音频或视频扩展名。'), { code: 'TRANSCRIBE_INVALID' }))
        }
        const config = resolveConfig()
        if (!config || typeof config.binary !== 'string' || !path.isAbsolute(config.binary) ||
            typeof config.model !== 'string' || !path.isAbsolute(config.model)) {
          return {
            status: 'error',
            code: 'TRANSCRIBE_UNAVAILABLE',
            message: '本机未配置离线转写引擎（whisper.cpp 可执行文件与模型）。已保留音频引用但不含转写文本。',
          }
        }
        tempRoot = await mkdtemp(path.join(tmpdir(), 'futureox-transcribe-'))
        const sourcePath = path.join(tempRoot, `source.${extension}`)
        const outputPrefix = path.join(tempRoot, 'transcript')
        await writeFile(sourcePath, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { mode: 0o600 })
        const args = ['-m', config.model, '-f', sourcePath, '-otxt', '-of', outputPrefix, '-np']
        const result = await runCommand({ command: config.binary, args, timeoutMs: MAX_SAFE_TRANSCRIPT_MS })
        if (!result || result.ok !== true) {
          return fail(Object.assign(new Error('本机离线转写失败。'), { code: 'TRANSCRIBE_FAILED' }))
        }
        let raw
        try { raw = await readFile(`${outputPrefix}.txt`, 'utf8') } catch {
          return fail(Object.assign(new Error('本机离线转写未生成文本。'), { code: 'TRANSCRIBE_FAILED' }))
        }
        if (Buffer.byteLength(raw, 'utf8') > MAX_TRANSCRIPT_FILE_BYTES) {
          return fail(Object.assign(new Error('转写结果超过大小上限。'), { code: 'TRANSCRIBE_LIMIT' }))
        }
        const transcript = cleanTranscript(raw)
        return { status: 'ok', text: transcript.text, ...(transcript.truncated ? { truncated: true } : {}) }
      } catch (error) {
        return fail(error)
      } finally {
        if (tempRoot) await rm(tempRoot, { recursive: true, force: true }).catch(() => {})
      }
    },
  }
}

// Export small helpers so tests can simulate a whisper.cpp run without touching
// the real filesystem outside a temporary directory.
export async function writeMockTranscript(outputPrefix, text) {
  await writeFileAtomic(`${outputPrefix}.txt`, text, { mode: 0o600 })
}
